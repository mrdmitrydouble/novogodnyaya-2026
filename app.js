(() => {
  'use strict';

  const TIMING_URL = './data/timing.json';
  const DEFAULT_READ_RATIO = 0.78;
  const DEFAULT_CLOSING_TEXT = 'С наступающим, пацаны. Всем добра.';

  const appEl = document.getElementById('app');
  const audio = document.getElementById('beat-audio');

  const playerHeader = document.getElementById('player-header');
  const stageBadge = document.getElementById('stage-badge');
  const pausedBadge = document.getElementById('paused-badge');
  const beatDotEls = Array.from(document.querySelectorAll('#beat-dots .beat-dot'));
  const pauseBtn = document.getElementById('pause-btn');
  const restartBtn = document.getElementById('restart-btn');

  const prestartView = document.getElementById('prestart-view');
  const metaKicker = document.getElementById('meta-kicker');
  const metaTitle = document.getElementById('meta-title');
  const metaSubtitle = document.getElementById('meta-subtitle');
  const startBtn = document.getElementById('start-btn');
  const statusError = document.getElementById('status-error');

  const waitView = document.getElementById('wait-view');
  const waitBanner = document.getElementById('wait-banner');
  const waitCountdown = document.getElementById('wait-countdown');
  const waitCountdownUnit = document.getElementById('wait-countdown-unit');
  const waitProgressFill = document.getElementById('wait-progress-fill');
  const waitNextSection = document.getElementById('wait-next-section');
  const waitPreview = document.getElementById('wait-preview');

  const lyricsView = document.getElementById('lyrics-view');
  const lyricsSectionTitle = document.getElementById('lyrics-section-title');
  const lyricsLineCounter = document.getElementById('lyrics-line-counter');
  const teleprompterLines = document.getElementById('teleprompter-lines');
  const upcomingSectionCue = document.getElementById('upcoming-section-cue');

  const outroView = document.getElementById('outro-view');
  const outroFinalLine = document.getElementById('outro-final-line');
  const outroFadeFill = document.getElementById('outro-fade-fill');

  const endedView = document.getElementById('ended-view');
  const endedClosingText = document.getElementById('ended-closing-text');
  const replayBtn = document.getElementById('replay-btn');

  const snowCanvas = document.getElementById('snow-canvas');

  let timingData = null;
  let timingError = null;
  let lyricSegments = [];
  let hasStarted = false;
  let rafId = null;

  let renderedLineIndex = -1;
  let activeLineEl = null;
  let activeProgressFillEl = null;
  let lastBeatIndex = -1;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function showError(message) {
    if (!statusError) return;
    statusError.textContent = message;
    statusError.hidden = false;
  }

  function clearError() {
    if (!statusError) return;
    statusError.textContent = '';
    statusError.hidden = true;
  }

  function applyTimingData(data) {
    timingData = data;
    timingError = null;

    const meta = data.meta || {};
    if (meta.kicker) metaKicker.textContent = meta.kicker;
    if (meta.title) metaTitle.textContent = meta.title;
    if (meta.subtitle) metaSubtitle.textContent = meta.subtitle;
    if (meta.closingText) {
      endedClosingText.textContent = meta.closingText;
    } else {
      endedClosingText.textContent = DEFAULT_CLOSING_TEXT;
    }

    if (meta.audioSrc && audio.getAttribute('src') !== meta.audioSrc) {
      audio.src = meta.audioSrc;
    }

    lyricSegments = (data.segments || []).filter((seg) => seg.type === 'lyric');
    if (lyricSegments.length > 0) {
      outroFinalLine.textContent = lyricSegments[lyricSegments.length - 1].text;
    }

    startBtn.disabled = false;
  }

  const timingPromise = fetch(TIMING_URL)
    .then((response) => {
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} loading ${TIMING_URL}`);
      }
      return response.json();
    })
    .then((data) => {
      applyTimingData(data);
      return data;
    })
    .catch((err) => {
      timingError = err;
      startBtn.disabled = false;
      showError('Не удалось загрузить разметку трека. Проверьте соединение и обновите страницу.');
      return null;
    });

  function setAppState(nextState) {
    if (appEl.dataset.state !== nextState) {
      appEl.dataset.state = nextState;
    }

    const isActivePlayback =
      nextState === 'intro' ||
      nextState === 'lyrics' ||
      nextState === 'interlude' ||
      nextState === 'outro_fade';

    playerHeader.hidden = !isActivePlayback;
    prestartView.hidden = nextState !== 'prestart';
    waitView.hidden = nextState !== 'intro' && nextState !== 'interlude';
    lyricsView.hidden = nextState !== 'lyrics';
    outroView.hidden = nextState !== 'outro_fade';
    endedView.hidden = nextState !== 'ended';
  }

  function updatePausedIndicator() {
    const isPaused = audio.paused && !audio.ended && hasStarted;
    pauseBtn.textContent = isPaused ? 'Продолжить' : 'Пауза';
    pauseBtn.setAttribute('aria-pressed', isPaused ? 'true' : 'false');
    pausedBadge.hidden = !isPaused;
  }

  function findSegmentAtTime(t) {
    const segments = timingData.segments;
    if (!segments || segments.length === 0) return null;

    const first = segments[0];
    const last = segments[segments.length - 1];

    if (t < first.startSec) return first;
    if (t >= last.endSec) return last;

    let lo = 0;
    let hi = segments.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const seg = segments[mid];
      if (t < seg.startSec) {
        hi = mid - 1;
      } else if (t >= seg.endSec) {
        lo = mid + 1;
      } else {
        return seg;
      }
    }
    return last;
  }

  function findNextSectionAfter(seg) {
    const segments = timingData.segments || [];
    const idx = segments.indexOf(seg);
    if (idx === -1) return null;
    for (let i = idx + 1; i < segments.length; i += 1) {
      if (segments[i].type === 'instrumental' && segments[i].nextSection) {
        return { kind: 'interlude', nextSection: segments[i].nextSection };
      }
      if (segments[i].type === 'instrumental' && segments[i].uiState === 'outro_fade') {
        return { kind: 'outro', nextSection: null };
      }
      if (segments[i].type === 'lyric' && segments[i].section !== seg.section) {
        return { kind: 'section', nextSection: segments[i].section };
      }
    }
    return null;
  }

  function updateBeatDots(t) {
    const audioMeta = timingData.audio || {};
    const firstBeat = typeof audioMeta.firstBeatOffsetSec === 'number' ? audioMeta.firstBeatOffsetSec : 0;
    const beatSec = audioMeta.beatSec || 0.67665;
    const rel = t - firstBeat;
    const beatIndex = rel < 0 ? 0 : Math.floor(rel / beatSec) % 4;

    if (beatIndex === lastBeatIndex) return;
    lastBeatIndex = beatIndex;

    for (let i = 0; i < beatDotEls.length; i += 1) {
      const dot = beatDotEls[i];
      const active = i === beatIndex;
      dot.classList.toggle('is-active', active);
      dot.classList.toggle('is-downbeat', i === 0);
    }
  }

  function renderWaitView(seg, t) {
    const barSec = (timingData.audio && timingData.audio.barSec) || 2.706599;
    const totalBars = Math.max(1, seg.endBar - seg.startBar + 1);
    const remainingSec = Math.max(0, seg.endSec - t);
    const barsLeft = clamp(Math.ceil(remainingSec / barSec), 1, totalBars);

    if (seg.uiState === 'intro') {
      waitBanner.textContent = 'Слушай бит · скоро вступление';
    } else {
      const nextName = seg.nextSection ? ` ${seg.nextSection}` : '';
      waitBanner.textContent = `Проигрыш · скоро${nextName}`;
    }

    waitCountdown.textContent = String(barsLeft);
    waitCountdownUnit.textContent = barsLeft === 1 ? 'такт до входа' : 'такта до входа';

    const dur = Math.max(0.001, seg.endSec - seg.startSec);
    const progress = clamp((t - seg.startSec) / dur, 0, 1);
    waitProgressFill.style.transform = `scaleX(${progress.toFixed(4)})`;

    waitNextSection.textContent = seg.nextSection || '';
    waitNextSection.hidden = !seg.nextSection;

    if (seg.nextLinePreview) {
      waitPreview.textContent = `Далее: ${seg.nextLinePreview}`;
      waitPreview.hidden = false;
    } else {
      waitPreview.textContent = '';
      waitPreview.hidden = true;
    }
  }

  function buildTeleprompterWindow(seg) {
    const activeIdx = seg.lineIndex;
    renderedLineIndex = activeIdx;
    activeLineEl = null;
    activeProgressFillEl = null;

    let posInSection = 0;
    for (let i = activeIdx - 1; i >= 0; i -= 1) {
      if (lyricSegments[i].section === seg.section) {
        posInSection += 1;
      } else {
        break;
      }
    }

    const prevCount = posInSection >= 2 ? 2 : (activeIdx > 0 ? 1 : 0);
    const startIdx = Math.max(0, activeIdx - prevCount);
    const maxNext = 3;
    const endIdx = Math.min(lyricSegments.length - 1, activeIdx + maxNext);

    const frag = document.createDocumentFragment();
    let prevRenderedSeg = null;

    for (let i = startIdx; i <= endIdx; i += 1) {
      const item = lyricSegments[i];
      const lineDiv = document.createElement('div');
      lineDiv.className = 'lyric-line';
      lineDiv.dataset.lineIndex = String(item.lineIndex);

      if (prevRenderedSeg && (prevRenderedSeg.section !== item.section || prevRenderedSeg.stanza !== item.stanza)) {
        lineDiv.classList.add('has-stanza-gap');
      }

      if (i < activeIdx) {
        lineDiv.dataset.role = 'prev';
      } else if (i === activeIdx) {
        lineDiv.dataset.role = 'active';
      } else {
        lineDiv.dataset.role = 'next';
        lineDiv.dataset.offset = String(i - activeIdx);
      }

      if (i !== activeIdx && item.section !== seg.section) {
        const tag = document.createElement('span');
        tag.className = 'lyric-line-section-tag';
        tag.textContent = i > activeIdx ? `Далее · ${item.section}` : item.section;
        lineDiv.appendChild(tag);
      }

      const textP = document.createElement('p');
      textP.className = 'lyric-line-text';
      textP.textContent = item.text;
      lineDiv.appendChild(textP);

      if (i === activeIdx) {
        const footer = document.createElement('div');
        footer.className = 'lyric-active-footer';

        const track = document.createElement('div');
        track.className = 'lyric-progress-track';

        const fill = document.createElement('div');
        fill.className = 'lyric-progress-fill';
        track.appendChild(fill);

        const cue = document.createElement('span');
        cue.className = 'breath-cue';
        cue.textContent = 'пауза в такт';

        footer.appendChild(track);
        footer.appendChild(cue);
        lineDiv.appendChild(footer);

        activeLineEl = lineDiv;
        activeProgressFillEl = fill;
      }

      frag.appendChild(lineDiv);
      prevRenderedSeg = item;
    }

    teleprompterLines.replaceChildren(frag);
    lyricsSectionTitle.textContent = seg.section;
    lyricsLineCounter.textContent = `${activeIdx + 1} / ${lyricSegments.length}`;

    let remainingInSection = 0;
    for (let i = activeIdx + 1; i < lyricSegments.length; i += 1) {
      if (lyricSegments[i].section === seg.section) {
        remainingInSection += 1;
      } else {
        break;
      }
    }

    if (remainingInSection <= 1) {
      const nextInfo = findNextSectionAfter(seg);
      if (nextInfo && nextInfo.kind === 'interlude') {
        upcomingSectionCue.textContent = `Скоро проигрыш → ${nextInfo.nextSection}`;
        upcomingSectionCue.hidden = false;
      } else if (nextInfo && nextInfo.kind === 'outro') {
        upcomingSectionCue.textContent = 'Скоро финальный бит';
        upcomingSectionCue.hidden = false;
      } else {
        upcomingSectionCue.hidden = true;
      }
    } else {
      upcomingSectionCue.hidden = true;
    }
  }

  function updateActiveLyricProgress(seg, t) {
    if (!activeLineEl || !activeProgressFillEl) return;
    const duration = Math.max(0.001, seg.endSec - seg.startSec);
    const slotProgress = clamp((t - seg.startSec) / duration, 0, 1);
    const readRatio = typeof seg.readRatio === 'number' ? seg.readRatio : DEFAULT_READ_RATIO;
    const fillScale = clamp(slotProgress / readRatio, 0, 1);

    activeProgressFillEl.style.transform = `scaleX(${fillScale.toFixed(4)})`;
    activeLineEl.classList.toggle('is-breath-pause', slotProgress >= readRatio);
  }

  function renderOutroFade(seg, t) {
    const dur = Math.max(0.001, seg.endSec - seg.startSec);
    const remainingRatio = clamp(1 - (t - seg.startSec) / dur, 0, 1);
    outroFadeFill.style.transform = `scaleX(${remainingRatio.toFixed(4)})`;
  }

  function syncUI() {
    if (!timingData) return;

    if (!hasStarted && audio.paused && audio.currentTime === 0 && !audio.ended) {
      setAppState('prestart');
      appEl.dataset.section = '';
      appEl.dataset.lineIndex = '-1';
      appEl.dataset.bar = '0';
      return;
    }

    if (audio.ended) {
      setAppState('ended');
      appEl.dataset.section = 'АУТРО';
      appEl.dataset.lineIndex = '-1';
      appEl.dataset.bar = String((timingData.audio && timingData.audio.totalBars) || 164);
      renderedLineIndex = -1;
      stopRafLoop();
      return;
    }

    const t = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const seg = findSegmentAtTime(t);
    if (!seg) return;

    const firstBeat = (timingData.audio && typeof timingData.audio.firstBeatOffsetSec === 'number')
      ? timingData.audio.firstBeatOffsetSec
      : 0;
    const barSec = (timingData.audio && timingData.audio.barSec) || 2.706599;
    const rawBar = Math.floor((t - firstBeat) / barSec) + 1;
    const currentBar = clamp(rawBar, seg.startBar, seg.endBar);

    appEl.dataset.bar = String(currentBar);

    const nextState = seg.uiState || (seg.type === 'lyric' ? 'lyrics' : 'interlude');
    setAppState(nextState);
    updatePausedIndicator();
    updateBeatDots(t);

    if (nextState === 'lyrics') {
      appEl.dataset.section = seg.section || '';
      appEl.dataset.lineIndex = String(seg.lineIndex);
      stageBadge.textContent = seg.section || 'Текст';

      if (seg.lineIndex !== renderedLineIndex) {
        buildTeleprompterWindow(seg);
      }
      updateActiveLyricProgress(seg, t);
    } else if (nextState === 'intro' || nextState === 'interlude') {
      renderedLineIndex = -1;
      const label = seg.label || (nextState === 'intro' ? 'Вступление' : 'Проигрыш');
      appEl.dataset.section = label;
      appEl.dataset.lineIndex = '-1';
      stageBadge.textContent = label;
      renderWaitView(seg, t);
    } else if (nextState === 'outro_fade') {
      renderedLineIndex = -1;
      const label = seg.label || 'Финальный бит';
      appEl.dataset.section = label;
      appEl.dataset.lineIndex = '-1';
      stageBadge.textContent = label;
      renderOutroFade(seg, t);
    }
  }

  function rafTick() {
    rafId = null;
    if (audio.paused || audio.ended) return;
    syncUI();
    rafId = window.requestAnimationFrame(rafTick);
  }

  function startRafLoop() {
    if (rafId !== null) return;
    if (!audio.paused && !audio.ended) {
      rafId = window.requestAnimationFrame(rafTick);
    }
  }

  function stopRafLoop() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function handleAudioPlaybackError(err) {
    stopRafLoop();
    hasStarted = false;
    setAppState('prestart');
    if (timingError || (err && err.name === 'AbortError')) {
      return;
    }
    const msg = err && err.name === 'NotAllowedError'
      ? 'Браузер заблокировал автозапуск звука. Нажмите кнопку ещё раз и проверьте, что звук включён.'
      : 'Не удалось воспроизвести аудио. Проверьте подключение и нажмите кнопку ещё раз.';
    showError(msg);
  }

  function abortPendingPlaybackForTimingError() {
    stopRafLoop();
    hasStarted = false;
    try {
      audio.pause();
      if (audio.readyState > 0 && audio.currentTime > 0) {
        audio.currentTime = 0;
      }
    } catch (_) {}
    setAppState('prestart');
    showError('Не удалось загрузить разметку трека. Проверьте соединение и обновите страницу.');
  }

  function startOrRestartFromBeginning() {
    clearError();
    if (timingError) {
      abortPendingPlaybackForTimingError();
      return;
    }

    hasStarted = true;
    renderedLineIndex = -1;

    let playPromise;
    try {
      if (audio.readyState > 0 && (audio.currentTime > 0 || audio.ended)) {
        audio.currentTime = 0;
      }
      // Synchronous audio.play() inside click handler preserves iOS Safari user gesture token
      playPromise = audio.play();
    } catch (err) {
      handleAudioPlaybackError(err);
      return;
    }

    if (playPromise && typeof playPromise.then === 'function') {
      playPromise.catch((err) => {
        handleAudioPlaybackError(err);
      });
    }

    if (timingData) {
      syncUI();
      startRafLoop();
    } else {
      timingPromise.then((data) => {
        if (!data || timingError) {
          abortPendingPlaybackForTimingError();
          return;
        }
        if (hasStarted) {
          syncUI();
          startRafLoop();
        }
      });
    }
  }

  startBtn.addEventListener('click', () => {
    startOrRestartFromBeginning();
  });

  restartBtn.addEventListener('click', () => {
    startOrRestartFromBeginning();
  });

  replayBtn.addEventListener('click', () => {
    startOrRestartFromBeginning();
  });

  pauseBtn.addEventListener('click', () => {
    if (!hasStarted || audio.ended) return;

    if (!audio.paused) {
      audio.pause();
      stopRafLoop();
      updatePausedIndicator();
      syncUI();
    } else {
      let playPromise;
      try {
        playPromise = audio.play();
      } catch (err) {
        handleAudioPlaybackError(err);
        return;
      }
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => handleAudioPlaybackError(err));
      }
      updatePausedIndicator();
      syncUI();
      startRafLoop();
    }
  });

  audio.addEventListener('play', () => {
    if (timingError) {
      abortPendingPlaybackForTimingError();
      return;
    }
    if (!hasStarted && audio.currentTime >= 0) {
      hasStarted = true;
    }
    updatePausedIndicator();
    syncUI();
    startRafLoop();
  });

  audio.addEventListener('playing', () => {
    if (timingError) {
      abortPendingPlaybackForTimingError();
      return;
    }
    updatePausedIndicator();
    syncUI();
    startRafLoop();
  });

  audio.addEventListener('pause', () => {
    stopRafLoop();
    if (hasStarted && !audio.ended) {
      updatePausedIndicator();
      syncUI();
    }
  });

  audio.addEventListener('seeked', () => {
    if (hasStarted || audio.currentTime > 0 || !audio.paused) {
      hasStarted = true;
      renderedLineIndex = -1;
      syncUI();
    }
  });

  audio.addEventListener('timeupdate', () => {
    if (hasStarted && timingData) {
      syncUI();
    }
  });

  audio.addEventListener('ended', () => {
    stopRafLoop();
    if (timingData) {
      syncUI();
    } else {
      setAppState('ended');
    }
  });

  audio.addEventListener('error', () => {
    stopRafLoop();
    hasStarted = false;
    setAppState('prestart');
    showError('Аудиофайл не загрузился. Попробуйте обновить страницу.');
  });

  function initSnowfall() {
    if (!snowCanvas || !snowCanvas.getContext) return;
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) return;

    const ctx = snowCanvas.getContext('2d');
    const FLAKE_COUNT = 26;
    let width = 0;
    let height = 0;

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      snowCanvas.width = Math.floor(width * dpr);
      snowCanvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    resize();
    window.addEventListener('resize', resize, { passive: true });

    const flakes = Array.from({ length: FLAKE_COUNT }, (_, idx) => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 1.0 + Math.random() * 1.7,
      vy: 14 + Math.random() * 20,
      vx: -6 + Math.random() * 12,
      phase: idx * 0.7,
      alpha: 0.12 + Math.random() * 0.28,
      isFrost: idx % 4 === 0,
    }));

    let lastTime = performance.now();

    function drawSnow(now) {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < flakes.length; i += 1) {
        const f = flakes[i];
        f.y += f.vy * dt;
        f.x += (f.vx + Math.sin(now * 0.0006 + f.phase) * 8) * dt;

        if (f.y > height + 6) {
          f.y = -6;
          f.x = Math.random() * width;
        }
        if (f.x < -8) f.x = width + 8;
        if (f.x > width + 8) f.x = -8;

        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = f.isFrost
          ? `rgba(138, 168, 214, ${f.alpha})`
          : `rgba(244, 241, 234, ${f.alpha})`;
        ctx.fill();
      }

      window.requestAnimationFrame(drawSnow);
    }

    window.requestAnimationFrame(drawSnow);
  }

  initSnowfall();
  setAppState('prestart');
})();
