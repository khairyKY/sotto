function parseRgb(str) {
  if (!str) return null;
  const s = str.trim();
  if (s.startsWith('#')) {
    const h = s.slice(1);
    if (h.length === 3) {
      return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
    }
    if (h.length >= 6) {
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
  }
  const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  return m ? [+m[1], +m[2], +m[3]] : null;
}

function withAlpha(color, alpha) {
  const rgb = parseRgb(color);
  return rgb ? `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})` : color;
}

function mixWhite(color, ratio) {
  const rgb = parseRgb(color);
  if (!rgb) return color;
  const ch = (c) => Math.round(c + (255 - c) * ratio);
  return `rgb(${ch(rgb[0])},${ch(rgb[1])},${ch(rgb[2])})`;
}

function parseShadowColors(shadowVal) {
  const matches = shadowVal ? shadowVal.match(/rgba?\([^)]+\)/gi) : null;
  return [
    (matches && matches[0]) || 'rgba(0,0,0,0.4)',
    (matches && matches[1]) || 'rgba(255,255,255,0.05)',
  ];
}

function isDarkTheme() {
  const resolved = document.documentElement.getAttribute('data-theme');
  if (resolved) return window.sottoIsNightTheme ? window.sottoIsNightTheme(resolved) : resolved === 'dark';
  return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

const CL = {};
let clThemeKey = null;

function refreshColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name) => cs.getPropertyValue(name).trim();
  const dark = isDarkTheme();
  const [pillShadow, pillLight] = parseShadowColors(v('--mm-raised-sm'));
  const accent = v('--mm-accent');
  const accentInk = v('--mm-accent-ink');
  const warn = v('--mm-warn');
  const gold = v('--mm-gold');
  const ink = v('--mm-ink');
  const muted = v('--mm-muted-3');
  const muted2 = v('--mm-muted-2');
  const base = v('--mm-base');
  const tint = v('--mm-tint');
  Object.assign(CL, {
    dark,
    surface: v('--mm-surface'),
    base,
    tint,
    border: v('--mm-border'),
    pillShadow,
    pillLight,
    accent,
    accentInk,
    amber: warn,
    amberGlow: withAlpha(warn, 0.35),
    gold,
    glint: mixWhite(gold, dark ? 0.45 : 0.35),
    blush: v('--mm-blush'),
    blushTxt: v('--mm-coral'),
    rose: v('--mm-rose'),
    muted,
    countdownFill: dark ? muted : muted2,
    txt: v('--mm-row-text'),
    cancelBg: withAlpha(ink, dark ? 0.07 : 0.06),
    retryBg: withAlpha(accentInk, dark ? 0.12 : 0.10),
    discBg: dark ? tint : base,
    orb1: v('--mm-orb-1'),
    orb2: v('--mm-orb-2'),
    orb3: v('--mm-orb-3'),
    thumb: v('--mm-thumb'),
  });
  clThemeKey = `${document.documentElement.getAttribute('data-theme') || ''}|${dark}`;
}

if (window.__SOTTO_OPENED) {
  sottoApplyTheme(window.__SOTTO_OPENED.theme, window.__SOTTO_OPENED.family);
} else {
  sottoApplyTheme('system', 'marshmallow');
}
window.addEventListener('sotto-theme-applied', refreshColors);
refreshColors();

const PW = 148, PH = 40, CR = PH / 2;

// ── Tucked pill (per "Sotto Pill Tucked" design doc) ────────────────────
// The always-visible pill rests small and translucent, grows on hover, dips
// on press, and morphs to the full 148x40 while a dictation runs. The doc
// expresses this as CSS transitions on a DOM node; this overlay is a canvas,
// so each animated property becomes an explicit tween below.
const GEO = {
  tucked: { w: 46, h: 16, r: 8, op: 0.62, shadow: 0.4 },
  hover: { w: 62, h: 20, r: 10, op: 1, shadow: 1 },
};
const MORPH_MS = 300; // width/height/radius
const OPACITY_MS = 200;
const PRESS_MS = 110; // scale(.95) dip before the dictation actually starts
const DOT_MS = 220;

// cubic-bezier(.32,.72,0,1) — the doc's morph curve. Newton-Raphson to invert
// x(t), then read y(t); 5 iterations is well past visual convergence.
function cubicBezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const xAt = (t) => ((ax * t + bx) * t + cx) * t;
  const yAt = (t) => ((ay * t + by) * t + cy) * t;
  const dxAt = (t) => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    let t = x;
    for (let i = 0; i < 5; i++) {
      const d = dxAt(t);
      if (Math.abs(d) < 1e-6) break;
      t -= (xAt(t) - x) / d;
    }
    return yAt(Math.max(0, Math.min(1, t)));
  };
}
const EASE_MORPH = cubicBezier(0.32, 0.72, 0, 1);
const EASE_LINEAR = (t) => t;

// A CSS-transition-shaped tween: retargeting mid-flight restarts from wherever
// the value currently is, so interrupting a morph never snaps.
const mkTween = (v) => ({ from: v, to: v, t0: 0, dur: 0, ease: EASE_MORPH });
function tweenValue(tw, now) {
  if (tw.dur <= 0) return tw.to;
  const p = Math.min(1, (now - tw.t0) / tw.dur);
  return tw.from + (tw.to - tw.from) * tw.ease(p);
}
function tweenTo(tw, to, now, dur, ease) {
  if (tw.to === to) return;
  tw.from = tweenValue(tw, now);
  tw.to = to;
  tw.t0 = now;
  tw.dur = dur;
  tw.ease = ease || EASE_MORPH;
}

const tw = {
  w: mkTween(GEO.tucked.w), h: mkTween(GEO.tucked.h), r: mkTween(GEO.tucked.r),
  op: mkTween(GEO.tucked.op), shadow: mkTween(GEO.tucked.shadow),
  dot: mkTween(12), dotOp: mkTween(1), press: mkTween(1),
};
let pillHover = false;
let pressUntil = 0;
// Which screen edge the window is anchored to. The canvas (280x180) is sized
// for the widest toast, so centring the much smaller pill inside it left the
// tucked pill floating ~60px off the edge it's meant to hug — and 125px in on
// left/right anchors. Anchoring the pill within the canvas, to the same edge
// as the window, is what makes "tucked" actually tucked.
let overlayPosition = 'bottom-center';
const EDGE_INSET = 8; // room for the pill's own drop shadow

/// Top-left of the pill inside the canvas, anchored to the configured edge.
/// Expanded states therefore grow *inward*, away from the screen edge, which
/// is the natural direction.
function pillOrigin(cw, ch, w, h) {
  const [v, hz] = overlayPosition.split('-'); // e.g. "bottom-center"
  const x = hz === 'left' ? EDGE_INSET
    : hz === 'right' ? cw - w - EDGE_INSET
    : (cw - w) / 2;
  const y = v === 'top' ? EDGE_INSET
    : v === 'bottom' ? ch - h - EDGE_INSET
    : (ch - h) / 2;
  return [Math.round(x), Math.round(y)];
}

const isExpandedState = (n) => n !== 'idle';

// The pill's shape follows where it sits (mirrored by overlay_pill_size in
// main.rs). On the side anchors it stands vertical: the canvas rotates the
// horizontal drawing a quarter turn, so every animation is unchanged. In the
// corners the live states shrink to a bubble with no ✕ (a click on it stops
// or cancels). Text toasts stay horizontal everywhere: sideways text is
// unreadable.
const LIVE = ['listening', 'transcribing', 'polishing'];
const BUBBLE = 48;
const GEO_CORNER = {
  tucked: { w: 20, h: 20, r: 10, op: 0.62, shadow: 0.4 },
  hover: { w: 26, h: 26, r: 13, op: 1, shadow: 1 },
};
function layout() {
  const [v, hz] = overlayPosition.split('-');
  if (v === 'middle') return hz === 'center' ? 'flat' : 'side';
  return hz === 'center' ? 'flat' : 'corner';
}
/// Drawn rotated: the side layout's idle, live and done (a tick, drawn upright).
const isRotated = (name) => layout() === 'side' && (name === 'idle' || name === 'done' || LIVE.includes(name));
const isBubble = (name) => layout() === 'corner' && (LIVE.includes(name) || name === 'done');

/// Target geometry for the current phase, in the drawing's own (horizontal)
/// frame: a rotated pill is still 148x40 here. Expanded states keep their
/// per-state widths (error/cancelled toasts are wider).
function targetGeo(name) {
  if (isBubble(name)) return { w: BUBBLE, h: BUBBLE, r: 18, op: 1, shadow: 1 };
  if (isExpandedState(name)) {
    return { w: pillWidthFor(name), h: PH, r: CR, op: 1, shadow: 1 };
  }
  const g = layout() === 'corner' ? GEO_CORNER : GEO;
  return pillHover ? g.hover : g.tucked;
}

const canvas = document.getElementById('pill');
const ctx = canvas.getContext('2d');

const state = {
  name: 'idle',
  level: 0.0,
  since: performance.now(),
};
const inst = { env: 0, dots: [] };
// Hit-region for whatever button the current state draws (✕ cancel or ↻
// retry) — recomputed every frame in drawState, read by the click handler.
// null when the current state has no button (idle / done).
let activeBtn = null;

// Payload of the last "overlay-flyout" event ({heard, corrected, more}),
// rendered by the 'smart' state. See main.rs's FlyoutDto.
let flyout = null;
// The word a voice correction (#20) looked for and didn't find, from the
// "overlay-note" event that precedes the 'notfound' state.
let note = '';

// Opt-in "keep the idle pill on screen, click it to start a dictation" mode
// (N1). Off by default — matches config.rs's OverlayConfig default, so a
// window that never hears otherwise keeps today's hide-when-idle behavior.
let alwaysVisible = false;

const tauriWin = window.__TAURI__?.window ? window.__TAURI__.window.getCurrentWindow() : null;
const invoke = (cmd) => { if (window.__TAURI__) window.__TAURI__.core.invoke(cmd); else console.log('[mock invoke]', cmd); };

if (window.__TAURI__) {
  window.__TAURI__.core.invoke('get_overlay_settings').then((s) => {
    if (!s) return;
    alwaysVisible = !!s.alwaysVisible;
    if (s.position) overlayPosition = s.position;
    if (s.theme || s.themeFamily) sottoApplyTheme(s.theme, s.themeFamily);
  });
}

function setState(name) {
  if (name === state.name) return;
  state.name = name;
  state.since = performance.now();
  inst.dots = [];
  inst.env = 0;
  if (name === "idle") {
    // Rust's overlay_state only tracks DictationEvent-driven transitions;
    // this one is timed entirely in here (see the "done"/"error"/"cancelled"/
    // "nomodel" auto-dismiss branches in drawState), so tell it explicitly —
    // the hit-test poll needs to know idle just started so it can start
    // treating the pill as clickable.
    if (alwaysVisible) invoke('mark_overlay_idle');
    else if (tauriWin) tauriWin.hide();
  }
}

function rr(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
// The design's CSS @keyframes, sampled analytically. `cycle` is how far
// through its `per`-second loop an animation is at `ms`, with the doc's
// (negative) animation-delay; `seg` eases one keyframe segment, a cosine
// standing in for CSS ease-in-out.
const cycle = (ms, per, delay) => (((ms / 1000 - delay) / per) % 1 + 1) % 1;
const seg = (a, b, u) => a + (b - a) * (0.5 - 0.5 * Math.cos(Math.PI * u));
/// mm-blob: [dx, dy, scale] of one blob on a `per`-second loop.
function mmBlob(ms, per, delay) {
  const p = cycle(ms, per, delay);
  if (p < 1 / 3) { const u = p * 3; return [seg(0, 3, u), seg(0, -2, u), seg(1, 1.16, u)]; }
  if (p < 2 / 3) { const u = (p - 1 / 3) * 3; return [seg(3, -3, u), seg(-2, 1, u), seg(1.16, 0.88, u)]; }
  const u = (p - 2 / 3) * 3; return [seg(-3, 0, u), seg(1, 0, u), seg(0.88, 1, u)];
}
// The design's 4-point twinkle star (12x12 viewBox).
const STAR = new Path2D('M6 0 l1 4 4 1 -4 1 -1 4 -1 -4 -4 -1 4 -1z');

/// `r` is the corner radius and `sc` scales the neumorphic shadow — both
/// animate during the tucked↔expanded morph, so neither can stay the constant
/// it used to be (the doc shrinks the shadow along with the pill).
function pillBase(x, y, w, h, alpha, r, sc) {
  const bg = CL.surface;
  const sh = CL.pillShadow;
  const lt = CL.pillLight;
  const blur = 10 * sc, off = 4 * sc;
  ctx.save();
  rr(x, y, w, h, r);
  ctx.shadowColor = sh;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetX = off;
  ctx.shadowOffsetY = off;
  ctx.fillStyle = 'rgba(0,0,0,0)';
  ctx.fill();
  ctx.shadowColor = lt;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetX = -off;
  ctx.shadowOffsetY = -off;
  ctx.fillStyle = 'rgba(0,0,0,0)';
  ctx.fill();
  ctx.restore();
  rr(x, y, w, h, r);
  ctx.fillStyle = bg;
  ctx.globalAlpha = alpha;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.save();
  rr(x, y, w, h, r);
  ctx.clip();
  const hg = ctx.createLinearGradient(0, y, 0, y + h * 0.5);
  hg.addColorStop(0, `rgba(255,255,255,${0.10 * alpha})`);
  hg.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = hg;
  ctx.fillRect(x, y, w, h * 0.5);
  ctx.restore();
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 1;
  ctx.strokeStyle = CL.border;
  rr(x + 0.5, y + 0.5, w - 1, h - 1, Math.max(0, r - 0.5));
  ctx.stroke();
  ctx.restore();
}

function cancelBtn(xr, yc, r, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = CL.cancelBg;
  ctx.beginPath();
  ctx.arc(xr, yc, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = CL.muted;
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';
  const s = r * 0.45;
  ctx.beginPath();
  ctx.moveTo(xr - s, yc - s); ctx.lineTo(xr + s, yc + s);
  ctx.moveTo(xr + s, yc - s); ctx.lineTo(xr - s, yc + s);
  ctx.stroke();
  ctx.restore();
}

function retryBtn(xr, yc, r, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = CL.retryBg;
  ctx.beginPath();
  ctx.arc(xr, yc, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = CL.accentInk;
  ctx.font = `600 ${r}px "Hanken Grotesk", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('\u21BB', xr, yc + 0.5);
  ctx.restore();
}

// Auto-dismiss countdown, hugging the pill's bottom edge. Takes the PILL's
// rect (not the bar's) and clips to it: the pill is a CR-radius round-rect, so
// at the bottom 3px its body is ~25px narrower than its bounding box on each
// side. Drawing the bar to the bounding box left it hanging outside the pill.
function countdownBar(x, y, w, h, pct, fill = CL.countdownFill) {
  const bh = 3, by = y + h - bh;
  ctx.save();
  rr(x, y, w, h, CR);
  ctx.clip();
  ctx.fillStyle = CL.base;
  ctx.fillRect(x, by, w, bh);
  ctx.fillStyle = fill;
  ctx.fillRect(x, by, w * pct, bh);
  ctx.restore();
}

/// The resting indicator: a theme-tinted orb with three slow clouds drifting
/// inside it, clipped to the orb so they read as depth rather than as separate
/// dots. `d` is the diameter, tweened 12→14 on hover (and scaled up as it
/// dissolves into the expanded pill), so every offset below is expressed
/// relative to the doc's 12px baseline.
function drawTuckedDot(cx, cy, d, alpha, now) {
  if (d <= 0.5 || alpha <= 0.01) return;
  const rad = d / 2, k = d / 12;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.clip();

  // Base orb: radial-gradient(circle at 38% 32%, orb1, orb2 40%, orb3 80%)
  const gx = cx - rad + d * 0.38, gy = cy - rad + d * 0.32;
  const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, d * 0.9);
  g.addColorStop(0, CL.orb1);
  g.addColorStop(0.4, CL.orb2);
  g.addColorStop(0.8, CL.orb3);
  ctx.fillStyle = g;
  ctx.fillRect(cx - rad, cy - rad, d, d);

  // mm-blob / mm-bounce, sampled analytically. Each cloud is a soft radial
  // fading to transparent, so they blend instead of stacking as hard circles.
  const bounce = (per, delay) => 4 * Math.cos(2 * Math.PI * cycle(now, per, delay));
  const cloud = (ox, oy, size, color, a) => {
    const cg = ctx.createRadialGradient(ox, oy, 0, ox, oy, size);
    cg.addColorStop(0, withAlpha(color, a));
    cg.addColorStop(0.7, withAlpha(color, 0));
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(ox, oy, size, 0, Math.PI * 2);
    ctx.fill();
  };
  const left = cx - rad, top = cy - rad;
  let [bx, by, bs] = mmBlob(now, 3.8, -1.2);
  cloud(left + (-2 + 4 + bx) * k, top + (-1 + 4 + by) * k, 4 * k * bs, CL.orb1, 0.90);
  [bx, by, bs] = mmBlob(now, 4.6, -2.8);
  cloud(left + (d / k - 1 - 3 + bx) * k, top + (1 + 3 + by) * k, 3 * k * bs, CL.thumb, 0.85);
  const yb = bounce(3.2, -0.8);
  cloud(left + (2 + 3.5) * k, top + (d / k + 1 - 3.5 + yb) * k, 3.5 * k, CL.orb2, 0.80);

  ctx.restore();
  ctx.globalAlpha = 1;
}

function drawState(x, y, w, h, now, radius, shadowScale, baseAlpha) {
  const name = state.name;
  const sincePhase = now - state.since;
  const themeKey = `${document.documentElement.getAttribute('data-theme') || ''}|${isDarkTheme()}`;
  if (themeKey !== clThemeKey) refreshColors();

  // baseAlpha carries the tucked pill's resting translucency (0.62 per the
  // doc); the per-state fades below multiply into it rather than replace it.
  let alpha = baseAlpha === undefined ? 1 : baseAlpha, dy = 0;
  if (sincePhase < 180) { const e = easeOut(sincePhase / 180); alpha *= e; dy = (1 - e) * 4; }
  if (name === 'done') {
    if (sincePhase > 600) { const f = Math.min(1, (sincePhase - 600) / 400); alpha *= 1 - f; dy += f * 4; }
    if (sincePhase >= 1000) { setState('idle'); return; }
  }
  if (name === 'error') {
    if (sincePhase > 5400) { const f = Math.min(1, (sincePhase - 5400) / 300); alpha *= 1 - f; dy += f * 4; }
    if (sincePhase >= 5700) { setState('idle'); return; }
  }
  if (name === 'cancelled' || name === 'nomodel') {
    if (sincePhase > 5400) { const f = Math.min(1, (sincePhase - 5400) / 300); alpha *= 1 - f; dy += f * 4; }
    if (sincePhase >= 5700) { setState('idle'); return; }
  }
  if (name === 'smart' || isNote(name)) {
    // A beat longer than 'done' (1s) so the correction is readable, but still
    // a glance, not a nag. The Transform notes (#18) share it: no button.
    if (sincePhase > 2600) { const f = Math.min(1, (sincePhase - 2600) / 400); alpha *= 1 - f; dy += f * 4; }
    if (sincePhase >= 3000) { setState('idle'); return; }
  }
  y += dy;

  const yc = y + h / 2;
  const bubble = isBubble(name);
  const padL = 14, padR = 8, btnR = 11;
  const xr = x + w - padR - btnR;
  const contentL = x + padL;
  // Every toast shares the design's layout: a 20px icon disc 12px in from the
  // pill's edge, then its label 8px after the disc.
  const iconX = x + 22, labelX = x + 40;
  // Live states centre their animation in the design's flex area: from the
  // left padding to the 4px gap before the ✕ disc.
  const liveX = bubble ? x + w / 2 : (contentL + xr - btnR - 4) / 2;
  // The ✕ disc, or in a corner bubble (no room for one) the bubble itself:
  // a click stops a take while listening, and cancels after.
  const liveButton = () => {
    if (bubble) { activeBtn = { x: liveX, y: yc, r: w / 2, action: name === 'listening' ? 'stop' : 'cancel' }; return; }
    cancelBtn(xr, yc, btnR, alpha);
    activeBtn = { x: xr, y: yc, r: btnR, action: 'cancel' };
  };

  const accent = CL.accent;
  const amber = CL.amber;
  const gold = CL.gold;
  const blush = CL.blush;
  const blushTxt = CL.blushTxt;
  const muted = CL.muted;
  const txt = CL.txt;

  pillBase(x, y, w, h, alpha, radius, shadowScale);
  ctx.globalAlpha = alpha;
  // Recomputed below for whichever branch runs; 'done' has no button.
  activeBtn = null;
  const shrink = bubble && LIVE.includes(name);
  if (shrink) { ctx.save(); ctx.translate(liveX, yc); ctx.scale(0.7, 0.7); ctx.translate(-liveX, -yc); }

  if (name === 'idle') {
    // The tucked dot. No button: the only interaction here is a body click
    // (see the canvas click handler) that starts a dictation — nothing to
    // cancel yet — so it sits centred rather than offset for a button that
    // isn't drawn.
    drawTuckedDot(x + w / 2, yc, tweenValue(tw.dot, now), alpha * tweenValue(tw.dotOp, now), now);
  } else if (name === 'listening') {
    const cx = liveX;
    const nBars = 5;
    const barW = 3.5;
    const gap = 4;
    const totalW = nBars * barW + (nBars - 1) * gap;
    const startX = cx - totalW / 2;
    // Silence is still: the bars rest as dots and only breathe (opacity, one
    // slow 3.2s cycle), so an open mic in a quiet room isn't a busy pill.
    // Room noise sits under NOISE_FLOOR; the gate eases in above it, and the
    // envelope rises fast and falls slow, so speech reads at once and the
    // bars settle rather than drop.
    const NOISE_FLOOR = 0.012, SPEECH_SPAN = 0.08; // RMS; tune if a quiet mic never lifts the bars
    const g = Math.min(1, Math.max(0, ((state.level || 0) - NOISE_FLOOR) / SPEECH_SPAN));
    const voice = g * g * (3 - 2 * g);
    inst.env += (voice - inst.env) * (voice > inst.env ? 0.35 : 0.06);
    const amplitude = inst.env;
    const breathe = 0.5 + 0.5 * Math.cos(2 * Math.PI * cycle(sincePhase, 3.2, 0));
    for (let i = 0; i < nBars; i++) {
      const delay = i * 0.18;
      // The wave only moves the bars as far as the voice lets it: none in silence.
      const wave = 0.5 + 0.5 * Math.sin((now * 0.0022 + delay) * Math.PI * 2);
      const val = amplitude * (0.55 + 0.45 * wave);
      const bh = Math.max(3.5, 3.5 + val * 14.5);
      const bx = startX + i * (barW + gap);
      const by = yc - bh / 2;
      ctx.fillStyle = accent;
      ctx.globalAlpha = alpha * (0.45 + 0.1 * breathe * (1 - amplitude) + 0.45 * val);
      rr(bx, by, barW, bh, barW / 2);
      ctx.fill();
    }
    ctx.globalAlpha = alpha;
    liveButton();
  } else if (name === 'transcribing') {
    // mm-rise: four bubbles at fixed x in the design's 66x26 box, each rising
    // from the box floor (translateY 9 → -15, scale .4 → 1.05) while it fades
    // in to .95, down to .55 and out.
    const cx = liveX, floor = yc + 12;
    const sizes = [9, 7, 11, 8], xs = [-20.5, -5.5, 10.5, 23];
    for (let i = 0; i < 4; i++) {
      const p = cycle(sincePhase, 2.3, -0.5 * i);
      const opacity = p < 0.25 ? seg(0, 0.95, p / 0.25)
        : p < 0.72 ? seg(0.95, 0.55, (p - 0.25) / 0.47)
        : seg(0.55, 0, (p - 0.72) / 0.28);
      ctx.fillStyle = amber;
      ctx.globalAlpha = alpha * opacity;
      ctx.shadowColor = CL.amberGlow;
      ctx.shadowBlur = 6;
      ctx.beginPath();
      ctx.arc(cx + xs[i], floor - sizes[i] / 2 + seg(9, -15, p), sizes[i] / 2 * seg(0.4, 1.05, p), 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    ctx.globalAlpha = alpha;
    liveButton();
  } else if (name === 'polishing') {
    // The design's 62x26 box: three gold blobs at .85 drifting as one cloud
    // (mm-blob), a shimmer bar sweeping across it (mm-shimmer) and a 4-point
    // twinkle at its top right (mm-twinkle).
    const cx = liveX;
    const glint = CL.glint;
    ctx.fillStyle = gold;
    ctx.globalAlpha = alpha * 0.85;
    for (const [ox, oy, r, delay] of [[-14, 1, 8, 0], [1, 0, 10, -0.5], [13.5, 1.5, 7.5, -1]]) {
      const [bx, by, bs] = mmBlob(sincePhase, 2.6, delay);
      ctx.beginPath();
      ctx.arc(cx + ox + bx, yc + oy + by, r * bs, 0, Math.PI * 2);
      ctx.fill();
    }
    // In the design the keyframe's translateX replaces the bar's centring
    // translate, so the bar's left edge (not its middle) sweeps -28 → 28 px
    // from the box centre, fading in and out.
    const sp = cycle(sincePhase, 2, 0);
    const sx = cx + seg(-28, 28, sp);
    const shimmer = ctx.createLinearGradient(sx, 0, sx + 22, 0);
    shimmer.addColorStop(0, withAlpha(glint, 0));
    shimmer.addColorStop(0.5, glint);
    shimmer.addColorStop(1, withAlpha(glint, 0));
    ctx.fillStyle = shimmer;
    ctx.globalAlpha = alpha * (sp < 0.5 ? seg(0, 1, sp * 2) : seg(1, 0, sp * 2 - 1));
    rr(sx, yc, 22, 3, 1.5);
    ctx.fill();
    const tp = cycle(sincePhase, 1.8, 0);
    const k = tp < 0.5 ? seg(0, 1, tp * 2) : seg(1, 0, tp * 2 - 1);
    if (k > 0.01) {
      ctx.save();
      ctx.globalAlpha = alpha * k;
      ctx.translate(cx + 24.5, yc - 9.5); // 9px star, top -1 / right 2 in the box
      ctx.scale(0.75 * k, 0.75 * k);
      ctx.translate(-6, -6);
      ctx.fillStyle = glint;
      ctx.fill(STAR);
      ctx.restore();
    }
    ctx.globalAlpha = alpha;
    liveButton();
  } else if (name === 'done') {
    const prog = easeOut(Math.min(sincePhase, 260) / 260);
    const cx = bubble || isRotated(name) ? x + w / 2 : (contentL + xr) / 2;
    if (isRotated(name)) { ctx.save(); ctx.translate(cx, yc); ctx.rotate(-Math.PI / 2); ctx.translate(-cx, -yc); }
    const p1 = [cx - 9, yc + 1], p2 = [cx - 3, yc + 7], p3 = [cx + 11, yc - 8];
    const L1 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), L2 = Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
    const d = prog * (L1 + L2);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(p1[0], p1[1]);
    if (d <= L1) {
      const t = d / L1;
      ctx.lineTo(p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t);
    } else {
      ctx.lineTo(p2[0], p2[1]);
      const t = (d - L1) / L2;
      ctx.lineTo(p2[0] + (p3[0] - p2[0]) * t, p2[1] + (p3[1] - p2[1]) * t);
    }
    ctx.stroke();
    if (isRotated(name)) ctx.restore();
  } else if (name === 'error') {
    // A solid Blush disc and a rose countdown, as designed.
    ctx.fillStyle = blush;
    ctx.beginPath();
    ctx.arc(iconX, yc, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = blushTxt;
    ctx.font = '700 11px "Hanken Grotesk", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('!', iconX, yc);
    ctx.font = '500 12px "Hanken Grotesk", system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = txt;
    ctx.fillText("Didn't catch that", labelX, yc);
    retryBtn(xr, yc, btnR, alpha);
    activeBtn = { x: xr, y: yc, r: btnR, action: 'retry' };
    countdownBar(x, y, w, h, Math.max(0, 1 - sincePhase / 6000), CL.rose);
  } else if (name === 'cancelled') {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = CL.discBg;
    ctx.beginPath();
    ctx.arc(iconX, yc, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = muted;
    ctx.lineWidth = 1.8;
    ctx.lineCap = 'round';
    const s = 4;
    ctx.beginPath();
    ctx.moveTo(iconX - s, yc - s); ctx.lineTo(iconX + s, yc + s);
    ctx.moveTo(iconX + s, yc - s); ctx.lineTo(iconX - s, yc + s);
    ctx.stroke();
    ctx.restore();
    ctx.font = '500 12px "Hanken Grotesk", system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = txt;
    ctx.fillText('Cancelled', labelX, yc);
    retryBtn(xr, yc, btnR, alpha);
    activeBtn = { x: xr, y: yc, r: btnR, action: 'retry' };
    countdownBar(x, y, w, h, Math.max(0, 1 - sincePhase / 6000));
  } else if (name === 'nomodel') {
    // First-run: the speech model is still downloading. Same neutral toast
    // shape as Cancelled — the take is stashed, so ↻ works once it lands.
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = CL.discBg;
    ctx.beginPath();
    ctx.arc(iconX, yc, 10, 0, Math.PI * 2);
    ctx.fill();
    // Down-arrow glyph: downloading.
    ctx.strokeStyle = muted;
    ctx.lineWidth = 1.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(iconX, yc - 5); ctx.lineTo(iconX, yc + 4);
    ctx.moveTo(iconX - 3.5, yc + 0.5); ctx.lineTo(iconX, yc + 4); ctx.lineTo(iconX + 3.5, yc + 0.5);
    ctx.stroke();
    ctx.restore();
    ctx.font = '500 12px "Hanken Grotesk", system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = txt;
    ctx.fillText('Model downloading…', labelX, yc);
    retryBtn(xr, yc, btnR, alpha);
    activeBtn = { x: xr, y: yc, r: btnR, action: 'retry' };
    countdownBar(x, y, w, h, Math.max(0, 1 - sincePhase / 6000));
  } else if (isNote(name)) {
    // Transforms (#18). 'kept': the rewrite was refused or failed and the
    // selection stays as it was (restrained blush, like 'error'). 'noselection':
    // the chord found nothing selected (neutral, like 'cancelled'). No button:
    // the chord itself is the retry. 'copied': History's "Use what I said"
    // (#25) put the raw transcript on the clipboard (neutral, accent tick).
    // Voice correction (#20): 'fixcopied', the fix couldn't be typed in place
    // and waits on the clipboard (accent tick); 'notfound', the last dictation
    // doesn't hold the word (neutral). Backtrack (#26): 'notundone', the
    // dictation wasn't there unchanged, so nothing was deleted (blush, like
    // 'kept'); 'nothingtoundo' and 'undoterminal' (neutral). Lecture mode
    // (#23): 'lectureon', a dictation refused while a lecture is captured
    // (neutral).
    const kept = name === 'kept' || name === 'notundone';
    const tick = name === 'copied' || name === 'fixcopied';
    ctx.fillStyle = kept ? blush : CL.discBg;
    ctx.beginPath();
    ctx.arc(iconX, yc, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = kept ? blushTxt : tick ? accent : muted;
    ctx.font = '700 11px "Hanken Grotesk", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(kept ? '!' : tick ? '✓' : 'i', iconX, yc);
    ctx.font = '500 12px "Hanken Grotesk", system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = txt;
    let text = {
      kept: 'Kept your text', copied: 'Copied original', noselection: 'Select text first',
      fixcopied: 'Corrected text copied',
      notundone: "Couldn't undo — text changed", nothingtoundo: 'Nothing to undo', undoterminal: "Can't undo in a terminal",
      lectureon: 'Lecture capture is on',
    }[name];
    if (name === 'notfound') {
      // A long word is cut to fit the pill, keeping its closing quote.
      const fits = (s) => ctx.measureText(`Didn't find “${s}”`).width <= x + w - 16 - labelX;
      let word = note;
      if (!fits(word)) {
        while (word.length > 1 && !fits(word + '…')) word = word.slice(0, -1);
        word += '…';
      }
      text = `Didn't find “${word}”`;
    }
    ctx.fillText(text, labelX, yc);
  } else if (name === 'smart') {
    // "Something smart just happened": a correction toward a trained word.
    // Sparkle + "heard -> corrected", no button — a glance, then it fades.
    const gx = contentL + 6, sx = gx + 8, sy = yc;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(sx, sy - 6); ctx.lineTo(sx, sy + 6);
    ctx.moveTo(sx - 6, sy); ctx.lineTo(sx + 6, sy);
    ctx.moveTo(sx - 3.5, sy - 3.5); ctx.lineTo(sx + 3.5, sy + 3.5);
    ctx.moveTo(sx + 3.5, sy - 3.5); ctx.lineTo(sx - 3.5, sy + 3.5);
    ctx.stroke();
    ctx.restore();

    const f = flyout || { heard: '', corrected: '', more: 0 };
    const maxX = x + w - padR;
    let tx = gx + 22;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = alpha;
    const seg = (s, color, weight) => {
      ctx.font = `${weight} 12px "Hanken Grotesk", system-ui, sans-serif`;
      ctx.fillStyle = color;
      let str = s;
      while (str.length > 1 && tx + ctx.measureText(str).width > maxX) str = str.slice(0, -1);
      if (str !== s) str = str.replace(/.$/, '…');
      // Each segment is its own bidi paragraph: an Arabic-first phrase
      // ("الـ build") needs an RTL base or its words draw out of order.
      // textAlign stays 'left', so the pill still lays out left to right.
      ctx.direction = /^[^\p{L}]*\p{Script=Arabic}/u.test(str) ? 'rtl' : 'ltr';
      ctx.fillText(str, tx, yc);
      ctx.direction = 'inherit';
      tx += ctx.measureText(str).width;
    };
    seg(f.heard, muted, '500');
    seg('  →  ', muted, '500');
    seg(f.corrected, txt, '700');
    if (f.more > 0) seg('  +' + f.more, muted, '500');
  }
  if (shrink) ctx.restore();
  ctx.globalAlpha = 1;
}

// Toasts widen to fit their label + retry button (design spec: cancelled
// 220px, error 236px); live states keep the compact 148px pill.
function pillWidthFor(name) {
  if (name === 'error') return 236;
  if (name === 'cancelled') return 220;
  if (name === 'nomodel') return 248;
  if (name === 'smart') return 264; // "heard -> corrected" flyout
  if (name === 'fixcopied' || name === 'notfound') return 200; // #20's notes, a longer label
  if (name === 'notundone') return 232; // #26's notes
  if (name === 'undoterminal' || name === 'lectureon') return 200;
  if (isNote(name)) return 164; // notes, no button
  return PW;
}

function isNote(name) {
  return ['kept', 'noselection', 'copied', 'fixcopied', 'notfound', 'notundone', 'nothingtoundo', 'undoterminal', 'lectureon'].includes(name);
}

// The last frame's rotation, so a click can be mapped into the drawing's frame.
const view = { rot: false, cx: 0, cy: 0 };
/// A pointer position in the drawing's own (unrotated) frame: undoes the
/// quarter turn frame() applies to a side pill.
function toLocal(e) {
  if (!view.rot) return [e.offsetX, e.offsetY];
  return [view.cx + (e.offsetY - view.cy), view.cy - (e.offsetX - view.cx)];
}

function frame(now) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = window.innerWidth, ch = window.innerHeight;
  if (canvas.width !== Math.round(cw * dpr)) canvas.width = Math.round(cw * dpr);
  if (canvas.height !== Math.round(ch * dpr)) canvas.height = Math.round(ch * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  if (state.name !== 'idle' || alwaysVisible) {
    // Retarget every frame: cheap (tweenTo early-outs when the target is
    // unchanged) and it means a state change mid-morph is picked up
    // immediately rather than waiting for the current tween to land.
    const g = targetGeo(state.name);
    tweenTo(tw.w, g.w, now, MORPH_MS);
    tweenTo(tw.h, g.h, now, MORPH_MS);
    tweenTo(tw.r, g.r, now, MORPH_MS);
    tweenTo(tw.op, g.op, now, OPACITY_MS, EASE_LINEAR);
    tweenTo(tw.shadow, g.shadow, now, MORPH_MS);
    // The dot swells and dissolves as the pill expands (doc: scale 3.4,
    // opacity 0) so it reads as becoming the pill rather than being replaced.
    const expanded = isExpandedState(state.name);
    tweenTo(tw.dot, expanded ? 12 * 3.4 : (pillHover ? 14 : 12), now, expanded ? MORPH_MS : DOT_MS);
    tweenTo(tw.dotOp, expanded ? 0 : 1, now, 180, EASE_LINEAR);
    // Press dip: a short scale(.95) that self-releases, so a click reads as
    // physical even though the state change comes back asynchronously.
    tweenTo(tw.press, now < pressUntil ? 0.95 : 1, now, PRESS_MS, EASE_LINEAR);

    const scale = tweenValue(tw.press, now);
    const w = tweenValue(tw.w, now) * scale;
    const h = tweenValue(tw.h, now) * scale;
    const r = Math.min(tweenValue(tw.r, now), h / 2);
    // A side pill is drawn horizontal and turned a quarter: anchor its
    // on-screen (swapped) box, then draw the horizontal one about its centre.
    view.rot = isRotated(state.name);
    const [sw, sh] = view.rot ? [h, w] : [w, h];
    const [px, py] = pillOrigin(cw, ch, sw, sh);
    view.cx = px + sw / 2; view.cy = py + sh / 2;
    ctx.save();
    if (view.rot) { ctx.translate(view.cx, view.cy); ctx.rotate(Math.PI / 2); ctx.translate(-view.cx, -view.cy); }
    drawState(view.cx - w / 2, view.cy - h / 2, w, h, now, r, tweenValue(tw.shadow, now), tweenValue(tw.op, now));
    ctx.restore();
  }
  requestAnimationFrame(frame);
}

// The overlay window is click-through except while a button is showing (see
// emit_state in main.rs, which toggles set_ignore_cursor_events per state) —
// so a click reaching here always means the window is meant to be clickable
// right now. Hit-test against the button's own circle, not just "anywhere
// on the pill", so a click on the pill body (no button under it) is a no-op.
canvas.addEventListener('click', (e) => {
  if (activeBtn) {
    const [lx, ly] = toLocal(e);
    const d = Math.hypot(lx - activeBtn.x, ly - activeBtn.y);
    if (d <= activeBtn.r + 3) { // +3px forgiving hit-area for a small target
      if (activeBtn.action === 'stop') pressUntil = performance.now() + PRESS_MS;
      invoke({ retry: 'retry_last', stop: 'stop_dictation', cancel: 'cancel_dictation' }[activeBtn.action]);
    } else if (state.name === 'listening') {
      // The pill body while listening stops the take (and delivers it), so a
      // take started with a click can be finished with one (#37). The ✕ still
      // cancels.
      pressUntil = performance.now() + PRESS_MS;
      invoke('stop_dictation');
    }
    return;
  }
  // Idle has no button — the whole pill body starts a dictation. Only
  // reachable at all when always-visible mode makes idle clickable at the
  // Windows hit-test level (spawn_overlay_hittest in main.rs); the bounds
  // here mirror pillWidthFor('idle') so a click just past the pill's edge
  // (still inside the transparent window) is a no-op.
  if (state.name === 'idle' && alwaysVisible && overTuckedPill(e)) {
    // Dip first, then start. The visual press is local and immediate; the
    // actual 'listening' state arrives from Rust a beat later, and the morph
    // tween picks it up from wherever the dip left off.
    pressUntil = performance.now() + PRESS_MS;
    invoke('start_dictation');
  }
});

/// Hit-test against the HOVER rect (62x20; 20x62 on a side, 26x26 in a corner), not the resting 46x16 one. The
/// pill grows the moment the cursor arrives, so the hover box is what's
/// actually under the pointer at click time — and using one stable rect for
/// both states stops the pill oscillating at the boundary as it resizes.
function overTuckedPill(e) {
  const g = (layout() === 'corner' ? GEO_CORNER : GEO).hover;
  const [w, h] = layout() === 'side' ? [g.h, g.w] : [g.w, g.h]; // on screen
  const [px, py] = pillOrigin(window.innerWidth, window.innerHeight, w, h);
  return e.offsetX >= px && e.offsetX <= px + w && e.offsetY >= py && e.offsetY <= py + h;
}

// Hover only reaches us at all while Rust has turned click-through off (the
// cursor poll in spawn_overlay_hittest), so this refines that coarse gate to
// the exact pill rect rather than the whole transparent window.
canvas.addEventListener('mousemove', (e) => {
  pillHover = alwaysVisible && !isExpandedState(state.name) && overTuckedPill(e);
});
canvas.addEventListener('mouseleave', () => { pillHover = false; });

if (document.fonts && document.fonts.load) {
  Promise.all([
    document.fonts.load('500 11px "Hanken Grotesk"'),
    document.fonts.load('500 11px "JetBrains Mono"'),
  ]).finally(() => requestAnimationFrame(frame));
} else {
  requestAnimationFrame(frame);
}

const tauri = window.__TAURI__;
if (tauri && tauri.event) {
  tauri.event.listen('overlay-state', (e) => setState(e.payload));
  tauri.event.listen('overlay-level', (e) => { state.level = e.payload; });
  tauri.event.listen('overlay-flyout', (e) => { flyout = e.payload; setState('smart'); });
  tauri.event.listen('overlay-note', (e) => { note = e.payload || ''; });
  tauri.event.listen('overlay-always-visible-changed', (e) => { alwaysVisible = !!e.payload; });
  // set_overlay_position moves the window and the Rust hit-test re-anchors at
  // once; pillOrigin reads this every frame, so the pill follows on the next one.
  tauri.event.listen('overlay-position', (e) => { if (e.payload) overlayPosition = e.payload; });
  tauri.event.listen('theme-changed', (e) => {
    sottoApplyTheme(e.payload);
  });
} else {
  const seq = [['listening', 3200], ['transcribing', 2600], ['polishing', 3200], ['done', 1400], ['error', 3400], ['idle', 700]];
  let i = 0;
  const tick = () => {
    const [name, ms] = seq[i % seq.length];
    setState(name);
    i++;
    setTimeout(tick, ms);
  };
  setInterval(() => { state.level = state.name === 'listening' ? 0.05 + 0.06 * Math.abs(Math.sin(performance.now() / 160)) : 0; }, 60);
  tick();
}