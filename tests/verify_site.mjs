#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = path.join(__dirname, 'screenshots');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

function startStaticServer(rootDir) {
  const server = http.createServer((req, res) => {
    try {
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
      const ext = path.extname(absPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const rangeHeader = req.headers.range;

      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (!match) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        let start = match[1] === '' ? 0 : parseInt(match[1], 10);
        let end = match[2] === '' ? total - 1 : parseInt(match[2], 10);
        if (match[1] === '' && match[2] !== '') {
          // Suffix byte range
          const suffixLen = parseInt(match[2], 10);
          start = Math.max(0, total - suffixLen);
          end = total - 1;
        }
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        end = Math.min(end, total - 1);
        const chunkSize = end - start + 1;
        res.writeHead(206, {
          'Content-Type': contentType,
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunkSize,
          'Cache-Control': 'no-cache',
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(absPath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': total,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-cache',
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(absPath).pipe(res);
      }
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}/`,
      });
    });
  });
}

async function scrubAudioTo(page, targetSec) {
  await page.evaluate(async (t) => {
    const audio = document.querySelector('audio');
    if (!audio) throw new Error('Missing <audio> element');
    const clamped = Math.max(0, Math.min(t, Number.isFinite(audio.duration) ? audio.duration - 0.05 : t));
    if (Math.abs(audio.currentTime - clamped) < 0.01) {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return;
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        audio.removeEventListener('seeked', onSeeked);
        reject(new Error(`Timed out waiting for <audio> seeked to ${clamped.toFixed(2)}s`));
      }, 10000);
      function onSeeked() {
        clearTimeout(timer);
        audio.removeEventListener('seeked', onSeeked);
        resolve();
      }
      audio.addEventListener('seeked', onSeeked);
      audio.currentTime = clamped;
    });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, targetSec);
}

async function assertLayoutClean(page, label) {
  const report = await page.evaluate(() => {
    const scrollW = document.documentElement.scrollWidth;
    const innerW = window.innerWidth;
    const app = document.querySelector('#app');
    if (!app) return { error: 'Missing #app' };

    const isVisible = (el) => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) <= 0.01) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0.5 && rect.height > 0.5;
    };

    // Collect visible interactive buttons
    const buttons = Array.from(app.querySelectorAll('button')).filter(isVisible).map((btn) => {
      const r = btn.getBoundingClientRect();
      return {
        text: (btn.textContent || '').trim(),
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    });

    // Collect visible leaf-level non-decorative elements for overlap check
    const candidates = Array.from(app.querySelectorAll('*')).filter((el) => {
      if (el.closest('[aria-hidden="true"]')) return false;
      const tag = el.tagName;
      if (tag === 'CANVAS' || tag === 'SVG' || tag === 'PATH' || tag === 'CIRCLE' || tag === 'STYLE' || tag === 'SCRIPT') {
        return false;
      }
      if (!isVisible(el)) return false;
      // Only leaf text/interactive nodes (no visible element children with text)
      const hasVisibleChild = Array.from(el.children).some((c) => {
        if (c.tagName === 'SVG' || c.tagName === 'SPAN' && el.tagName === 'BUTTON') return false;
        return isVisible(c) && (c.textContent || '').trim().length > 0;
      });
      if (hasVisibleChild && el.tagName !== 'BUTTON') return false;
      return (el.textContent || '').trim().length > 0 || el.tagName === 'BUTTON';
    });

    const boxes = candidates.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        el,
        tag: el.tagName,
        cls: el.className ? String(el.className) : '',
        text: (el.textContent || '').trim().slice(0, 40),
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
      };
    });

    const overlaps = [];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 2 && oy > 2) {
          overlaps.push({
            a: `${a.tag}.${a.cls}("${a.text}")`,
            b: `${b.tag}.${b.cls}("${b.text}")`,
            ox: Math.round(ox),
            oy: Math.round(oy),
          });
        }
      }
    }

    const outOfBoundsButtons = buttons.filter((b) => b.left < -1 || b.right > innerW + 1);
    return { scrollW, innerW, buttons, outOfBoundsButtons, overlaps };
  });

  assert(!report.error, `${label}: ${report.error}`);
  assert(
    report.scrollW <= report.innerW,
    `${label}: horizontal overflow detected (scrollWidth=${report.scrollW} > innerWidth=${report.innerW})`
  );
  assert(
    report.outOfBoundsButtons.length === 0,
    `${label}: buttons out of viewport: ${JSON.stringify(report.outOfBoundsButtons)}`
  );
  assert(
    report.overlaps.length === 0,
    `${label}: overlapping UI elements detected: ${JSON.stringify(report.overlaps)}`
  );
}

async function getVisibleLyricLines(page, allLyricTexts) {
  return page.evaluate((texts) => {
    const textSet = new Set(texts);
    const matched = new Set();
    const app = document.querySelector('#app');
    if (!app) return [];
    const nodes = app.querySelectorAll('p, div, li, span, blockquote');
    for (const el of nodes) {
      if (el.closest('[aria-hidden="true"]')) continue;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) <= 0.01) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0.5 || rect.height <= 0.5) continue;
      const txt = (el.textContent || '').trim();
      if (textSet.has(txt)) {
        matched.add(txt);
      }
    }
    return Array.from(matched);
  }, allLyricTexts);
}

async function getAppState(page) {
  return page.evaluate(() => {
    const app = document.querySelector('#app');
    const audio = document.querySelector('audio');
    return {
      dataState: app?.getAttribute('data-state') || null,
      dataSection: app?.getAttribute('data-section') || null,
      dataLineIndex: app?.getAttribute('data-line-index') || null,
      dataBar: app?.getAttribute('data-bar') || null,
      paused: audio ? audio.paused : null,
      ended: audio ? audio.ended : null,
      currentTime: audio ? audio.currentTime : null,
      duration: audio ? audio.duration : null,
      readyState: audio ? audio.readyState : null,
      bodyText: (document.body.innerText || '').trim(),
    };
  });
}

async function verifyViewport(browser, baseUrl, timing, viewportCfg) {
  const { name, width, height } = viewportCfg;
  console.log(`\n=== Verifying ${name} (${width}x${height}) against ${baseUrl} ===`);

  const context = await browser.newContext({
    viewport: { width, height },
  });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const badResponses = [];
  const mp3Statuses = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(String(err));
  });
  page.on('response', (res) => {
    const status = res.status();
    const url = res.url();
    if (url.includes('novogodnyaya-beat.mp3')) {
      mp3Statuses.push(status);
    }
    if (status >= 400) {
      badResponses.push(`${status} ${url}`);
    }
  });

  try {
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    // Wait for timing.json preload / prestart readiness
    await page.waitForSelector('#app[data-state="prestart"]');
    await page.waitForSelector('#start-btn');

    const preState = await getAppState(page);
    assert(preState.dataState === 'prestart', `${name}: expected prestart state, got ${preState.dataState}`);
    assert(/звук/i.test(preState.bodyText), `${name}: prestart screen missing clear sound prompt`);
    assert(await page.locator('#start-btn').isVisible(), `${name}: #start-btn not visible`);

    // Ensure no extra playback controls or full lyrics dump visible in prestart
    const pauseCountPre = await page.getByRole('button', { name: /Пауза|Продолжить/i }).count();
    const visiblePausePre = pauseCountPre > 0 ? await page.getByRole('button', { name: /Пауза|Продолжить/i }).first().isVisible() : false;
    assert(!visiblePausePre, `${name}: pause button should not be visible in prestart`);

    const allLyricTexts = timing.segments.filter((s) => s.type === 'lyric').map((s) => s.text);
    const preVisibleLyrics = await getVisibleLyricLines(page, allLyricTexts);
    assert(preVisibleLyrics.length === 0, `${name}: lyrics should be hidden in prestart, found ${preVisibleLyrics.length}`);

    await assertLayoutClean(page, `${name}-prestart`);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}-prestart.png`) });

    // Click primary start button -> synchronous audio play + intro state
    await page.locator('#start-btn').click();
    await page.waitForFunction(() => {
      const app = document.querySelector('#app');
      const audio = document.querySelector('audio');
      return app?.getAttribute('data-state') === 'intro' && audio && !audio.paused && audio.readyState >= 2;
    }, { timeout: 10000 });

    // Wait 2 animation frames for intro UI render
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const introState = await getAppState(page);
    assert(introState.dataState === 'intro', `${name}: expected intro, got ${introState.dataState}`);
    assert(!introState.paused, `${name}: <audio> is paused after clicking #start-btn`);
    assert(
      introState.bodyText.includes('Зима, холодно, люди замерзают —'),
      `${name}: intro missing first line preview`
    );
    assert(/[1-4]/.test(introState.bodyText), `${name}: intro missing countdown indicator`);
    await assertLayoutClean(page, `${name}-intro`);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}-intro.png`) });

    // Helper to locate segments from timing.json
    const lyricsSegs = timing.segments.filter((s) => s.type === 'lyric');
    const interludes = timing.segments.filter((s) => s.uiState === 'interlude');
    const outroFadeSeg = timing.segments.find((s) => s.uiState === 'outro_fade');
    assert(lyricsSegs.length === 75, 'Expected 75 lyric segments in timing.json');
    assert(interludes.length === 5, 'Expected 5 interlude segments in timing.json');
    assert(outroFadeSeg, 'Missing outro_fade segment in timing.json');

    // Representative lyric checkpoints across all 6 lyric sections
    const lyricCheckIndices = [
      0,   // КУПЛЕТ 1 line 1
      9,   // КУПЛЕТ 1 line 10
      18,  // ПРИПЕВ 1 line 19
      26,  // КУПЛЕТ 2 line 27
      50,  // ПРИПЕВ 2 line 51 (Криптаны, стартаперы,)
      56,  // КУПЛЕТ 3 line 57
      70,  // АУТРО line 71
      74,  // АУТРО line 75 (closing line)
    ];

    let savedLyricsShot = false;
    for (const idx of lyricCheckIndices) {
      const seg = lyricsSegs[idx];
      const targetSec = seg.startSec + (seg.endSec - seg.startSec) * 0.35;
      await scrubAudioTo(page, targetSec);

      const st = await getAppState(page);
      assert(
        st.dataState === 'lyrics',
        `${name} line ${idx + 1}: expected data-state='lyrics', got '${st.dataState}' at ${targetSec.toFixed(2)}s`
      );
      if (st.dataSection !== null) {
        assert(
          st.dataSection === seg.section,
          `${name} line ${idx + 1}: expected data-section='${seg.section}', got '${st.dataSection}'`
        );
      }
      if (st.dataLineIndex !== null) {
        assert(
          Number(st.dataLineIndex) === seg.lineIndex,
          `${name} line ${idx + 1}: expected data-line-index=${seg.lineIndex}, got ${st.dataLineIndex}`
        );
      }
      assert(st.bodyText.includes(seg.section), `${name} line ${idx + 1}: section header '${seg.section}' not visible`);

      const visLines = await getVisibleLyricLines(page, allLyricTexts);
      assert(
        visLines.length >= 1 && visLines.length <= 6,
        `${name} line ${idx + 1}: expected 1..6 visible lyric lines, got ${visLines.length} (${JSON.stringify(visLines)})`
      );
      assert(
        visLines.includes(seg.text),
        `${name} line ${idx + 1}: active verbatim line missing from visible teleprompter.\n  expected: ${seg.text}\n  visible: ${JSON.stringify(visLines)}`
      );

      await assertLayoutClean(page, `${name}-lyrics-${idx + 1}`);
      if (!savedLyricsShot) {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}-lyrics.png`) });
        savedLyricsShot = true;
      }

      // Test Pause / Resume in КУПЛЕТ 1 (first checkpoint)
      if (idx === 0) {
        const pauseBtn = page.getByRole('button', { name: /^Пауза$/i });
        assert(await pauseBtn.isVisible(), `${name}: Пауза button not visible during lyrics`);
        await pauseBtn.click();
        await page.waitForFunction(() => document.querySelector('audio')?.paused === true);
        const pausedSt = await getAppState(page);
        assert(pausedSt.dataState === 'lyrics', `${name}: pausing should keep lyrics view visible`);
        await assertLayoutClean(page, `${name}-lyrics-paused`);

        const resumeBtn = page.getByRole('button', { name: /^Продолжить$/i });
        assert(await resumeBtn.isVisible(), `${name}: Продолжить button not visible when paused`);
        await resumeBtn.click();
        await page.waitForFunction(() => document.querySelector('audio')?.paused === false);
      }
    }

    // Interlude checkpoints (Interlude 1 & Interlude 5)
    for (let k = 0; k < interludes.length; k++) {
      if (k !== 0 && k !== 4) continue;
      const seg = interludes[k];
      const targetSec = seg.startSec + 1.2;
      await scrubAudioTo(page, targetSec);
      const st = await getAppState(page);
      assert(
        st.dataState === 'interlude',
        `${name} ${seg.id}: expected data-state='interlude', got '${st.dataState}'`
      );
      assert(/[1-4]/.test(st.bodyText), `${name} ${seg.id}: interlude countdown missing`);
      assert(
        st.bodyText.includes(seg.nextLinePreview),
        `${name} ${seg.id}: nextLinePreview '${seg.nextLinePreview}' not visible`
      );
      assert(
        st.bodyText.includes(seg.nextSection),
        `${name} ${seg.id}: nextSection '${seg.nextSection}' not visible`
      );
      await assertLayoutClean(page, `${name}-${seg.id}`);

      if (k === 0) {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}-interlude.png`) });
        // Also test Pause/Resume during interlude
        const pauseBtn = page.getByRole('button', { name: /^Пауза$/i });
        await pauseBtn.click();
        await page.waitForFunction(() => document.querySelector('audio')?.paused === true);
        assert((await getAppState(page)).dataState === 'interlude', `${name}: interlude should remain visible on pause`);
        await page.getByRole('button', { name: /^Продолжить$/i }).click();
        await page.waitForFunction(() => document.querySelector('audio')?.paused === false);
      }
    }

    // Test Сначала (Restart) control
    const restartBtn = page.getByRole('button', { name: /^Сначала$/i });
    assert(await restartBtn.isVisible(), `${name}: Сначала button not visible`);
    await restartBtn.click();
    await page.waitForFunction(() => {
      const app = document.querySelector('#app');
      const audio = document.querySelector('audio');
      return app?.getAttribute('data-state') === 'intro' && audio && !audio.paused && audio.currentTime < 2.5;
    }, { timeout: 5000 });

    // Test OUTRO_FADE
    await scrubAudioTo(page, outroFadeSeg.startSec + 1.5);
    const outroSt = await getAppState(page);
    assert(
      outroSt.dataState === 'outro_fade',
      `${name}: expected data-state='outro_fade', got '${outroSt.dataState}'`
    );
    await assertLayoutClean(page, `${name}-outro-fade`);

    // Trigger natural <audio> ended event by seeking near EOF while playing
    await page.evaluate(async () => {
      const audio = document.querySelector('audio');
      if (audio.paused) await audio.play();
      const target = Math.max(0, audio.duration - 0.35);
      audio.currentTime = target;
    });
    await page.waitForFunction(() => {
      const app = document.querySelector('#app');
      return app?.getAttribute('data-state') === 'ended';
    }, { timeout: 8000 });

    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const endedSt = await getAppState(page);
    assert(endedSt.dataState === 'ended', `${name}: expected ended state`);
    assert(
      endedSt.bodyText.includes('С наступающим, пацаны. Всем добра.'),
      `${name}: ended state missing closing toast`
    );
    const replayBtn = page.getByRole('button', { name: /Повторить сначала/i });
    assert(await replayBtn.isVisible(), `${name}: Повторить сначала button not visible in ended state`);
    await assertLayoutClean(page, `${name}-ended`);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}-ended.png`) });

    // Verify replay from ended works
    await replayBtn.click();
    await page.waitForFunction(() => {
      const app = document.querySelector('#app');
      const audio = document.querySelector('audio');
      return app?.getAttribute('data-state') === 'intro' && audio && !audio.paused && audio.currentTime < 2.5;
    }, { timeout: 5000 });

    // Final error & network checks
    assert(consoleErrors.length === 0, `${name}: console errors: ${JSON.stringify(consoleErrors)}`);
    assert(pageErrors.length === 0, `${name}: page errors: ${JSON.stringify(pageErrors)}`);
    assert(badResponses.length === 0, `${name}: HTTP >= 400 responses: ${JSON.stringify(badResponses)}`);
    assert(
      mp3Statuses.some((s) => s === 200 || s === 206),
      `${name}: expected 200/206 response for novogodnyaya-beat.mp3, got ${JSON.stringify(mp3Statuses)}`
    );

    console.log(`[PASS] ${name}: all states, controls, layout, network (${mp3Statuses.join(',')}), and screenshots verified.`);
  } finally {
    await context.close();
  }
}

async function main() {
  const arg = process.argv[2];
  let serverObj = null;
  let baseUrl = arg && arg !== 'local' ? arg : null;

  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  let browser;
  try {
    if (!baseUrl) {
      serverObj = await startStaticServer(ROOT);
      baseUrl = serverObj.baseUrl;
      console.log(`Started local Range-capable static server at ${baseUrl}`);
    } else if (!baseUrl.endsWith('/')) {
      baseUrl += '/';
    }

    const timingUrl = new URL('data/timing.json', baseUrl).toString();
    const timingRes = await fetch(timingUrl);
    assert(timingRes.ok, `Failed to fetch ${timingUrl}: HTTP ${timingRes.status}`);
    const timing = await timingRes.json();

    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ['--no-sandbox'],
    });

    await verifyViewport(browser, baseUrl, timing, { name: 'mobile-375', width: 375, height: 812 });
    await verifyViewport(browser, baseUrl, timing, { name: 'desktop-1280', width: 1280, height: 800 });

    console.log('\nALL BROWSER E2E VERIFICATION CHECKS PASSED.');
  } finally {
    if (browser) await browser.close();
    if (serverObj) {
      await new Promise((resolve) => serverObj.server.close(resolve));
    }
  }
}

main().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
