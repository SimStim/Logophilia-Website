/*
 * Matrix-style character rain — intro overlay for /idoru.toei/.
 *
 * Vanilla JS + one <canvas>. No frameworks, no WebAssembly, no 3D transforms.
 *
 * Usage (in content/idoru.toei/index.html, as the first line after the front matter):
 *   <script src="rain.js" data-base-color="#9063cd"></script>
 *
 * For thicker remaining bands (ZX Spectrum boot look), add:
 *   data-reveal-band-columns="4"
 * For deliberate thin ZX-style stripes instead of clean removal, add:
 *   data-reveal-seam-px="3"  (0 = no stripes; colour defaults to baseColor)
 *
 * Configuration: change the defaults in CONFIG below, or override per page
 * with data-* attributes on the script tag, e.g.
 *   data-base-color="#9063cd" data-fill-ms="880" data-glyph-px="20"
 *
 * Step 1 (<1s): a black canvas fills with falling glyph columns.
 * Step 2 (<1s): falling transparent glyphs overwrite each column from the top
 * down. Every column (or band of columns) erases at its own random pace, so
 * the not-yet-erased columns briefly show as vertical black lines. They are
 * not artefacts: they vanish when the overlay is removed. Grouping columns
 * into bands makes those lines thicker without changing the erase motion.
 *
 * Glyphs keep falling in both steps: during the reveal, each column is only
 * repainted below its erase boundary, so cleared areas stay transparent.
 */
(() => {
  'use strict';

  // Skip the intro entirely for people who asked for less motion.
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }

  const pageRoot = document.documentElement;
  const script = document.currentScript;
  const attr = (key, fallback) =>
    script && script.dataset[key] !== undefined ? script.dataset[key] : fallback;
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const num = (key, fallback, min, max) => {
    const value = Number(attr(key, fallback));
    return Number.isFinite(value) ? clamp(value, min, max) : fallback;
  };

  const CONFIG = {
    baseColor: attr('baseColor', '#9063cd'),
    // Each glyph is chosen once and stays that glyph — no per-character animation.
    glyphs: attr(
      'glyphs',
      'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜｦﾝ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    ),
    glyphPx: num('glyphPx', 20, 8, 72),
    lineGap: num('lineGap', 24, 10, 120),
    columnGap: num('columnGap', 26, 12, 160),
    fillMs: num('fillMs', 880, 100, 950), // step 1 — keep below 1000ms
    minCoverMs: num('minCoverMs', 420, 100, 900),
    revealMs: num('revealMs', 880, 100, 950), // step 2 — keep below 1000ms
    minRevealMs: num('minRevealMs', 420, 100, 900),
    revealDelayMs: num('revealDelayMs', 80, 0, 200),
    // Adjacent columns erased as one unit. 1 keeps the original thin lines;
    // 4-8 makes them thick, ZX Spectrum style, without changing the motion.
    revealBandColumns: num('revealBandColumns', 1, 1, 40),
    // 0 removes the subpixel seams entirely. >0 draws deliberate thin stripes
    // of this many CSS pixels, colour and opacity configurable below.
    revealSeamPx: num('revealSeamPx', 0, 0, 8),
    revealSeamColor: attr('revealSeamColor', ''),
    revealSeamAlpha: num('revealSeamAlpha', 0.28, 0.05, 1),
  };

  const style = document.createElement('style');
  style.textContent = `
    #rain-intro {
      position: fixed;
      inset: 0;
      z-index: 2147483000;
      pointer-events: none;
      overflow: hidden;
    }
    #rain-canvas {
      position: absolute;
      inset: 0;
      display: block;
    }
  `;

  const root = document.createElement('div');
  root.id = 'rain-intro';
  root.setAttribute('aria-hidden', 'true');
  const canvas = document.createElement('canvas');
  canvas.id = 'rain-canvas';
  root.appendChild(canvas);

  // Inject synchronously while the page is still parsing. The head hook has
  // already hidden the body; the failsafe is no longer needed from here on.
  document.head.appendChild(style);
  (document.body || document.documentElement).appendChild(root);
  clearTimeout(window.__rainPendingTimer);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    pageRoot.classList.remove('rain-pending');
    root.remove();
    style.remove();
    return;
  }

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  // Erase edges must land on whole *device* pixels. Snapping to CSS pixels
  // leaves half-covered pixel seams on fractional-DPR displays (e.g. 125%).
  const deviceFloor = (v) => Math.floor(v * dpr) / dpr;
  const deviceCeil = (v) => Math.ceil(v * dpr) / dpr;
  let width = window.innerWidth;
  let height = window.innerHeight;

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.ceil(width * dpr);
    canvas.height = Math.ceil(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textAlign = 'center'; // centre each glyph inside its column
    ctx.textBaseline = 'top';
    ctx.font = `${CONFIG.glyphPx}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
  }
  resize();

  // A small palette of fixed shades derived from the configurable base colour.
  function rgb(hex) {
    let value = String(hex).replace('#', '');
    if (value.length === 3) value = value.split('').map((c) => c + c).join('');
    const parsed = parseInt(value, 16);
    if (!Number.isFinite(parsed)) return [144, 99, 205];
    return [(parsed >> 16) & 255, (parsed >> 8) & 255, parsed & 255];
  }
  const base = rgb(CONFIG.baseColor);
  const shades = [-0.25, 0, 0.15, 0.3, 0.5, 0.7].map((amount) => {
    const target = amount < 0 ? 0 : 255;
    const weight = Math.abs(amount);
    const mix = (channel) => Math.round(channel + (target - channel) * weight);
    return `rgb(${mix(base[0])}, ${mix(base[1])}, ${mix(base[2])})`;
  });

  const pick = (list) => list[(Math.random() * list.length) | 0];

  function makeColumns() {
    const count = Math.ceil(width / CONFIG.columnGap);
    const glyphCount = Math.ceil(height / CONFIG.lineGap) + 2;
    const trail = glyphCount * CONFIG.lineGap;
    const columns = [];

    for (let i = 0; i < count; i++) {
      // Cover time includes the off-screen trail above the viewport. The
      // slowest column still finishes inside CONFIG.fillMs, so step 1 stays <1s.
      const coverMs = CONFIG.minCoverMs + Math.random() * (CONFIG.fillMs - CONFIG.minCoverMs);
      columns.push({
        index: i,
        x: i * CONFIG.columnGap + CONFIG.columnGap / 2,
        speed: (height + trail) / coverMs, // px per millisecond
        coverMs,
        glyphCount,
        head: -trail, // first glyph starts just above the viewport
        wrapped: false,
        chars: Array.from({ length: glyphCount }, () => pick(CONFIG.glyphs)),
        shade: pick(shades),
        alpha: 0.55 + Math.random() * 0.45,
        seed: (Math.random() * 5) | 0,
        eraseStart: 0,
        eraseSpeed: 0,
        drawnTo: 0,
      });
    }
    return columns;
  }

  const columns = makeColumns();
  const fillDuration = Math.max(...columns.map((column) => column.coverMs));
  const seamWidth =
    CONFIG.revealSeamPx > 0
      ? Math.max(1 / dpr, Math.round(CONFIG.revealSeamPx * dpr) / dpr)
      : 0;
  const seamColor = CONFIG.revealSeamColor || CONFIG.baseColor;

  const startedAt = performance.now();
  let lastFrame = startedAt;
  let phase = 'fill'; // fill -> reveal
  let phaseStart = startedAt;
  let revealDuration = 0;
  let raf = 0;
  let safetyTimer = 0;
  let released = false;

  function cleanup() {
    cancelAnimationFrame(raf);
    clearTimeout(safetyTimer);
    root.remove();
    style.remove();
  }

  function startReveal(now) {
    phase = 'reveal';
    phaseStart = now;

    const bandColumns = Math.round(CONFIG.revealBandColumns);
    const bandCount = Math.ceil(columns.length / bandColumns);
    let longest = 0;

    for (let band = 0; band < bandCount; band++) {
      const delay = Math.random() * CONFIG.revealDelayMs;
      const duration =
        CONFIG.minRevealMs +
        Math.random() * (CONFIG.revealMs - CONFIG.minRevealMs - delay);
      const first = band * bandColumns;
      const last = Math.min(columns.length, first + bandColumns);

      for (let i = first; i < last; i++) {
        const column = columns[i];
        column.eraseStart = now + delay;
        column.eraseSpeed = (height + CONFIG.lineGap) / duration;
        column.drawnTo = 0;
      }
      longest = Math.max(longest, delay + duration);
    }
    revealDuration = longest;

    // Guarantee teardown even if requestAnimationFrame is throttled or stops.
    safetyTimer = setTimeout(cleanup, revealDuration + 200);
  }

  function frame(now) {
    const dt = Math.min(now - lastFrame, 50);
    lastFrame = now;
    const revealing = phase === 'reveal';
    const canvasHeight = canvas.height / dpr;

    // Repaint every frame: glyphs keep falling in both steps. During the reveal
    // each column is only painted below its erase boundary, so already-erased
    // area stays transparent and the transition timing is unchanged.
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, canvas.width / dpr, canvasHeight);

    let columnsLeft = 0;

    for (const column of columns) {
      let boundary = 0;
      if (revealing) {
        if (now < column.eraseStart) {
          columnsLeft++;
        } else {
          const nextY = -CONFIG.lineGap + column.eraseSpeed * (now - column.eraseStart);
          // Cell edges are shared between neighbours and snapped to the device
          // grid, so no half-covered pixel can survive between columns.
          const from = column.drawnTo;
          const to = Math.max(from, deviceCeil(Math.min(height, nextY)));
          column.drawnTo = to;
          boundary = to;
          if (nextY < height) columnsLeft++;
        }
      }

      const left = deviceFloor(column.index * CONFIG.columnGap);
      const right = deviceFloor((column.index + 1) * CONFIG.columnGap);
      const columnHeight = canvasHeight - boundary;

      if (columnHeight > 0) {
        ctx.fillStyle = '#000';
        ctx.fillRect(left, boundary, right - left, columnHeight);

        column.head += column.speed * dt;
        // A column that reaches the bottom keeps raining: wrap it with modulo.
        if (!column.wrapped && column.head >= height) column.wrapped = true;

        ctx.save();
        ctx.beginPath();
        ctx.rect(left, boundary, right - left, columnHeight);
        ctx.clip();
        ctx.fillStyle = column.shade;
        for (let i = 0; i < column.glyphCount; i++) {
          let y = column.head - i * CONFIG.lineGap;
          if (column.wrapped) y = ((y % height) + height) % height;
          if (y < 0 || y > height) continue;
          ctx.globalAlpha = column.alpha * (0.75 + 0.25 * ((i + column.seed) % 5) / 4);
          ctx.fillText(column.chars[i], column.x, y);
        }
        ctx.restore();
        ctx.globalAlpha = 1;
      }

      // Optional deliberate thin stripes: same erase motion, few-pixel lines.
      if (revealing && seamWidth > 0 && boundary > 0) {
        ctx.fillStyle = seamColor;
        ctx.globalAlpha = CONFIG.revealSeamAlpha;
        ctx.fillRect(right - seamWidth, 0, seamWidth, boundary);
        ctx.globalAlpha = 1;
      }
    }

    // The black canvas is painted now — safe to reveal the page behind it.
    if (!released) {
      pageRoot.classList.remove('rain-pending');
      released = true;
    }

    if (!revealing) {
      if (now - phaseStart >= fillDuration) startReveal(now);
    } else if (columnsLeft === 0 || now - phaseStart >= revealDuration) {
      // Background fully uncovered — stop the animation and drop the overlay.
      cleanup();
      return;
    }

    raf = requestAnimationFrame(frame);
  }

  raf = requestAnimationFrame(frame);
})();
