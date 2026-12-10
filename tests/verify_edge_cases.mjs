#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.svg': 'image/svg+xml',
};

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function startStaticServer(rootDir) {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    let relPath = decodeURIComponent(reqUrl.pathname);
    if (relPath === '/') relPath = '/index.html';
    const absPath = path.resolve(rootDir, '.' + relPath);
    if (!absPath.startsWith(rootDir + path.sep) && absPath !== rootDir) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const stat = fs.statSync(absPath);
    const total = stat.size;
    const contentType = MIME_TYPES[path.extname(absPath).toLowerCase()] || 'application/octet-stream';
    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!m) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      const start = m[1] === '' ? 0 : parseInt(m[1], 10);
      const end = Math.min(m[2] === '' ? total - 1 : parseInt(m[2], 10), total - 1);
      res.writeHead(206, {
        'Content-Type': contentType,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(absPath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': total,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(absPath).pipe(res);
    }
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}/` });
    });
  });
}

async function scrubTo(page, sec) {
  await page.evaluate(async (t) => {
    const audio = document.querySelector('audio');
    if (Math.abs(audio.currentTime - t) < 0.0005) {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return;
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`seek timeout at ${t}`)), 8000);
      function onSeeked() {
        clearTimeout(timer);
        audio.removeEventListener('seeked', onSeeked);
        resolve();
      }
      audio.addEventListener('seeked', onSeeked);
      audio.currentTime = t;
    });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, sec);
}

async function run() {
  const { server, baseUrl } = await startStaticServer(ROOT);
  const timing = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/timing.json'), 'utf8'));
  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox'],
  });

  try {
    // 1. Exact boundaries, chorus 1-bar cadence, silence tail, and prefers-reduced-motion: reduce
    {
      const ctx = await browser.newContext({
        viewport: { width: 375, height: 812 },
        reducedMotion: 'reduce',
      });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(String(e)));

      await page.goto(baseUrl, { waitUntil: 'networkidle' });
      const snowDisplay = await page.evaluate(() => getComputedStyle(document.getElementById('snow-canvas')).display);
      assert(snowDisplay === 'none', `Expected #snow-canvas display:none under reduced-motion, got ${snowDisplay}`);

      await page.click('#start-btn');
      await page.waitForFunction(() => document.querySelector('#app').dataset.state === 'intro');
      await page.click('#pause-btn');
      await page.waitForFunction(() => document.querySelector('audio').paused === true);

      // t = 0.0 and t = firstBeatOffsetSec - 0.001
      const fb = timing.audio.firstBeatOffsetSec;
      for (const t of [0.0, Math.max(0, fb - 0.001)]) {
        await scrubTo(page, t);
        const st = await page.evaluate(() => ({
          state: document.querySelector('#app').dataset.state,
          bar: document.querySelector('#app').dataset.bar,
          countdown: document.querySelector('#wait-countdown').textContent,
        }));
        assert(st.state === 'intro' && st.bar === '1' && st.countdown === '4', `Boundary t=${t}: ${JSON.stringify(st)}`);
      }

      // Intro -> line-01 boundary (intro.endSec = 10.836395)
      await scrubTo(page, 10.83);
      assert((await page.evaluate(() => document.querySelector('#app').dataset.state)) === 'intro', 'Expected intro at 10.83s');
      await scrubTo(page, 10.84);
      const st1084 = await page.evaluate(() => ({
        state: document.querySelector('#app').dataset.state,
        lineIndex: document.querySelector('#app').dataset.lineIndex,
      }));
      assert(st1084.state === 'lyrics' && st1084.lineIndex === '0', `Expected lyrics line 0 at 10.84s, got ${JSON.stringify(st1084)}`);

      // Chorus 1 & 2 fast-switching 1-bar cadence (all 16 chorus lines)
      const chorusSegs = timing.segments.filter((s) => s.type === 'lyric' && s.section === 'ПРИПЕВ');
      assert(chorusSegs.length === 16, `Expected 16 chorus segments, got ${chorusSegs.length}`);
      for (const seg of chorusSegs) {
        await scrubTo(page, seg.startSec + 0.02);
        const cst = await page.evaluate(() => ({
          state: document.querySelector('#app').dataset.state,
          lineIndex: Number(document.querySelector('#app').dataset.lineIndex),
          activeText: document.querySelector('.lyric-line[data-role="active"] .lyric-line-text')?.textContent,
        }));
        assert(
          cst.state === 'lyrics' && cst.lineIndex === seg.lineIndex && cst.activeText === seg.text,
          `Chorus segment ${seg.id} mismatch: ${JSON.stringify(cst)}`
        );
      }

      // Silence tail t >= lastSegment.endSec holds outro_fade until ended
      const lastSeg = timing.segments[timing.segments.length - 1];
      await scrubTo(page, lastSeg.endSec + 0.05);
      const tailState = await page.evaluate(() => document.querySelector('#app').dataset.state);
      assert(tailState === 'outro_fade', `Expected outro_fade in silence tail, got ${tailState}`);

      await page.click('#pause-btn'); // resume to hit natural ended
      await page.waitForFunction(() => document.querySelector('#app').dataset.state === 'ended', { timeout: 5000 });
      assert(pageErrors.length === 0, `Page errors: ${JSON.stringify(pageErrors)}`);
      await ctx.close();
      console.log('[PASS] Boundaries, 1-bar chorus cadence, silence tail, and prefers-reduced-motion');
    }

    // 2. Rapid double-click on #start-btn & #pause-btn
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await page.goto(baseUrl, { waitUntil: 'networkidle' });
      const box = await page.locator('#start-btn').boundingBox();
      await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2, { delay: 15 });
      await page.waitForTimeout(250);
      const st = await page.evaluate(() => ({
        state: document.querySelector('#app').dataset.state,
        paused: document.querySelector('audio').paused,
        errHidden: document.querySelector('#status-error').hidden,
      }));
      assert(st.state === 'intro' && !st.paused && st.errHidden, `Double-click #start-btn failed: ${JSON.stringify(st)}`);
      await ctx.close();
      console.log('[PASS] Rapid double-click on #start-btn');
    }

    // 3. Slow timing.json (500ms delay) + immediate #start-btn click
    {
      const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } });
      const page = await ctx.newPage();
      await page.route('**/data/timing.json', async (route) => {
        await new Promise((r) => setTimeout(r, 500));
        await route.continue();
      });
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#start-btn');
      await page.click('#start-btn');
      await page.waitForFunction(() => document.querySelector('#app').dataset.state === 'intro', { timeout: 5000 });
      const paused = await page.evaluate(() => document.querySelector('audio').paused);
      assert(!paused, 'Audio should be playing once slow timing.json resolves');
      await ctx.close();
      console.log('[PASS] Slow timing.json (500ms) + immediate #start-btn click');
    }

    // 4. In-flight timing.json failure (HTTP 500) after immediate #start-btn click
    {
      const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } });
      const page = await ctx.newPage();
      await page.route('**/data/timing.json', async (route) => {
        await new Promise((r) => setTimeout(r, 350));
        await route.fulfill({ status: 500, body: 'Server Error' });
      });
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#start-btn');
      await page.click('#start-btn');
      await page.waitForTimeout(600);
      const st = await page.evaluate(() => ({
        state: document.querySelector('#app').dataset.state,
        paused: document.querySelector('audio').paused,
        errVisible: !document.querySelector('#status-error').hidden,
      }));
      assert(
        st.state === 'prestart' && st.errVisible && st.paused,
        `In-flight timing.json failure left audio playing in background! ${JSON.stringify(st)}`
      );
      await ctx.close();
      console.log('[PASS] In-flight timing.json failure pauses audio cleanly');
    }

    console.log('\nALL EDGE-CASE REGRESSION CHECKS PASSED.');
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
}

run().catch((err) => {
  console.error('\n[FAIL]', err.message || err);
  process.exit(1);
});
