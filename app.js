(() => {
  'use strict';

  const TIMING_URL = './data/timing.json';
  const FOCAL_RATIO = 0.41; // Slightly above vertical center — most natural reading line

  const appEl = document.getElementById('app');
  const audio = document.getElementById('beat-audio');

  const playerHeader = document.getElementById('player-header');
  const pauseBtn = document.getElementById('pause-btn');
  const restartBtn = document.getElementById('restart-btn');

  const prestartView = document.getElementById('prestart-view');
  const startBtn = document.getElementById('start-btn');
  const statusError = document.getElementById('status-error');

  const readerView = document.getElementById('reader-view');
  const viewport = document.getElementById('cylinder-viewport');
  const track = document.getElementById('cylinder-track');
  const scrollCue = document.getElementById('scroll-cue');

  const snowCanvas = document.getElementById('snow-canvas');

  let timingData = null;
  let timingError = null;
  let cylinderItems = [];
  let hasStarted = false;
  let hasUserScrolled = false;
  let introTimer = null;
  let cylinderRafId = null;

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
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

  function formatSectionLabel(section) {
    if (!section) return '';
    const map = {
      'КУПЛЕТ 1': '',
      'ПРИПЕВ': 'Припев',
      'КУПЛЕТ 2': 'Куплет 2',
      'КУПЛЕТ 3': 'Куплет 3',
      'АУТРО': 'Финал',
    };
    return Object.prototype.hasOwnProperty.call(map, section) ? map[section] : section;
  }

  // Prevent hanging prepositions, dangling dashes, and lonely 1-word orphan wraps
  function formatRhythmicText(text) {
    const shortWordsRe = /(^|[\s\u00A0«(])(в|во|к|ко|с|со|у|о|об|и|а|но|на|по|до|из|за|не|ни|от|он|мы|я|же|бы|ли|под|без|как|что|чтоб|где|или|все)\s+/gi;
    let out = text
      // Bind em-dash to the preceding word so it never starts a wrapped line alone
      .replace(/ — /g, '\u00A0— ')
      .replace(/ —$/g, '\u00A0—')
      // Two passes handle consecutive short words like "и в шлёпках" or "а не повод"
      .replace(shortWordsRe, '$1$2\u00A0')
      .replace(shortWordsRe, '$1$2\u00A0');

    // Bind the last two words of a line so a single orphan word never wraps alone
    out = out.replace(/\s+([^\s]+)$/, '\u00A0$1');
    return out;
  }

  function buildCylinder(data) {
    const lyricSegments = (data.segments || []).filter((seg) => seg.type === 'lyric');
    const frag = document.createDocumentFragment();
    cylinderItems = [];

    let prevSec = null;
    let prevStanza = null;

    for (let i = 0; i < lyricSegments.length; i += 1) {
      const seg = lyricSegments[i];
      const isNewSection = prevSec !== null && prevSec !== seg.section;
      const isNewStanza = !isNewSection && prevStanza !== null && prevStanza !== seg.stanza;
      const isChorus = seg.section === 'ПРИПЕВ';
      const isSpokenOutro = i === lyricSegments.length - 1;

      const item = document.createElement('div');
      item.className = 'cylinder-item';
      if (isChorus) item.classList.add('is-chorus');
      if (isSpokenOutro) item.classList.add('is-spoken');
      if (isNewSection) {
        item.classList.add('cylinder-section-gap');
      } else if (isNewStanza) {
        item.classList.add('has-stanza-gap');
      }

      if (isNewSection) {
        const labelText = formatSectionLabel(seg.section);
        if (labelText) {
          const label = document.createElement('p');
          label.className = 'cylinder-section-label';
          label.textContent = labelText;
          item.appendChild(label);
        }
      }

      const p = document.createElement('p');
      p.className = 'cylinder-line';
      p.textContent = formatRhythmicText(seg.text);
      item.appendChild(p);

      frag.appendChild(item);
      cylinderItems.push(item);

      prevSec = seg.section;
      prevStanza = seg.stanza;
    }

    // Subtle "back to top" action at the very bottom
    const endBlock = document.createElement('div');
    endBlock.className = 'cylinder-end';
    const topBtn = document.createElement('button');
    topBtn.type = 'button';
    topBtn.className = 'cylinder-end-btn';
    topBtn.textContent = 'Наверх';
    topBtn.addEventListener('click', () => {
      viewport.scrollTo({ top: 0, behavior: 'smooth' });
    });
    endBlock.appendChild(topBtn);
    frag.appendChild(endBlock);

    track.replaceChildren(frag);
  }

  const timingPromise = fetch(TIMING_URL)
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    })
    .then((data) => {
      timingData = data;
      timingError = null;
      if (data.meta && data.meta.audioSrc && audio.getAttribute('src') !== data.meta.audioSrc) {
        audio.src = data.meta.audioSrc;
      }
      buildCylinder(data);
      startBtn.disabled = false;
      return data;
    })
    .catch((err) => {
      timingError = err;
      startBtn.disabled = false;
      showError('Не удалось загрузить текст. Проверьте соединение и обновите страницу.');
      return null;
    });

  // Soft 3D cylinder effect based on each line's distance from focal zone
  function updateCylinderVisuals() {
    cylinderRafId = null;
    if (cylinderItems.length === 0) return;

    const vpRect = viewport.getBoundingClientRect();
    const vpHeight = vpRect.height || window.innerHeight;
    const focalY = vpRect.top + vpHeight * FOCAL_RATIO;
    const maxDist = vpHeight * 0.44;

    let closestItem = null;
    let closestAbsDist = Infinity;

    for (let i = 0; i < cylinderItems.length; i += 1) {
      const el = cylinderItems[i];
      const rect = el.getBoundingClientRect();

      // Skip items far outside viewport for smooth 60fps
      if (rect.bottom < vpRect.top - 140 || rect.top > vpRect.bottom + 140) {
        el.classList.remove('is-focus');
        continue;
      }

      const centerY = rect.top + rect.height * 0.5;
      const signedDist = centerY - focalY;
      const absDist = Math.abs(signedDist);
      const norm = clamp(absDist / maxDist, 0, 1);

      if (absDist < closestAbsDist) {
        closestAbsDist = absDist;
        closestItem = el;
      }

      // Smooth bell-curve opacity & gentle cylindrical curvature (max scale = 1.0 so focused text never clips or reflows)
      const opacity = 0.14 + 0.86 * Math.pow(1 - norm, 1.55);
      const scale = 0.94 + 0.06 * Math.pow(1 - norm, 1.4);
      const tiltDeg = clamp((-signedDist / maxDist) * 12, -12, 12);

      el.style.opacity = opacity.toFixed(3);
      el.style.transform = `scale(${scale.toFixed(4)}) rotateX(${tiltDeg.toFixed(2)}deg)`;
      el.classList.remove('is-focus');
    }

    if (closestItem && closestAbsDist < 120) {
      closestItem.classList.add('is-focus');
    }
  }

  function scheduleCylinderUpdate() {
    if (cylinderRafId === null) {
      cylinderRafId = window.requestAnimationFrame(updateCylinderVisuals);
    }
  }

  function hideScrollCue() {
    if (introTimer) {
      window.clearTimeout(introTimer);
      introTimer = null;
    }
    scrollCue.classList.remove('is-visible');
  }

  function finishIntroGlideImmediately() {
    if (track.classList.contains('is-entering') || track.classList.contains('is-gliding')) {
      track.classList.remove('is-entering', 'is-gliding');
      scheduleCylinderUpdate();
    }
  }

  function onUserInteractScroll() {
    finishIntroGlideImmediately();
    if (!hasUserScrolled && viewport.scrollTop > 18) {
      hasUserScrolled = true;
      hideScrollCue();
    }
  }

  viewport.addEventListener('scroll', () => {
    scheduleCylinderUpdate();
    if (!hasUserScrolled && viewport.scrollTop > 18) {
      hasUserScrolled = true;
      hideScrollCue();
    }
  }, { passive: true });

  viewport.addEventListener('wheel', onUserInteractScroll, { passive: true });
  viewport.addEventListener('touchstart', finishIntroGlideImmediately, { passive: true });

  // Desktop click-and-drag scrolling so dragging with mouse feels like spinning a cylinder
  let isDragging = false;
  let dragStartY = 0;
  let dragStartScroll = 0;

  viewport.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    if (e.target.closest('button')) return;
    isDragging = true;
    dragStartY = e.clientY;
    dragStartScroll = viewport.scrollTop;
    viewport.classList.add('is-dragging');
    finishIntroGlideImmediately();
  });

  window.addEventListener('pointermove', (e) => {
    if (!isDragging) return;
    const dy = e.clientY - dragStartY;
    viewport.scrollTop = dragStartScroll - dy;
  });

  window.addEventListener('pointerup', () => {
    if (!isDragging) return;
    isDragging = false;
    viewport.classList.remove('is-dragging');
  });

  window.addEventListener('resize', scheduleCylinderUpdate, { passive: true });

  function updatePausedIndicator() {
    const isPaused = audio.paused && hasStarted;
    pauseBtn.setAttribute('aria-pressed', isPaused ? 'true' : 'false');
    pauseBtn.setAttribute('aria-label', isPaused ? 'Продолжить' : 'Пауза');
  }

  // Continuous organic beat envelope (0..1) for ambient snow & glow breathing
  function sampleBeatPulse() {
    if (!hasStarted || audio.paused || !timingData || !timingData.audio) {
      return { pulse: 0, downbeat: 0 };
    }
    const firstBeat = typeof timingData.audio.firstBeatOffsetSec === 'number'
      ? timingData.audio.firstBeatOffsetSec
      : 0;
    const beatSec = timingData.audio.beatSec || 0.67665;
    const rel = (Number.isFinite(audio.currentTime) ? audio.currentTime : 0) - firstBeat;
    if (rel < 0) return { pulse: 0, downbeat: 0 };

    const beatFloat = rel / beatSec;
    const beatIndex = Math.floor(beatFloat) % 4;
    const phase = beatFloat - Math.floor(beatFloat);

    // Smooth, rounded attack and gentle decay (organic breath, never a harsh flash)
    const wave = Math.sin(Math.PI * Math.pow(phase, 0.55));
    const pulse = wave * wave;
    const downbeat = beatIndex === 0 ? pulse : 0;
    return { pulse, downbeat };
  }

  function setPlayingState() {
    appEl.dataset.state = 'playing';
    playerHeader.hidden = false;
    prestartView.hidden = true;
    readerView.hidden = false;
  }

  function runIntroRise() {
    hasUserScrolled = false;
    hideScrollCue();
    viewport.scrollTop = 0;

    track.classList.remove('is-gliding');
    track.classList.add('is-entering');

    // Trigger gentle rise from below on the next frame
    window.requestAnimationFrame(() => {
      scheduleCylinderUpdate();
      window.requestAnimationFrame(() => {
        track.classList.remove('is-entering');
        track.classList.add('is-gliding');

        // Keep cylinder visuals crisp during the 3.2s glide
        const glideStart = performance.now();
        function glideFrame(now) {
          updateCylinderVisuals();
          if (now - glideStart < 3300 && track.classList.contains('is-gliding')) {
            window.requestAnimationFrame(glideFrame);
          } else {
            track.classList.remove('is-gliding');
            updateCylinderVisuals();
          }
        }
        window.requestAnimationFrame(glideFrame);
      });
    });

    // Show gentle scroll cue once text settles, unless user already scrolled
    introTimer = window.setTimeout(() => {
      if (!hasUserScrolled) {
        scrollCue.classList.add('is-visible');
      }
    }, 3100);
  }

  function startOrRestart() {
    clearError();
    if (timingError) {
      showError('Не удалось загрузить текст. Обновите страницу.');
      return;
    }

    hasStarted = true;
    audio.loop = true;

    let playPromise;
    try {
      if (audio.readyState > 0 && audio.currentTime > 0) {
        audio.currentTime = 0;
      }
      playPromise = audio.play();
    } catch (err) {
      hasStarted = false;
      showError('Не удалось запустить звук. Нажмите кнопку ещё раз.');
      return;
    }

    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch((err) => {
        if (err && err.name === 'AbortError') return;
        hasStarted = false;
        appEl.dataset.state = 'prestart';
        playerHeader.hidden = true;
        prestartView.hidden = false;
        readerView.hidden = true;
        showError('Браузер заблокировал звук. Нажмите кнопку ещё раз.');
      });
    }

    const enterReader = () => {
      setPlayingState();
      updatePausedIndicator();
      runIntroRise();
    };

    if (timingData) {
      enterReader();
    } else {
      timingPromise.then((data) => {
        if (data && hasStarted) enterReader();
      });
    }
  }

  startBtn.addEventListener('click', startOrRestart);
  restartBtn.addEventListener('click', startOrRestart);

  pauseBtn.addEventListener('click', () => {
    if (!hasStarted) return;
    if (!audio.paused) {
      audio.pause();
      updatePausedIndicator();
    } else {
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
      updatePausedIndicator();
    }
  });

  audio.addEventListener('play', () => {
    updatePausedIndicator();
  });

  audio.addEventListener('pause', () => {
    updatePausedIndicator();
  });

  function initSnowfall() {
    if (!snowCanvas || !snowCanvas.getContext) return;
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) return;

    const ctx = snowCanvas.getContext('2d');
    const FLAKE_COUNT = 44;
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

    // Three depth layers: distant mist, mid flakes, and a few soft wide bokeh flakes
    const flakes = Array.from({ length: FLAKE_COUNT }, (_, idx) => {
      const layer = idx % 6 === 0 ? 2 : (idx % 2 === 0 ? 1 : 0);
      const radius = layer === 2
        ? 3.2 + Math.random() * 2.4
        : (layer === 1 ? 1.5 + Math.random() * 1.4 : 0.8 + Math.random() * 0.9);
      const baseAlpha = layer === 2
        ? 0.055 + Math.random() * 0.055
        : (layer === 1 ? 0.11 + Math.random() * 0.14 : 0.08 + Math.random() * 0.11);
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: radius,
        layer,
        vy: layer === 2 ? 10 + Math.random() * 10 : (layer === 1 ? 14 + Math.random() * 14 : 8 + Math.random() * 10),
        vx: -5 + Math.random() * 10,
        swayAmp: 6 + Math.random() * 10,
        phase: idx * 0.83,
        baseAlpha,
        tone: idx % 5 === 0 ? 'gold' : (idx % 3 === 0 ? 'frost' : 'snow'),
      };
    });

    let lastTime = performance.now();
    let smoothPulse = 0;
    let smoothDownbeat = 0;

    function drawSnow(now) {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const { pulse, downbeat } = sampleBeatPulse();
      // Silky low-pass smoothing so rhythm feels like an organic winter breath
      smoothPulse += (pulse - smoothPulse) * Math.min(1, dt * 8.5);
      smoothDownbeat += (downbeat - smoothDownbeat) * Math.min(1, dt * 6.5);

      ctx.clearRect(0, 0, width, height);

      // Expansive, barely-conscious peripheral radial pulse in rhythm with the beat
      if (smoothPulse > 0.004) {
        const cx = width * 0.5;
        const cy = height * 0.44;
        const outerR = Math.max(width, height) * (0.68 + smoothPulse * 0.12);
        const grad = ctx.createRadialGradient(cx, cy, outerR * 0.06, cx, cy, outerR);
        const warmAlpha = 0.022 * smoothPulse + 0.018 * smoothDownbeat;
        const coolAlpha = 0.032 * smoothPulse;
        grad.addColorStop(0, `rgba(231, 197, 120, ${warmAlpha.toFixed(4)})`);
        grad.addColorStop(0.55, `rgba(110, 148, 206, ${coolAlpha.toFixed(4)})`);
        grad.addColorStop(1, 'rgba(11, 15, 23, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);
      }

      // Expansive beat-reactive drift: gentle rhythmic surge + soft breathing glow
      const beatLift = 1 + smoothPulse * 0.85 + smoothDownbeat * 0.35;
      const lateralBreeze = Math.sin(now * 0.00045) * (6 + smoothPulse * 14);

      for (let i = 0; i < flakes.length; i += 1) {
        const f = flakes[i];
        const depthFactor = f.layer === 2 ? 1.15 : (f.layer === 1 ? 1.0 : 0.72);
        f.y += f.vy * beatLift * depthFactor * dt;
        f.x += (f.vx + lateralBreeze * depthFactor + Math.sin(now * 0.0007 + f.phase) * f.swayAmp) * dt;

        if (f.y > height + 14) {
          f.y = -14;
          f.x = Math.random() * width;
        }
        if (f.x < -16) f.x = width + 16;
        if (f.x > width + 16) f.x = -16;

        const r = f.r * (1 + smoothPulse * 0.18 + smoothDownbeat * 0.08);
        const alpha = clamp(f.baseAlpha * (1 + smoothPulse * 0.55 + smoothDownbeat * 0.25), 0.03, 0.34);

        const rgb = f.tone === 'gold'
          ? '235, 205, 138'
          : (f.tone === 'frost' ? '154, 182, 224' : '247, 244, 237');

        if (f.layer === 2) {
          // Soft bokeh halo for foreground ambient flakes
          const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r * 2.2);
          g.addColorStop(0, `rgba(${rgb}, ${alpha.toFixed(3)})`);
          g.addColorStop(1, `rgba(${rgb}, 0)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(f.x, f.y, r * 2.2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(f.x, f.y, r, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
          ctx.fill();
        }
      }

      window.requestAnimationFrame(drawSnow);
    }

    window.requestAnimationFrame(drawSnow);
  }

  initSnowfall();
})();
