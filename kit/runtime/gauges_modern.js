'use strict';
/**
 * gauges.js - render templates for kit dashboards. Every template draws onto a frame surface
 * (ctx.canvas(), a record.js Recorder) with a theme from themes.js; the frame then goes to
 * the GPU renderer (60 fps) or, without it, to the software canvas.
 *
 *   panel      OEM (G20 / MGU7) widget chrome: tricolour stripe, title
 *   radial     270-degree dial with ticks, numbers, value arc, peak marker, digital value
 *   needle     classic analogue dial with a needle
 *   ring       progress ring with a value in the middle
 *   bar        OEM bar gauge: slanted track, fill, peak hold, scale
 *   segBar     segmented tach bar (Redline style) in a panel
 *   stat       stat tile: big value, unit, history trace
 *   readout    label + big value + unit (no panel)
 *   shiftLights  row of shift lights filling towards the shift point, strobing above it
 *   gear       big gear / selector indicator
 *   chart      axes, grid, labels and line series (with optional fill)
 *   table      header row + rows of columns
 *   pill       rounded status label
 *   tyres      top-down tyre map
 *   gmeter     friction circle with a fading trail
 *   frame      the page tabs (G20 style): on the full-screen layout they move up into the
 *              header in the HMI's title strip, otherwise a slim tab bar along the top
 *   header     full-screen header: app name, page tabs, badges (drawn by the display)
 *   menuBar    the button bar: 'slim' (full-screen layout, 48 px) or 'standard' (HMI size)
 *
 * Value objects: { value, min, max, label, unit, decimals, peak, zones }
 *   zones = [{ from, to, color: 'warn'|'crit'|'cold'|'#hex' }] colour the live arc/bar when the
 *   value is inside them; tintOnly: true only marks the zone on the gauge rim. g.color = base
 *   colour (theme key or #hex). value === null/undefined renders as "--" (no data).
 *
 * Smooth motion: dials, bars and the g-meter glide to new values (critically damped spring,
 * evaluated every frame) instead of jumping at the rate the car sends data. Digital numbers
 * show the real value. g.smooth = false turns it off; a number sets the response (default 16:
 * ~0.3 s to settle). Apps can use smooth(key, value) for their own drawings.
 */
const { mix, ramp, withAlpha } = require('./canvas');
const { makeLayer, dropLayer } = require('./record');
const { getLanguage, t: localizeLabel } = require('./i18n');
const K = require('./look');
/** Tabs, buttons, choices and picks show their labels as written, a size up from the capitals they replace. */
const labelText = (value) => localizeLabel(String(value));
const LABEL = { font: 'bold', spacing: 0.3 };
// abbreviations that stay in capitals besides those of up to three letters without a vowel (RPM, DSC)
const KEEP = new Set('AC ABS ACC AFR AGM ASD ATF AUX AWD BDC BEV BMS CBS DA DCT DDE DID DME DPF DSC DTC ECU EFB EGS EGT EPS EUR EV GPS HUD HV HVAC IAT IBS ID ISTA LED LIN LPG MHEV MSD NVLD OAT OBD OEM OK PDC PHEV RDC RON SAE SIM SOC SOH TPMS UDS UI USB VANOS VIN VIP ZF'.split(' '));
/** A label written in capitals as a name: the first letter capital, the rest small but abbreviations (RPM, DSC, 12V,
 * N63) and units (km/h, mph); a label with small letters is kept as written. */
const hasLetter = (s) => s.toLowerCase() !== s.toUpperCase();      // (Node 8: no \p{L})
function nameCase(value) {
    const s = String(value == null ? '' : value);
    if (s !== s.toLocaleUpperCase() || s === s.toLocaleLowerCase()) return s;
    let first = true;
    return s.replace(/[^\s!-&(-\-:-@[-`{-~\u00a0-\u00bf\u00d7\u00f7\u2000-\u2bff]+/g, (w) => {
        const bare = w.replace(/[.']+$/, ''), up = bare.toUpperCase();
        let out;
        if (up === 'KM/H' || up === 'MPH' || up === 'KM' || up === 'KWH' || up === 'KW') { first = false; return w.toLowerCase().replace('kwh', 'kWh').replace(/^kw$/, 'kW'); }
        else if (/\d/.test(w) || KEEP.has(up) || (bare.length <= 3 && !/[AEIOUY]/.test(up) && Array.from(bare).every(hasLetter))) out = w;
        else if (bare.length === 1 && up !== 'A') out = w;
        else out = w.toLocaleLowerCase();
        if (first && hasLetter(out)) { out = out.charAt(0).toLocaleUpperCase() + out.slice(1); first = false; }
        else if (first) first = false;
        return out;
    });
}
const labelName = (value) => nameCase(localizeLabel(String(value)));
/** A soft glow of colour c around a rounded box, fading out over `spread` px. */
function halo(cv, x, y, w, h, r, c, a, spread) {
    const n = Math.max(3, Math.round(spread / 2));
    for (let i = n; i >= 1; i--) {
        const d = spread * i / n, f = 1 - i / (n + 1);
        cv.roundRect(x - d, y - d, w + 2 * d, h + 2 * d, r + d, withAlpha(c, a * f * f / n * 2.2));
    }
}
/** A rounded box lit from below: colour c rising from alpha a0 at the top to a1 at the bottom. */
function litUp(cv, x, y, w, h, r, c, a0, a1) { cv.card(x, y, w, h, r, [[0, withAlpha(c, a0)], [1, withAlpha(c, a1)]]); }
/** The selected tab: lit from below, its line under the name glowing. */
function tabLit(cv, S, x, y, w, h, lw, lh, ly) {
    litUp(cv, x + 1, y + 6, w - 2, h - 8, 6, S, 0, 0.3);
    halo(cv, x + w / 2 - lw / 2, ly, lw, lh, lh / 2, S, 0.5, 8);
    cv.roundRect(x + w / 2 - lw / 2, ly, lw, lh, lh / 2, S);
}

const isNum = (x) => typeof x === 'number' && isFinite(x);
const fmt = (v, d) => (isNum(v) ? v.toFixed(d || 0) : '--');
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/* ---------------- smoothing ---------------- */
const springs = new Map();
/**
 * Value of `key` gliding towards `target` (critically damped spring). w = response (1/s).
 * Returns target itself for null / non-numbers and after a pause of over 0.5 s.
 */
function smooth(key, target, w) {
    if (!isNum(target)) { springs.delete(key); return target; }
    w = w || 16;
    const now = Date.now();
    let s = springs.get(key);
    if (!s || now - s.t > 500) { springs.set(key, { x: target, v: 0, t: now }); return target; }
    let dt = (now - s.t) / 1000;
    s.t = now;
    while (dt > 0) {
        const h = Math.min(dt, 0.008);
        const a = w * w * (target - s.x) - 2 * w * s.v;
        s.v += a * h; s.x += s.v * h;
        dt -= h;
    }
    if (Math.abs(target - s.x) < 1e-6 * (Math.abs(target) + 1) && Math.abs(s.v) < 1e-4) s.x = target;
    return s.x;
}
/**
 * A readout that changes at most every `ms` (default 200 = 5 times a second, like the OEM
 * cluster's speed): the value of `key` sampled then and held in between. At 60 fps a number
 * that follows every sample flickers.
 */
const holds = new Map();
function hold(key, value, ms) {
    const now = Date.now(), h = holds.get(key);
    if (!isNum(value)) { holds.delete(key); return value; }
    if (h && now - h.t < (ms || 200) && now >= h.t) return h.v;
    holds.set(key, { v: value, t: now });
    return value;
}
const sm = (g, key, v) => (g.smooth === false ? v : smooth(key, v, typeof g.smooth === 'number' ? g.smooth : 16));

/* ---------------- layer cache ---------------- */
/*
 * Static parts of a widget (card, dial track / ticks / numbers) are recorded once as a layer;
 * the renderer draws a layer into a texture once and then reuses it every frame. Least
 * recently used layers are dropped beyond 120.
 */
const layers = new Map();
let layerDrop = null;                 // set by the display: tell the renderer a layer is gone
function layer(key, w, h, draw, textScale) {
    key = key + '|' + (textScale || 1) + '|' + getLanguage();
    let L = layers.get(key);
    if (L) { layers.delete(key); layers.set(key, L); return L; }
    L = makeLayer(w, h, draw, textScale || 1);
    layers.set(key, L);
    while (layers.size > 120) {
        const k = layers.keys().next().value, old = layers.get(k);
        layers.delete(k); dropLayer(old);
        if (layerDrop) layerDrop(old.layerId);
    }
    return L;
}
function onLayerDrop(fn) { layerDrop = fn; }

/** Colour of value v: the zone it falls in, else `base` (default accent). */
function zoneColor(t, g, v, base) {
    let c = base || t.accent;
    for (const z of g.zones || []) {
        if (!z.tintOnly && isNum(v) && v >= z.from && v <= z.to) c = t[z.color] || z.color;
    }
    return c;
}
const col = (t, c, dflt) => (c ? t[c] || c : dflt);

/* ---------------- panel ---------------- */
/** Starts a page on cv: the dark room in the theme's light (look.js). Returns cv. */
function page(cv, t) { K.stage(cv, t); return cv; }
/** A part of the page: a corner of light with its title; cached as a layer. Returns the rect drawn: { x, y, w, h }. */
function panel(cv, t, x, y, w, h, title) { return box(cv, t, x, y, w, stretch(cv, y, h), title); }
/**
 * Height of a panel at y: one down to the page's bottom goes on down to the screen's where there is room
 * (cv.extra: display.js). (read only then: a page whose panels all end higher up is centred in the room instead)
 */
function stretch(cv, y, h) { return y + h >= 500 && cv.extra ? h + cv.extra : h; }
function box(cv, t, x, y, w, h, title) {
    x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
    const L = layer(['panel', w, h, title || '', t.name].join('|'), w, h, (c) => drawPanel(c, t, 0, 0, w, h, title), cv.textScale);
    cv.blit(L, x, y);
    return { x, y, w, h };
}
/**
 * The page's content bottom: BOTTOM, plus the room the screen has below the page (cv.extra: where the kit
 * runs the screen with no bar under the page, else 0). Reading it places the page as one that reaches down.
 */
function pageBottom(cv) { return BOTTOM + (cv.extra || 0); }
/** px between a panel's bottom and its last line (the lowest drawn pixel): the same in every panel. */
const MARGIN = 22;
/**
 * How far down to move a panel's bottom part, laid out m px over the bottom of the unstretched panel (y + h),
 * so it ends MARGIN over the panel's real bottom, room px lower (G.panel's stretch: cv.extra, else 0).
 */
function toMargin(room, m) { return room + m - MARGIN; }
function drawPanel(cv, t, x, y, w, h, title) {
    // a corner of light (look.js tile) and the title: no box, no stripes
    K.use(t.id);
    K.tile(cv, x, y, w, h);
    if (title) cv.text(String(title), x + 18, y + 42, 26, t.text, { font: 'bold' });
}

/* ---------------- radial dial ---------------- */
/** 270-degree radial gauge centred at (cx, cy). */
function radial(cv, t, cx, cy, r, g) {
    const min = g.min || 0, max = g.max == null ? 100 : g.max;
    const v = g.value, sv = sm(g, 'radial|' + cx + '|' + cy, v);
    const f = isNum(sv) ? clamp((sv - min) / (max - min), 0, 1) : 0;
    const thick = Math.max(8, r * 0.11);
    const S = Math.ceil(r + 16), key = ['radial', r, min, max, g.ticks, g.majorEvery, g.tickLabels, g.tickDiv, g.tickDecimals,
        JSON.stringify(g.zones || []), g.unit || '', g.label || '', t.name].join('|');
    cv.blit(layer(key, 2 * S, 2 * S, (c) => radialStatic(c, t, S, S, r, g, min, max, thick), cv.textScale), Math.round(cx) - S, Math.round(cy) - S);
    radialLive(cv, t, cx, cy, r, g, min, max, thick, v, sv, f);
}
function radialStatic(cv, t, cx, cy, r, g, min, max, thick) {
    const a0 = -135, a1 = 135;
    cv.arc(cx, cy, r - thick, r, a0, a1, t.track, { round: true });
    for (const z of g.zones || []) {
        const za = a0 + (clamp((z.from - min) / (max - min), 0, 1)) * 270;
        const zb = a0 + (clamp((z.to - min) / (max - min), 0, 1)) * 270;
        cv.arc(cx, cy, r + 4, r + 9, za, zb, withAlpha(t[z.color] || z.color, 0.85));
    }
    const n = g.ticks || 10;
    for (let i = 0; i <= n; i++) {
        const a = (a0 + (i / n) * 270) * Math.PI / 180;
        const major = i % (g.majorEvery || 2) === 0;
        const ri = r - thick - (major ? 16 : 9), ro = r - thick - 5;
        cv.line(cx + Math.sin(a) * ri, cy - Math.cos(a) * ri, cx + Math.sin(a) * ro, cy - Math.cos(a) * ro, major ? 3 : 2, major ? t.tick : withAlpha(t.tick, 0.6));
        if (major && g.tickLabels !== false && r > 110) {
            const val = min + (i / n) * (max - min), lr = r - thick - 38;
            cv.text(fmt(val / (g.tickDiv || 1), g.tickDecimals || 0), cx + Math.sin(a) * lr, cy - Math.cos(a) * lr + 9, 24, t.dim, { align: 'center', font: 'label' });
        }
    }
    if (g.unit) cv.text(g.unit, cx, cy + Math.round(r * 0.62) * 0.32 + 36, 28, t.dim, { align: 'center', font: 'label' });
    if (g.label) cv.text(labelName(g.label), cx, cy + r * 0.82, 26, t.text, Object.assign({ align: 'center' }, LABEL));
}
function radialLive(cv, t, cx, cy, r, g, min, max, thick, v, sv, f) {
    const a0 = -135, a1 = 135;
    // live arc: the hot ramp (theme colour -> red at the limit), or a zone's colour inside one
    let c = zoneColor(t, g, sv, g.color ? t[g.color] || g.color : undefined);
    const hot = g.hot !== false && (t.hotRamp || t.ramp);
    const limA = a0 + clamp(((g.limit == null ? max : g.limit) - min) / (max - min), 0.05, 1) * 270;
    if (isNum(sv) && f > 0.002) {
        const ae = a0 + f * 270, inZone = c !== t.accent;
        if (hot) c = ramp(hot, (ae - a0) / (limA - a0));
        cv.arc(cx, cy, r - thick - 6, r + 6, a0, ae, withAlpha(c, 0.14));
        cv.arc(cx, cy, r - thick, r, a0, ae, c, hot ? { round: true, ramp: hot, rampFrom: a0, rampTo: limA }
            : inZone || !t.ramp ? { round: true } : { round: true, ramp: t.ramp, rampFrom: a0, rampTo: a1 });
        const a = ae * Math.PI / 180, rm = r - thick / 2;
        cv.circle(cx + Math.sin(a) * rm, cy - Math.cos(a) * rm, thick * 0.5 + 4, withAlpha(t.text, 0.25));
        cv.circle(cx + Math.sin(a) * rm, cy - Math.cos(a) * rm, thick * 0.5 + 1, t.text);
    }
    if (isNum(g.peak) && g.peak > min) {
        const pa = (a0 + clamp((g.peak - min) / (max - min), 0, 1) * 270) * Math.PI / 180;
        cv.line(cx + Math.sin(pa) * (r - thick), cy - Math.cos(pa) * (r - thick), cx + Math.sin(pa) * (r + 10), cy - Math.cos(pa) * (r + 10), 3, t.accent2);
    }
    const big = Math.round(r * 0.62);
    cv.text(fmt(v, g.decimals), cx, cy + big * 0.32, big, isNum(v) ? t.text : t.dim, { align: 'center', font: 'num' });
    if (isNum(g.peak) && g.showPeak !== false) cv.text('Peak ' + fmt(g.peak, g.decimals), cx, cy + r * 0.82 + 32, 22, t.accent2, { align: 'center', font: 'label' });
}

/* ---------------- needle dial ---------------- */
/**
 * Analogue dial with a needle (240 degrees). g = value object + { redFrom } (red scale from
 * there), { div } for the numbers (1000 for rpm x1000).
 */
function needle(cv, t, cx, cy, r, g) {
    const min = g.min || 0, max = g.max == null ? 100 : g.max, A0 = -120, SPAN = 240;
    const v = g.value, sv = sm(g, 'needle|' + cx + '|' + cy, v);
    const S = Math.ceil(r + 12);
    const key = ['needle', r, min, max, g.ticks, g.redFrom, g.div, g.label || '', g.unit || '', t.name].join('|');
    cv.blit(layer(key, 2 * S, 2 * S, (c) => {
        const x = S, y = S, n = g.ticks || 10;
        c.circle(x, y, r, withAlpha('#b4bccc', 0.06));
        c.arc(x, y, r - 3, r, A0, A0 + SPAN, withAlpha(t.tick, 0.7));
        if (isNum(g.redFrom)) c.arc(x, y, r - 14, r - 4, A0 + clamp((g.redFrom - min) / (max - min), 0, 1) * SPAN, A0 + SPAN, withAlpha(t.crit, 0.85));
        for (let i = 0; i <= n * 2; i++) {
            const a = (A0 + i / (n * 2) * SPAN) * Math.PI / 180, major = i % 2 === 0;
            const ri = r - (major ? 26 : 16), ro = r - 6;
            c.line(x + Math.sin(a) * ri, y - Math.cos(a) * ri, x + Math.sin(a) * ro, y - Math.cos(a) * ro, major ? 4 : 2, major ? t.text : t.tick);
            if (major) {
                const val = min + i / (n * 2) * (max - min), lr = r - 52;
                c.text(fmt(val / (g.div || 1), 0), x + Math.sin(a) * lr, y - Math.cos(a) * lr + 10, Math.max(20, r * 0.13),
                    isNum(g.redFrom) && val >= g.redFrom ? t.crit : t.text, { align: 'center', font: 'bold' });
            }
        }
        if (g.label) c.text(labelName(g.label), x, y + r * 0.42, 20, t.dim, Object.assign({ align: 'center' }, LABEL));
    }, cv.textScale), Math.round(cx) - S, Math.round(cy) - S);
    const f = isNum(sv) ? clamp((sv - min) / (max - min), 0, 1.02) : 0;
    const a = (A0 + f * SPAN) * Math.PI / 180, sx = Math.sin(a), cy_ = -Math.cos(a);
    const nc = isNum(g.redFrom) && isNum(sv) && sv >= g.redFrom ? t.crit : (t.needle || t.sel || t.accent);
    cv.line(cx - sx * r * 0.12, cy - cy_ * r * 0.12, cx + sx * (r - 10), cy + cy_ * (r - 10), 9, withAlpha(nc, 0.25));
    cv.line(cx - sx * r * 0.12, cy - cy_ * r * 0.12, cx + sx * (r - 10), cy + cy_ * (r - 10), 5, nc);
    cv.circle(cx, cy, r * 0.09, t.track); cv.circle(cx, cy, r * 0.05, nc);
    cv.text(fmt(v, g.decimals), cx, cy + r * 0.72, Math.round(r * 0.26), isNum(v) ? t.text : t.dim, { align: 'center', font: 'num' });
    if (g.unit) cv.text(g.unit, cx, cy + r * 0.72 + 26, 20, t.dim, { align: 'center' });
}

/* ---------------- ring ---------------- */
/** Progress ring: g = { value, min, max, label, unit, decimals, color, text (instead of the value) }. */
function ring(cv, t, cx, cy, r, g) {
    const min = g.min || 0, max = g.max == null ? 100 : g.max, v = g.value, sv = sm(g, 'ring|' + cx + '|' + cy, v);
    const th = g.thick || Math.max(8, r * 0.14), c = zoneColor(t, g, sv, col(t, g.color, t.sel || t.accent));
    cv.arc(cx, cy, r - th, r, 0, 360, t.track);
    if (isNum(sv)) { const f = clamp((sv - min) / (max - min), 0, 1); if (f > 0.003) cv.arc(cx, cy, r - th, r, 0, f * 360, c, { round: true }); }
    const big = g.size || Math.round(r * 0.55);
    const tw = cv.text(g.text != null ? g.text : fmt(v, g.decimals), cx, cy + big * 0.34, big, isNum(v) || g.text != null ? t.text : t.dim, { align: 'center', font: 'num' });
    if (g.unit) cv.text(g.unit, cx + tw / 2 + 4, cy + big * 0.34, 22, t.dim);
    if (g.label) cv.text(labelName(g.label), cx, cy + r + 30, 18, t.dim, Object.assign({ align: 'center' }, LABEL));
}

/* ---------------- bars ---------------- */
/** Where a bar's or a slider's fill ends: a white line in the light of its colour. y, h: the bar's. */
function edge(cv, x, y, h, c) {
    K.glow(cv, x, y + h / 2, Math.max(34, h * 0.95), c, 0.55);
    cv.roundRect(x - 2.5, y - 4, 5, h + 8, 2.5, '#ffffff');
}
/**
 * The page's main gauge: an arc open at the bottom, its value large in the middle. g = { label, value, unit,
 * decimals, min, max, zones, color, ramp: 'hot' (to red at g.limit), limit, peak, sub (a line under the unit),
 * subColor, text (instead of the value), ends: false (without the scale's two ends), ready (a mark on the scale) }.
 */
const D0 = -128, DS = 256;
function dial(cv, t, cx, cy, r, g) {
    const min = g.min || 0, max = g.max == null ? 100 : g.max, v = g.value, sv = sm(g, 'dial|' + cx + '|' + cy, v);
    const th = Math.max(10, Math.round(r * 0.13)), at = (a) => D0 + clamp((a - min) / (max - min), 0, 1) * DS, S = Math.ceil(r + 14);
    const lim = g.limit == null ? max : g.limit, stops = g.ramp === 'hot' ? t.hotRamp || t.ramp : null;
    const key = ['dial', r, min, max, lim, JSON.stringify(g.zones || []), g.ready, g.ends, stops ? 1 : 0, g.scaleDecimals, t.id].join('|');
    cv.blit(layer(key, 2 * S, 2 * S + 14, (c) => {
        c.arc(S, S, r - th, r, D0, D0 + DS, withAlpha('#ffffff', 0.08));
        // what to look out for: a hair's line outside the arc
        for (const z of g.zones || []) if (z.color === 'warn' || z.color === 'crit') c.arc(S, S, r + 6, r + 9, at(z.from), at(z.to), withAlpha(t[z.color], 0.9));
        if (stops && lim < max) c.arc(S, S, r + 6, r + 9, at(lim), D0 + DS, withAlpha(t.crit, 0.9));
        for (let i = 0; i <= 32; i++) {
            const a = (D0 + i / 32 * DS) * Math.PI / 180, big = i % 8 === 0, ro = r - th - 9, ri = ro - (big ? 9 : 4);
            c.line(S + Math.sin(a) * ri, S - Math.cos(a) * ri, S + Math.sin(a) * ro, S - Math.cos(a) * ro, 2, withAlpha('#ffffff', big ? 0.42 : 0.16));
        }
        if (isNum(g.ready)) { const a = at(g.ready) * Math.PI / 180; c.line(S + Math.sin(a) * (r + 3), S - Math.cos(a) * (r + 3), S + Math.sin(a) * (r + 12), S - Math.cos(a) * (r + 12), 4, K.GREEN); }
        if (g.ends !== false && r > 80) {
            const a = D0 * Math.PI / 180, d = g.scaleDecimals || 0, ex = Math.sin(a) * (r - th / 2), ey = S - Math.cos(a) * (r - th / 2) + 30;
            c.text(fmt(min, d), S + ex, ey, 19, t.dim, { align: 'center' }); c.text(fmt(max, d), S - ex, ey, 19, t.dim, { align: 'center' });
        }
    }, cv.textScale), Math.round(cx) - S, Math.round(cy) - S);
    const base = g.color ? t[g.color] || g.color : hue(t);
    let c = zoneColor(t, g, sv, base);
    if (isNum(sv)) {
        const ae = at(sv), hot = stops && c === base, a = ae * Math.PI / 180, rm = r - th / 2;
        if (hot) c = ramp(stops, clamp((sv - min) / (lim - min), 0, 1));
        if (ae - D0 > 1) cv.arc(cx, cy, r - th, r, D0, ae, c, { ramp: hot ? stops : fade(c), rampFrom: D0, rampTo: hot ? at(lim) : ae });
        K.glow(cv, cx + Math.sin(a) * rm, cy - Math.cos(a) * rm, th * 1.9, c, 0.6);
        cv.line(cx + Math.sin(a) * (r - th - 3), cy - Math.cos(a) * (r - th - 3), cx + Math.sin(a) * (r + 3), cy - Math.cos(a) * (r + 3), 5, '#ffffff');
    }
    if (isNum(g.peak) && (!isNum(sv) || g.peak > sv)) cv.arc(cx, cy, r - th - 3, r + 3, at(g.peak) - 0.8, at(g.peak) + 0.8, t.hang || t.accent2);
    const s = g.text != null ? g.text : fmt(v, g.decimals), big = Math.min(r * 0.72, r * 0.72 * (r * 1.35) / Math.max(1, cv.textWidth(s, r * 0.72, { font: 'num' })));
    if (g.label) cv.text(labelName(g.label), cx, cy - r * 0.36, Math.max(20, r * 0.15), t.dim, Object.assign({ align: 'center' }, LABEL));
    cv.text(s, cx, cy + big * 0.36, big, isNum(v) || g.text != null ? (c !== base && !stops ? c : t.text) : t.dim, { align: 'center', font: 'num' });
    if (g.unit) cv.text(g.unit, cx, cy + r * 0.52, Math.max(20, r * 0.155), t.dim, { align: 'center' });
    if (g.sub) cv.text(g.sub, cx, cy + r * 0.8, Math.max(20, r * 0.14), g.subColor ? t[g.subColor] || g.subColor : t.dim, { align: 'center', font: 'bold' });
}
/** The theme's colour for bars and charts with no colour of their own. */
function hue(t) { return t.hotRamp ? t.hotRamp[2] : t.ramp ? t.ramp[1] : t.accent; }
const fades = new Map();
/** a colour coming out of the dark (kept: the renderer knows a ramp by its stops) */
function fade(c) {
    let f = fades.get(c);
    if (!f) { if (fades.size > 40) fades.clear(); fades.set(c, f = [withAlpha(c, 0.22), withAlpha(c, 0.7), c]); }
    return f;
}
/**
 * A slider: a thick track filled to its white edge, the value at its right end; a finger drags it anywhere on the
 * track, - and + at its ends step it (for the controller). g = { label, text, value 0..1, color or ramp (the track's
 * own colours), set(0..1), less, more, key }.
 */
function slider(cv, t, x, y, w, g) {
    const c = g.color ? t[g.color] || g.color : hue(t), f = clamp(g.value || 0, 0, 1), side = g.less ? 62 : 0;
    if (g.label) cv.text(labelName(g.label), x, y + 18, 22, t.dim, LABEL);
    if (g.text != null) cv.text(g.text, x + w, y + 20, 30, t.text, { align: 'right', font: 'num' });
    const h = 34, ty = y + 34, tx = x + side, tw = w - 2 * side, kx = tx + f * tw;
    if (g.ramp) cv.rampRect(tx, ty, tw, h, 5, g.ramp);
    else {
        cv.roundRect(tx, ty, tw, h, 5, withAlpha('#ffffff', 0.08));
        if (kx - tx > 1) { if (cv.rampRect) cv.rampRect(tx, ty, kx - tx, h, Math.min(5, (kx - tx) / 2), fade(c)); else cv.roundRect(tx, ty, kx - tx, h, 5, c); }
    }
    edge(cv, clamp(kx, tx + 3, tx + tw - 3), ty, h, c);
    if (g.less) {
        button(cv, t, x, ty - 5, 50, 44, '-', g.less, { key: g.key + '-' });
        button(cv, t, x + w - 50, ty - 5, 50, 44, '+', g.more, { key: g.key + '+' });
    }
    if (g.set && cv.slide) cv.slide(tx - 8, ty - 14, tw + 16, h + 28, (px, phase) => g.set(clamp((px - tx) / tw, 0, 1), phase));
}
/** A small trace without axes: the last point a dot in its light. pts: numbers (or null), oldest first. */
function spark(cv, t, x, y, w, h, vals, c, lo, hi) {
    const v = vals.filter(isNum);
    if (v.length < 2) return;
    if (lo == null) { lo = Math.min.apply(null, v); hi = Math.max.apply(null, v); const m = Math.max((hi - lo) * 0.1, 0.5); lo -= m; hi += m; }
    const pts = vals.map((p, i) => (isNum(p) ? [x + i / (vals.length - 1) * w, y + h - clamp((p - lo) / (hi - lo), 0, 1) * h] : null)).filter(Boolean), e = pts[pts.length - 1];
    cv.fillUnder(pts, y + h, withAlpha(c, 0.1));
    cv.polyline(pts, 2.5, c);
    K.glow(cv, e[0], e[1], 22, c, 0.6); cv.circle(e[0], e[1], 5, '#ffffff');
}
/**
 * A row of a list: its name (sub: a word under it), a thick bar of how much of it is left, on the right its value and
 * under that a second one. g = { name, sub, subColor, frac 0..1 (null: no bar), color, value, more, valueColor, on (chosen:
 * the blade), run, key, size, barX, barW, last (no line under it) }.
 */
function item(cv, t, x, y, w, h, g) {
    const c = g.color ? t[g.color] || g.color : hue(t), z = g.size || (h > 66 ? 28 : 25), mid = y + h / 2;
    if (g.on) K.blade(cv, x, y + 3, w, h - 6); else if (!g.last) K.hair(cv, x + 16, y + h, w - 32, 0.17);
    const bx = g.barX || x + Math.round(w * 0.42), bw = g.barW || Math.round(w * 0.32), bar1 = isNum(g.frac);
    const nameW = (bar1 ? bx - x : w * 0.55) - 44, base = mid + z * 0.35;
    K.text(cv, g.name, x + 24, g.sub ? base - 12 : base, z, '#ffffff', { bold: true, max: nameW, lit: g.lit });
    if (g.sub) K.text(cv, g.sub, x + 24, base + 16, 20, g.on ? '#ffffff' : g.subColor ? t[g.subColor] || g.subColor : t.dim, { max: nameW });      // (red on the red blade can't be read)
    if (bar1) {
        const bh = Math.min(20, Math.round(h * 0.3)), by = Math.round(mid - bh / 2), f = clamp(g.frac, 0, 1), fw = Math.max(6, f * bw);
        cv.roundRect(bx, by, bw, bh, 4, withAlpha('#ffffff', 0.08));
        if (cv.rampRect) cv.rampRect(bx, by, fw, bh, Math.min(4, fw / 2), fade(c)); else cv.roundRect(bx, by, fw, bh, 4, c);
        edge(cv, bx + fw, by, bh, c);
    }
    const vw = bar1 ? x + w - bx - bw - 44 : w * 0.42;
    if (g.value) K.text(cv, g.value, x + w - 24, g.more ? base - 12 : base, z, g.valueColor ? t[g.valueColor] || g.valueColor : t.text, { align: 'right', bold: true, max: vw });
    if (g.more) K.text(cv, g.more, x + w - 24, base + 16, 20, t.dim, { align: 'right', max: vw });
    if (g.run && cv.own) cv.target(x, y + 2, w, h - 4, g.run, g.key, 0, 'line');
}
/**
 * A reading as a row: its name (sub: a word under it), a thick bar with the parts to look out for tinted, its value large on
 * the right. g = { name, sub, subColor, value, unit, decimals, min, max, zones, color, ramp, limit, peak, last, barX, barW, id }.
 */
function meter(cv, t, x, y, w, h, g) {
    const mid = y + h / 2, z = h > 74 ? 28 : 25, bx = g.barX || x + Math.round(w * 0.27), bw = g.barW || Math.round(w * 0.53), bh = clamp(Math.round(h * 0.36), 20, 40);
    if (!g.last) K.hair(cv, x + 8, y + h, w - 16, 0.17);
    K.text(cv, g.name, x + 24, g.sub ? mid - 4 : mid + z * 0.35, z, '#ffffff', { bold: true, max: bx - x - 44 });
    if (g.sub) K.text(cv, g.sub, x + 24, mid + 25, 21, g.subColor ? t[g.subColor] || g.subColor : t.dim, { max: bx - x - 44, lit: g.lit });
    const min = g.min || 0;
    segBar(cv, t, bx, Math.round(mid - bh / 2 - 3), bw, bh, { panel: false, value: g.value, min, max: g.max, step: (g.max - min) / 10, zones: g.zones, color: g.color || hue(t), ramp: g.ramp, limit: g.limit, peak: g.peak, marks: g.marks, id: g.id });
    const uw = g.unit ? cv.text(' ' + g.unit, x + w - 24, mid + 17, 26, t.dim, { align: 'right' }) : 0;
    cv.text(fmt(g.value, g.decimals), x + w - 24 - uw, mid + 17, Math.min(54, h * 0.62), isNum(g.value) ? zoneColor(t, g, g.value, t.text) : t.dim, { align: 'right', font: 'num' });
}
/** A name on the left, its value on the right, a fine line under them. */
function fact(cv, t, x, y, w, name, value, c) {
    K.text(cv, name, x, y, 23, t.dim, { max: w * 0.62 });
    K.text(cv, value, x + w, y, 27, c ? t[c] || c : value === '--' ? t.dim : t.text, { align: 'right', bold: true, max: w * 0.6 });
    K.hair(cv, x, y + 16, w, 0.17);
}
/** Nice scale step (1, 2, 2.5, 5 x 10^n) for about n divisions of max. */
function niceStep(max, n) {
    const raw = max / n, e = Math.pow(10, Math.floor(Math.log10(raw)));
    return [1, 2, 2.5, 5, 10].map((m) => m * e).find((v) => v >= raw * 0.999) || raw;
}
/**
 * Bar gauge: label / value header, a slim track, the fill brightening towards the value, which is a white mark
 * with a soft light; ticks and numbers under it, the peak ("hang") as a mark of its own.
 * g.niceMax: extend the scale to the next round number; g.ramp = 'hot': tach colours along
 * the scale; g.color: fill colour (theme key or #hex).
 * g.origin: the fill runs from this value to the value, both ways (regen / use), with a white mark
 * on it; below it in g.negColor. g.head: false leaves out the label / value row (the bar at y).
 * g.thick: the bar's height. g.track: the empty track's colour. g.ticks: the values marked on the scale line; g.labels:
 * [{ value, text, color, align }] in place of its numbers. g.text / g.valueColor: the value row's text and colour
 * in place of the formatted value. g.peakText: the peak as a number too ("Peak 312"), small, after the label
 * (left out where the label and the value leave no room for it).
 */
function bar(cv, t, x, y, w, h, g) {
    const min = g.min || 0, v = g.value;
    let max = g.max == null ? 100 : g.max;
    const step = g.step || niceStep(max - min, 4);
    if (g.niceMax) max = min + Math.ceil((max - min) / step - 1e-9) * step;
    const sv = sm(g, 'bar|' + x + '|' + y, v), head = g.head !== false;
    if (head) {
        const label = labelName(g.label || '');
        cv.text(label, x, y + 26, 22, t.dim, LABEL);
        const uw = g.unit ? cv.textWidth(' ' + g.unit, 26) : 0, vs = g.text != null ? g.text : fmt(v, g.decimals);
        cv.text(vs, x + w - uw, y + 30, 44, g.valueColor ? t[g.valueColor] || g.valueColor : isNum(v) ? t.text : t.dim, { align: 'right', font: 'num' });
        if (g.unit) cv.text(' ' + g.unit, x + w, y + 30, 26, t.dim, { align: 'right' });
        if (g.peakText && isNum(g.peak)) {
            const ps = localizeLabel('Peak') + ' ' + fmt(g.peak, g.decimals), po = { font: 'label', literal: true };
            const px = x + cv.textWidth(label, 22, LABEL) + 22;
            if (px + cv.textWidth(ps, 20, po) <= x + w - uw - cv.textWidth(vs, 44, { font: 'num' }) - 18) cv.text(ps, px, y + 26, 20, t.hang || t.accent2 || t.dim, po);
        }
    }
    const bh = g.thick || (head || h >= 44 ? 20 : 14), by = y + (head ? 42 : 4), bw = w;
    const X = (val) => x + clamp((val - min) / (max - min), 0, 1) * bw;
    cv.roundRect(x, by, bw, bh, 5, g.track ? withAlpha(t[g.track] || g.track, 0.5) : withAlpha('#ffffff', 0.1));
    const base = g.color ? t[g.color] || g.color : t.sel || t.accent, c = zoneColor(t, g, sv, base);
    const stops = g.ramp === 'hot' && c === base ? t.hotRamp || t.ramp : null;
    const o = g.origin == null ? min : clamp(g.origin, min, max), xo = X(o);
    if (isNum(sv) && (g.origin == null || X(sv) !== xo)) {
        // from its start to the value, both ways from an origin; brighter towards the value, which is a round head
        const xe = X(sv), up = xe >= xo, fc = up ? c : g.negColor ? t[g.negColor] || g.negColor : c, l = Math.min(xo, xe), fw = Math.abs(xe - xo);
        const hc = stops ? ramp(stops, clamp((xe - xo) / Math.max(1, x + bw - xo), 0, 1)) : fc;
        if (fw > 1) {
            if (stops && cv.rampRect) cv.rampRect(l, by, fw, bh, Math.min(4, fw / 2), stops, xo, x + bw - xo);
            else if (cv.rampRect) cv.rampRect(l, by, fw, bh, Math.min(4, fw / 2), up ? [withAlpha(fc, 0.3), fc] : [fc, withAlpha(fc, 0.3)]);
            else cv.roundRect(l, by, fw, bh, Math.min(4, fw / 2), fc);
        }
        edge(cv, clamp(xe, x + 3, x + bw - 3), by, bh, hc);
    }
    if (g.origin != null) cv.fillRect(xo - 1, by - 7, 2, bh + 14, withAlpha(t.text, 0.7));
    if (isNum(g.peak) && (g.peak - min) / (max - min) > 0.02 && (!isNum(sv) || g.peak > sv)) cv.fillRect(X(g.peak) - 1.5, by - 4, 3, bh + 8, t.hang || (stops ? ramp(stops, (X(g.peak) - x) / bw) : c));
    const dec = g.scaleDecimals != null ? g.scaleDecimals : step % 1 ? 1 : 0;
    let marks = g.ticks;
    if (!marks) {
        marks = [];
        for (let a = min; a <= max + 1e-9; a += step) marks.push(a);
        if (max - marks[marks.length - 1] > step * 0.45) marks.push(max);
    }
    marks.forEach((a) => { if (a > min + 1e-9 && a < max - 1e-9) cv.fillRect(X(a) - 1, by + bh + 4, 2, 5, withAlpha('#ffffff', 0.35)); });
    if (h >= (head ? 80 : 50)) {
        (g.labels || marks.map((a) => ({ value: a, text: fmt(a, dec) }))).forEach((l) =>
            cv.text(l.text, X(l.value), by + bh + 29, 20, l.color ? t[l.color] || l.color : t.dim, { align: l.align || (l.value <= min ? 'left' : l.value >= max ? 'right' : 'center'), font: 'label' }));
    }
}

/**
 * Tach bar widget (the Redline rev bar as a widget): digital value top right, a thick bar
 * filling left to right, scale below. g = { label, value, unit, decimals, min, max,
 * step (segment size), scale: { every, div, decimals }, peak, marks: [{ value, color }],
 * ramp: 'hot' (theme hot ramp to red at g.limit, solid red above) or zones / g.color per segment }.
 * g.panel = false: no panel / title (just the bar in x, y, w, h).
 */
function segBar(cv, t, x, y, w, h, g) {
    if (g.panel !== false) { h = stretch(cv, y, h); box(cv, t, x, y, w, h, g.label); }   // (the bar grows with its panel)
    const min = g.min || 0, max = g.max, v = g.value, sv = sm(g, 'seg|' + x + '|' + y, v), step = g.step || (max - min) / 16;
    const hot = g.ramp === 'hot', lim = g.limit == null ? max : g.limit, over = hot && isNum(v) && v >= lim;
    const base = g.color ? t[g.color] || g.color : t.accent;
    const segCol = (mid) => (over ? '#ff2a2a' : hot ? ramp(t.hotRamp || t.ramp, clamp((mid - min) / (lim - min), 0, 1)) : zoneColor(t, g, mid, base));
    const uw = g.unit ? cv.textWidth(' ' + g.unit, 26) : 0;
    if (g.panel !== false) {
        cv.text(fmt(v, g.decimals), x + w - 24 - uw, y + 60, 64, !isNum(v) ? t.dim : over ? '#ff4a4a' : t.text, { align: 'right', font: 'num' });
        if (g.unit) cv.text(' ' + g.unit, x + w - 24, y + 60, 26, t.dim, { align: 'right' });
    }
    const bx = x + (g.panel !== false ? 24 : 0), bw = w - (g.panel !== false ? 48 : 0);
    // (in a panel: the scale's labels end ~20 px over its bottom, as other panels' last lines do)
    const y0 = g.panel !== false ? y + 80 : y, y1 = g.panel !== false ? y + Math.max(130, h - 64) : y + h;
    const X = (val) => bx + clamp((val - min) / (max - min), 0, 1) * bw;
    const bh = y1 - y0;
    cv.roundRect(bx, y0, bw, bh, 5, withAlpha('#ffffff', 0.07));
    // the parts to look out for: tinted on the track, a line over it
    const part = (a, b, c) => { const xa = X(a), xb = X(b); if (xb - xa > 0) { cv.fillRect(xa, y0, xb - xa, bh, withAlpha(c, 0.13)); cv.fillRect(xa, y1 + 2, xb - xa, 3, withAlpha(c, 0.9)); } };
    for (const z of g.zones || []) if (!z.tintOnly && (z.color === 'warn' || z.color === 'crit')) part(Math.max(min, z.from), Math.min(max, z.to), t[z.color]);
    if (hot && lim < max) part(lim, max, t.crit);
    if (isNum(sv) && sv > min) {
        const vv = Math.min(sv, max), xe = X(vv), fw = xe - bx, c = segCol(vv);
        if (fw > 1) {
            if (over) cv.roundRect(bx, y0, fw, bh, Math.min(4, fw / 2), c);
            else if (hot) cv.rampRect(bx, y0, fw, bh, Math.min(4, fw / 2), t.hotRamp || t.ramp, bx, Math.max(1, X(lim) - bx));
            else cv.rampRect(bx, y0, fw, bh, Math.min(4, fw / 2), fade(c));
        }
        edge(cv, clamp(xe, bx + 3, bx + bw - 3), y0, bh, c);
    }
    if (isNum(g.peak) && (g.peak - min) / (max - min) > 0.02) {
        const pk = Math.min(g.peak, max), pc = t.hang || (hot && pk >= lim ? '#ff2a2a' : hot ? ramp(t.hotRamp || t.ramp, clamp((pk - min) / (lim - min), 0, 1)) : zoneColor(t, g, pk, base));
        if (!isNum(sv) || g.peak > sv) cv.fillRect(X(pk) - 1.5, y0 - 3, 3, bh + 6, pc);
    }
    for (const m of g.marks || []) { const xx = X(m.value); cv.fillRect(xx - 1.5, y0 - 13, 3, 10, t[m.color] || m.color); }
    const sc = g.scale || {};
    for (let a = min; a <= max + 1e-9; a += step) {
        const xx = X(a), lab = sc.every && Math.abs((a - min) / sc.every - Math.round((a - min) / sc.every)) < 1e-6;
        cv.fillRect(xx - 1, y1 + 8, 2, lab ? 8 : 5, withAlpha('#ffffff', lab ? 0.45 : 0.18));
        if (lab) cv.text(fmt(a / (sc.div || 1), sc.decimals || 0), xx, y1 + (sc.labelY || 42), sc.size || 24, hot && a >= lim ? t.crit : sc.labelColor ? t[sc.labelColor] || sc.labelColor : t.dim, { align: 'center', font: 'label' });
    }
}

/* ---------------- tiles / readouts ---------------- */
/** Stat tile: label, big value + unit, optional history trace. */
function stat(cv, t, x, y, w, h, g) {
    // the trace and the sub line follow a stretched panel's bottom (hb); sizes keep to the tile's own h
    const hb = stretch(cv, y, h);
    box(cv, t, x, y, w, hb, g.label);
    const v = g.value, c = zoneColor(t, g, v, g.color ? t[g.color] || g.color : t.accent);
    const vcol = zoneColor(t, g, v, g.valueColor ? t[g.valueColor] || g.valueColor : t.text);
    const hist = (g.history || []).filter(isNum), size = g.size || Math.min(96, h * 0.42), vy = y + 52 + size * 0.78;
    if (hist.length > 2 && h > 150) {
        // (the trace stays under the value: at most up to 8 px under its baseline)
        const hx = x + 18, hw = w - 36, hy = y + hb - (g.sub ? MARGIN + 28 : MARGIN), hh = Math.min(60, h * 0.25, hy - vy - 8);
        spark(cv, t, hx, hy - hh, hw - 6, hh, g.history, c);
    }
    const vs = fmt(v, g.decimals);
    const vw = cv.textWidth(vs, size, { font: 'num' });
    cv.text(vs, x + 18, vy, size, isNum(v) ? vcol : t.dim, { font: 'num' });
    if (g.unit) cv.text(g.unit, x + 26 + vw, vy, 28, t.dim);
    if (g.sub) cv.text(g.sub, x + 18, y + hb - MARGIN, 22, t.dim, { spacing: 0.5 });
}

/**
 * Label + big value + unit, no panel. (x, y) = top left (align 'left'), top right ('right')
 * or top centre ('center'). g = { label, value, text (instead of value), unit, decimals, size,
 * color, zones, labelSize }. Returns the drawn height.
 */
function readout(cv, t, x, y, g) {
    const al = g.align || 'left', size = g.size || 64, ls = g.labelSize || 18;
    let yy = y;
    if (g.label) { cv.text(labelName(g.label), x, y + ls, ls, t.dim, Object.assign({ align: al }, LABEL)); yy += ls + 10; }
    const v = g.value, s = g.text != null ? String(g.text) : fmt(v, g.decimals);
    const has = g.text != null || isNum(v), c = has ? zoneColor(t, g, v, col(t, g.color, t.text)) : t.dim;
    const us = g.unit ? ' ' + g.unit : '', uz = Math.max(18, Math.round(size * 0.36));
    const vw = cv.textWidth(s, size, { font: g.font || 'num' }), uw = us ? cv.textWidth(us, uz) : 0;
    const base = yy + size * 0.78;
    const left = al === 'right' ? x - vw - uw : al === 'center' ? x - (vw + uw) / 2 : x;
    cv.text(s, left, base, size, c, { font: g.font || 'num' });
    if (us) cv.text(us, left + vw, base, uz, t.dim);
    return base - y + 8;
}

/**
 * Shift lights: n lights over w, lit from (shift - range) to shift; all strobe at / above
 * shift. g = { rpm, shift, range (2000), n (12), style: 'gyr' | 'f1' | 'mono', blink (phase) }.
 */
function shiftLights(cv, t, x, y, w, h, g) {
    const n = g.n || 12, range = g.range || 2000, gap = g.gap || 10, lw = (w - gap * (n - 1)) / n;
    const GREEN = '#2fd27a', YELLOW = '#ffc21a', RED = '#ff2a2a', BLUE = '#2a7dff';
    const cols = Array.from({ length: n }, (_, i) => {
        const f = i / (n - 1);
        if (g.style === 'mono') return t.accent;
        if (g.style === 'f1') return f < 0.42 ? GREEN : f < 0.84 ? RED : BLUE;
        return f < 0.42 ? GREEN : f < 0.75 ? YELLOW : RED;
    });
    const rpm = g.rpm, start = g.shift - range;
    const lit = isNum(rpm) ? clamp((rpm - start) / range, 0, 1) * n : 0;
    const strobe = isNum(rpm) && rpm >= g.shift;
    for (let i = 0; i < n; i++) {
        const lx = x + i * (lw + gap);
        let c = withAlpha(cols[i], 0.12);
        const part = clamp(lit - i, 0, 1);                  // a light fades in as rpm crosses it
        if (strobe) c = g.blink ? (g.style === 'f1' ? BLUE : RED) : withAlpha(RED, 0.15);
        if ((strobe && g.blink) || (!strobe && part > 0)) cv.roundRect(lx - 4, y - 4, lw + 8, h + 8, 10, withAlpha(strobe ? c : cols[i], 0.25 * (strobe ? 1 : part)));
        cv.roundRect(lx, y, lw, h, 7, c);
        if (!strobe && part > 0) cv.roundRect(lx, y, lw, h, 7, withAlpha(cols[i], part));
    }
    return strobe;
}

/** Big gear / selector: g = { gear (number, -1 R, 0 N), stage ('P','R','N','D'), size, color, guessed }. */
function gear(cv, t, cx, baseY, g) {
    const gr = g.gear, st = g.stage;
    const s = st === 'P' || st === 'R' || st === 'N' ? st : gr === -1 ? 'R' : isNum(gr) && gr > 0 ? String(gr) : st === 'D' ? 'D' : gr === 0 ? 'N' : '-';
    const size = g.size || 200;
    cv.text(s, cx, baseY, size, col(t, g.color, t.text), { align: 'center', font: 'gear' });
    if (g.guessed && isNum(gr) && gr > 0) cv.text('est.', cx + size * 0.45, baseY - size * 0.74, 16, t.dim, LABEL);
    return s;
}

/* ---------------- chart / table / pill ---------------- */
/**
 * Line chart: axes, grid and labels, then series. g = { xMin, xMax, yMin, yMax, xStep, yStep,
 * xFmt(v), yFmt(v), xUnit, yUnit, series: [{ pts: [[x, y], ...], color, width, fill, dash }],
 * marks: [{ y, color, label }], empty (text when there are no points) }.
 */
function chart(cv, t, x, y, w, h, g) {
    const x0 = g.xMin || 0, x1 = g.xMax == null ? 1 : g.xMax, y0 = g.yMin || 0, y1 = g.yMax == null ? 1 : g.yMax;
    const pad = { l: g.padLeft == null ? 44 : g.padLeft, b: g.padBottom == null ? 26 : g.padBottom, r: g.padRight || 8, t: g.padTop || 8 };
    const px = x + pad.l, pw = w - pad.l - pad.r, py = y + pad.t, ph = h - pad.t - pad.b;
    const X = (v) => px + (v - x0) / (x1 - x0) * pw, Y = (v) => py + ph - (v - y0) / (y1 - y0) * ph;
    const ys = g.yStep || niceStep(y1 - y0, 4), xs = g.xStep || niceStep(x1 - x0, 5);
    const yf = g.yFmt || ((v) => fmt(v, ys % 1 ? 1 : 0)), xf = g.xFmt || ((v) => fmt(v, xs % 1 ? 1 : 0));
    // the areas first, sinking into the dark towards the floor; then the grid, the lines, and the newest point
    const lines = (g.series || []).map((s) => ({ s, c: col(t, s.color, t.accent), pts: (s.pts || []).filter((p) => isNum(p[0]) && isNum(p[1]))
        .map((p) => [X(p[0]), Y(clamp(p[1], y0 - (y1 - y0) * 0.02, y1 + (y1 - y0) * 0.02))]) })).filter((q) => q.pts.length > 1);
    const areas = lines.filter((q) => q.s.fill);
    if (areas.length) {
        cv.clip(px, py - 4, pw, ph + 8);
        areas.forEach((q) => cv.fillUnder(q.pts, Y(y0), withAlpha(q.c, (typeof q.s.fill === 'number' ? q.s.fill : 0.16) * 1.5)));
        cv.gradientRect(px, py, pw, ph, [[0, '#0b0e1400'], [0.25, '#0b0e1420'], [1, '#0b0e14d8']]);
        cv.noclip();
    }
    for (let v = y0; v <= y1 + 1e-9; v += ys) {
        cv.fillRect(px, Math.round(Y(v)), pw, 1, withAlpha('#ffffff', v === y0 ? 0.24 : 0.06));
        cv.text(yf(v), px - 10, Y(v) + 6, 18, t.dim, { align: 'right' });
    }
    for (let v = x0; v <= x1 + 1e-9; v += xs) cv.text(xf(v) + (g.xUnit && v + xs > x1 + 1e-9 ? ' ' + g.xUnit : ''), X(v), py + ph + 22, 18, t.dim, { align: 'center' });
    if (g.yUnit) cv.text(g.yUnit, px - 10, py - 4, 16, t.dim, { align: 'right', font: 'bold' });
    for (const m of g.marks || []) {
        const c = col(t, m.color, t.warn), my = Math.round(Y(m.y));
        for (let a = px; a < px + pw; a += 14) cv.fillRect(a, my, Math.min(8, px + pw - a), 2, withAlpha(c, 0.6));
        // (a label right under another mark's: below its own line)
        const under = (g.marks || []).some((o) => o !== m && o.label && Y(o.y) < my && my - Y(o.y) < 19) && my + 20 < py + ph;
        if (m.label) cv.text(m.label, px + pw - 4, under ? my + 18 : my - 7, 17, c, { align: 'right' });
    }
    const any = lines.length > 0;
    cv.clip(px, py - 4, pw, ph + 8);
    for (const q of lines) {
        const s = q.s, pts = q.pts, c = q.c;
        if (s.dash) {
            for (let i = 1; i < pts.length; i++) {
                const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
                cv.line(ax, ay, ax + (bx - ax) * 0.5, ay + (by - ay) * 0.5, s.width || 2, c);
            }
        } else cv.polyline(pts, s.width || 3, c);
        const e = pts[pts.length - 1];
        if (!s.dash && s.end !== false && e[0] < px + pw - 5) { K.glow(cv, e[0], e[1], 24, c, 0.6); cv.circle(e[0], e[1], 5, '#ffffff'); }
    }
    cv.noclip();
    if (!any && g.empty) cv.text(g.empty, px + pw / 2, py + ph / 2, 22, t.dim, { align: 'center' });
    return { X, Y, px, py, pw, ph };
}

/**
 * Table: cols = [{ label, w, align, color, font, size }], rows = [[cell, ...], ...] where a cell
 * is text or { text, color }. g = { rowH (40), headerSize (16), size (24), empty, stripe, middle }.
 * A row's text sits at 0.68 of its height (level with the kit's 40 px rows); with middle, in its
 * middle, for taller rows.
 */
function table(cv, t, x, y, w, cols, rows, g) {
    g = g || {};
    K.use(t.id);
    const rh = g.rowH || 40, hs = g.headerSize || 16, sz = g.size || 24;
    let cx = x;
    const xs = cols.map((c) => { const at = cx; cx += c.w; return at; });
    cols.forEach((c, i) => {
        const al = c.align || 'left', tx = al === 'right' ? xs[i] + c.w - 8 : al === 'center' ? xs[i] + c.w / 2 : xs[i];
        cv.text(labelName(c.label || ''), tx, y + hs, hs, t.dim, Object.assign({ align: al }, LABEL));
    });
    const top = y + hs + 14;
    if (!rows.length && g.empty) { cv.text(g.empty, x, top + rh * 0.8, 24, t.dim); return; }
    rows.forEach((r, k) => {
        const ry = top + k * rh;
        if (g.stripe !== false) K.hair(cv, x, ry + rh - 1, w, 0.16);
        cols.forEach((c, i) => {
            const cell = r[i];
            if (cell == null) return;
            const txt = typeof cell === 'object' ? cell.text : cell, cc = typeof cell === 'object' && cell.color ? col(t, cell.color, t.text) : col(t, c.color, t.text);
            const al = c.align || 'left', tx = al === 'right' ? xs[i] + c.w - 8 : al === 'center' ? xs[i] + c.w / 2 : xs[i];
            cv.text(String(txt), tx, ry + (g.middle ? rh / 2 + (c.size || sz) * 0.36 : rh * 0.68), c.size || sz, cc, { align: al, font: (typeof cell === 'object' && cell.font) || c.font || 'label' });
        });
    });
}

/** Status label over a line in its colour: g = { color, filled (alpha), size, spacing }. Returns its width. */
function pill(cv, t, x, y, w, h, text, g) {
    g = g || {};
    const c = col(t, g.color, t.accent), z = g.size || 20, lh = Math.max(2, Math.round(h * 0.06));
    cv.fillRect(x, y, w, h, withAlpha(c, g.filled == null ? 0.07 : g.filled * 0.35));
    cv.fillRect(x, y + h - lh, w, lh, withAlpha(c, 0.75));
    cv.text(nameCase(text), x + w / 2, y + h / 2 + z * 0.36, z, g.textColor ? col(t, g.textColor, t.text) : c, { align: 'center', font: 'bold', spacing: g.spacing == null ? 0.3 : g.spacing });
    return w;
}

/* ---------------- tyres / g-meter ---------------- */
/** Top-down tyre map: four tyres coloured by temperature or pressure. */
function tyres(cv, t, x, y, w, h, g) {
    panel(cv, t, x, y, w, h, g.label || 'Tyres');
    const cx = x + w / 2, top = y + 64, bh = h - 90;
    const bw = Math.min(w * 0.28, bh * 0.45);
    cv.strokeRoundRect(cx - bw / 2, top + 6, bw, bh - 12, bw * 0.35, 3, t.tick);
    cv.fillRect(cx - bw / 2 + 10, top + bh * 0.3, bw - 20, 3, withAlpha(t.tick, 0.6));
    const tw = bw * 0.28, th = bh * 0.26;
    const spots = [['fl', -1, 0.12], ['fr', 1, 0.12], ['rl', -1, 0.62], ['rr', 1, 0.62]];
    for (const [k, side, fy] of spots) {
        const val = g[k];
        let c = t.track;
        if (isNum(val)) {
            c = g.coldBelow != null && val < g.coldBelow ? t.cold
                : g.hotAbove != null && val > g.hotAbove ? t.crit
                : g.warnAbove != null && val > g.warnAbove ? t.warn : t.accent;
        }
        const tx = side < 0 ? cx - bw / 2 - tw - 6 : cx + bw / 2 + 6, ty = top + bh * fy;
        cv.roundRect(tx, ty, tw, th, 6, c);
        const lx = side < 0 ? tx - 14 : tx + tw + 14, al = side < 0 ? 'right' : 'left';
        if (g.pressure) {
            const tv = fmt(val, g.decimals) + (isNum(val) && g.unit ? g.unit : '');
            cv.text(tv, lx, ty + th * 0.42, 34, isNum(val) ? t.text : t.dim, { align: al, font: 'num' });
            const pv = g.pressure[k], tgt = g.pressure.target ? g.pressure.target[k] : null;
            let pc = isNum(pv) ? t.text : t.dim;
            if (isNum(pv) && isNum(tgt) && tgt > 0) { const r = pv / tgt; pc = r < 0.85 ? t.crit : r < 0.93 ? t.warn : r > 1.15 ? t.warn : t.ok; }
            cv.text(fmt(pv, g.pressure.decimals == null ? 1 : g.pressure.decimals), lx, ty + th * 0.42 + 40, 34, pc, { align: al, font: 'num' });
            cv.text(g.pressure.unit || 'bar', lx, ty + th * 0.42 + 64, 22, t.dim, { align: al });
        } else {
            cv.text(fmt(val, g.decimals), lx, ty + th / 2 + 6, 40, isNum(val) ? t.text : t.dim, { align: al, font: 'num' });
            if (g.unit) cv.text(g.unit, lx, ty + th / 2 + 34, 22, t.dim, { align: al });
        }
    }
}

/**
 * Friction circle: lateral (x) / longitudinal (y) acceleration in g, with a fading trail.
 * g = { lat, long, trail: [[lat,long],...], max }. The dot glides (smoothing).
 */
function gmeter(cv, t, cx, cy, r, g) {
    const max = g.max || 1.5;
    const flip = !!g.flipLong;                  // brake on top, accel at the bottom (issue #72)
    const key = ['gmeter', r, max, t.name, flip].join('|'), S = Math.ceil(r + 4);
    cv.blit(layer(key, 2 * S + 80, 2 * S, (c) => {
        const x = S, y = S;
        for (let ring_ = 0.5; ring_ <= max + 1e-6; ring_ += 0.5) {
            const rr = (ring_ / max) * r;
            c.arc(x, y, rr - 1, rr + 1, 0, 360, withAlpha('#ffffff', ring_ % 1 === 0 ? 0.3 : 0.14));
            c.text(ring_.toFixed(1), x + rr * 0.7071 + 6, y - rr * 0.7071 - 4, 22, t.dim);
        }
        c.line(x - r, y, x + r, y, 1, withAlpha('#ffffff', 0.16));
        c.line(x, y - r, x, y + r, 1, withAlpha('#ffffff', 0.16));
        c.text(flip ? 'Accel' : 'Brake', x, y + r - 14, 22, t.dim, Object.assign({ align: 'center' }, LABEL));
        c.text(flip ? 'Brake' : 'Accel', x, y - r + 32, 22, t.dim, Object.assign({ align: 'center' }, LABEL));
    }, cv.textScale), Math.round(cx) - S, Math.round(cy) - S);
    const P = (lat, lon) => [cx + clamp(lat / max, -1.1, 1.1) * r, cy + (flip ? 1 : -1) * clamp(lon / max, -1.1, 1.1) * r];
    const tr = g.trail || [];
    tr.forEach((p, i) => {
        if (!isNum(p[0]) || !isNum(p[1])) return;
        const [x, y] = P(p[0], p[1]);
        cv.circle(x, y, 4, withAlpha(t.sel || t.accent, 0.06 + 0.5 * (i / tr.length)));
    });
    const lat = sm(g, 'gm-lat|' + cx + '|' + cy, g.lat), lon = sm(g, 'gm-lon|' + cx + '|' + cy, g.long);
    if (isNum(lat) && isNum(lon)) {
        const [x, y] = P(lat, lon);
        if (cv.picture) K.glow(cv, x, y, 60, t.sel || t.accent, 0.7); else cv.circle(x, y, 16, withAlpha(t.sel || t.accent, 0.3));
        cv.circle(x, y, 9, '#ffffff');
        const tot = Math.sqrt(g.lat * g.lat + g.long * g.long);
        cv.text(tot.toFixed(2) + ' g', cx, cy + r + 44, 40, t.text, { align: 'center', font: 'num' });
    } else {
        cv.text('-- g', cx, cy + r + 44, 40, t.dim, { align: 'center', font: 'num' });
    }
}

/* ---------------- frame / header / menu bar ---------------- */
/*
 * Page tabs. Pages draw their content from G.TOP to G.BOTTOM; badges = [{ text, color }].
 * On the full-screen layout (GPU renderer) the frame surface carries a `chrome` object: the
 * tabs go there and the display draws them in the header up in the HMI's title strip, so the
 * page content gets the whole screen below it. Otherwise a slim tab bar (BAR_H) along the top.
 * Each drawn tab is left in cv.tabRects ({ i, x, y, w, h }), so a touch on it can open that page.
 */
const BAR_H = 36, TOP = 44, BOTTOM = 512;
/**
 * Tab widths: each name's width plus `pad`, at least `min`; when that doesn't fit in `room` the
 * padding shrinks (down to `pad0`) and the minimum goes, so many tabs still show side by side.
 */
function tabWidths(cv, names, size, opt, min, pad, room, pad0) {
    const tw = names.map((n) => cv.textWidth(n, size, opt));
    const wide = tw.map((w) => Math.max(min, w + pad));
    if (wide.reduce((a, b) => a + b, 0) <= room) return wide;
    const p = Math.max(pad0, Math.min(pad, (room - tw.reduce((a, b) => a + b, 0)) / Math.max(1, names.length)));
    return tw.map((w) => w + p);
}
function frame(cv, t, tabs, sel, badges) {
    badges = (badges || []).filter(Boolean).map((b) => Object.assign({}, b, { text: nameCase(b.text) }));
    if (cv.chrome) { cv.chrome.tabs = { tabs: tabs || [], sel, badges }; return; }
    const W = cv.w, S = t.sel || t.accent;
    cv.fillRect(0, 0, W, BAR_H, t.bg);
    cv.fillRect(0, 0, W, BAR_H, withAlpha('#ffffff', 0.07));
    cv.fillRect(0, BAR_H - 1, W, 1, withAlpha('#ffffff', 0.18));
    const opt = Object.assign({ align: 'center' }, LABEL);
    const live = badges;
    const labels = (tabs || []).map((n) => labelText(n));
    const badgesW = live.reduce((a, b) => a + Math.max(24 * 3.5, cv.textWidth(b.text, 18, opt) + 24) + 24 * 0.4, 0);
    const widths = tabWidths(cv, labels, 22, opt, 150, 48, W - 32 - badgesW, 20);
    let x = 16;
    cv.tabRects = [];
    labels.forEach((label, i) => {
        const tw = widths[i], on = i === sel;
        cv.tabRects.push({ i, x, y: 0, w: tw, h: BAR_H });
        if (on) tabLit(cv, S, x, 0, tw, BAR_H, 32, 3, BAR_H - 7);
        cv.text(label, x + tw / 2, 25, 22, on ? t.text : t.dim, opt);
        if (i < tabs.length - 1) cv.fillRect(x + tw, 9, 1, BAR_H - 18, withAlpha('#ffffff', 0.12));
        x += tw;
    });
    badgeRow(cv, t, W - 16, 6, 24, 18, badges);
}

/** Badges right-aligned at xr (right edge), top y, height h, text size. Returns the left edge. */
function badgeRow(cv, t, xr, y, h, size, badges) {
    const opt = Object.assign({ align: 'center' }, LABEL);
    let bx = xr;
    badges.forEach((b) => {
        const bw = Math.max(h * 3.5, cv.textWidth(b.text, size, opt) + h), c = t[b.color] || b.color || t.warn;
        cv.roundRect(bx - bw, y, bw, h, Math.min(6, h * 0.2), withAlpha(c, 0.2));
        cv.text(b.text, bx - bw / 2, y + h / 2 + size * 0.36, size, c, opt);
        bx -= bw + h * 0.4;
    });
    return bx;
}

/**
 * Full-screen header in screen pixels (x, y, w, h): the app's name, its page tabs (selected
 * one lit, with an underline) and badges on the right. Tabs that don't fit drop the name.
 * flat: no sheen (plain t.bg).
 * compact: smaller text, badges right after the tabs and only as wide as that content, so the
 * HMI's own status strip (radio station, phone signal, icons) can show to the right of it.
 * Returns the x where the header's content ends.
 */
function header(cv, t, x, y, w, h, title, tabs, sel, badges, flat, compact) {
    if (compact) return headerCompact(cv, t, x, y, w, h, title, tabs, sel, badges);
    const S = t.sel || t.accent, opt = Object.assign({ align: 'center' }, LABEL);
    cv.fillRect(x, y, w, h, t.bg);
    // flat: plain, to match the HMI's own black strip next to it
    if (!flat) cv.gradientRect(x, y, w, h, [[0, withAlpha('#ffffff', 0.02)], [1, withAlpha('#ffffff', 0.08)]]);
    cv.fillRect(x, y + h - 2, w, 2, withAlpha('#ffffff', 0.22));
    const right = badgeRow(cv, t, x + w - 16, y + (h - 30) / 2, 30, 18, badges || []);
    const names = (tabs || []).map((n) => labelText(n));
    const tw = tabWidths(cv, names, 23, opt, 170, 64, right - x - 20, 24);
    const tabsW = tw.reduce((a, b) => a + b, 0);
    let tx = x + 20;
    const tsize = 38, titleW = title ? cv.textWidth(title, tsize) : 0;
    if (title && tx + titleW + 40 + tabsW <= right) {
        cv.text(title, tx, y + h / 2 + tsize * 0.36, tsize, t.text);
        tx += titleW + 40;
    }
    cv.tabRects = [];
    names.forEach((n, i) => {
        const on = i === sel, bw = tw[i];
        if (tx + bw > right) return;
        cv.tabRects.push({ i, x: tx, y, w: bw, h });
        if (on) tabLit(cv, S, tx, y, bw, h, 36, 4, y + h - 10);
        cv.text(n, tx + bw / 2, y + h / 2 + 8, 23, on ? t.text : t.dim, opt);
        if (i < names.length - 1) cv.fillRect(tx + bw, y + h * 0.28, 1, h * 0.44, withAlpha('#ffffff', 0.14));
        tx += bw;
    });
}

function headerCompact(cv, t, x, y, w, h, title, tabs, sel, badges) {
    const S = t.sel || t.accent, opt = Object.assign({ align: 'center' }, LABEL);
    const bopt = opt;
    const names = (tabs || []).map((n) => labelText(n));
    const bh = 30, bsize = 17;
    const bws = (badges || []).map((b) => Math.max(bh * 3.5, cv.textWidth(b.text, bsize, bopt) + bh));
    const badgesW = bws.reduce((a, b) => a + b + bh * 0.4, 0);
    const tsize = 32, titleW = title ? cv.textWidth(title, tsize) : 0;
    const room = w - 20 - (badgesW ? badgesW + 12 : 0);
    const tw = tabWidths(cv, names, 21, opt, 132, 44, room - 20, 20);
    const tabsW = tw.reduce((a, b) => a + b, 0);
    // the tabs start 20 px in: the name shows only where every tab still fits after it (else the last tab, Settings, drops)
    const showTitle = title && 20 + titleW + 32 + tabsW <= room;
    // only as wide as the content: the rest of the strip stays the HMI's
    let end = x + 20 + (showTitle ? titleW + 32 : 0);
    names.forEach((n, i) => { if (end + tw[i] <= x + room) end += tw[i]; });
    end = Math.min(x + w, end + (badgesW ? 12 + badgesW : 0) + 16);
    cv.fillRect(x, y, end - x, h, t.bg);
    cv.fillRect(x, y + h - 2, end - x, 2, withAlpha('#ffffff', 0.22));
    let tx = x + 20;
    if (showTitle) {
        cv.text(title, tx, y + h / 2 + tsize * 0.36, tsize, t.text);
        tx += titleW + 32;
    }
    cv.tabRects = [];
    names.forEach((n, i) => {
        const on = i === sel, bw = tw[i];
        if (tx + bw > x + room) return;
        cv.tabRects.push({ i, x: tx, y, w: bw, h });
        if (on) tabLit(cv, S, tx, y, bw, h, 32, 3, y + h - 9);
        cv.text(n, tx + bw / 2, y + h / 2 + 7, 21, on ? t.text : t.dim, opt);
        if (i < names.length - 1) cv.fillRect(tx + bw, y + h * 0.3, 1, h * 0.4, withAlpha('#ffffff', 0.14));
        tx += bw;
    });
    if (badgesW) badgeRow(cv, t, tx + 12 + badgesW, y + (h - bh) / 2, bh, bsize, badges);
    return end;
}

/**
 * Button bar: buttons = [{ label, x, w }] (x, w of each button), focus = index of the button
 * the iDrive controller is on (-1: none), flash = index of a just-pressed one.
 * variant: 'slim' (the full-screen layout's bar, any height, e.g. 48) or 'standard' (120).
 */
function menuBar(cv, t, x, y, w, h, buttons, focus, variant, flash) {
    const std = variant === 'standard', u = h / (std ? 120 : 48);
    const sel = t.sel || t.accent;
    cv.fillRect(x, y, w, h, t.bg);
    cv.gradientRect(x, y, w, h, [[0, withAlpha('#ffffff', 0.09)], [1, withAlpha('#ffffff', 0.03)]]);
    cv.fillRect(x, y, w, Math.max(1, 2 * u), withAlpha('#ffffff', 0.2));
    const size = (std ? 30 : 22) * u;
    buttons.forEach((b, i) => {
        const on = i === focus, hit = i === flash;
        if (on || hit) {
            cv.gradientRect(b.x, y, b.w, h, [[0, withAlpha(sel, hit ? 0.5 : 0.08)], [1, withAlpha(sel, hit ? 0.7 : 0.4)]]);
            cv.fillRect(b.x, y + h - 4 * u, b.w, 4 * u, sel);
        }
        const label = std ? String(b.label) : labelText(b.label);
        cv.text(label, b.x + b.w / 2, y + h / 2 + size * 0.36, size, on || hit ? t.selText || '#ffffff' : std ? t.text : t.dim,
            { align: 'center', font: std ? 'label' : 'bold', spacing: std ? 0 : 0.3 * u });
        if (i < buttons.length - 1) cv.fillRect(b.x + b.w, y + h * 0.25, Math.max(1, u), h * 0.5, withAlpha('#ffffff', 0.13));
    });
}

/**
 * A button on the page: a rounded box with its label, pressed by a tap or the controller (cv.target). Drawn
 * only where the kit runs the screen (display.js: the app's bar button then leaves the bar, hideButton).
 * opts: { key (default: the label), color (a warning colour, for resets), primary (lit from below in the theme's
 * colour), busy (drawn dimmed, nothing to press), confirm (a reset: the first press asks, Confirm pressed
 * within 5 s runs it), round (a pill), glyph ('minus', 'plus', 'up', 'down', 'left', 'right', 'centre':
 * drawn in place of the label) }.
 * Returns the button's width.
 */
const armed = new Map();                // confirm buttons pressed once: key -> when
let onArmed = null;
/** fn() when a confirm button is armed or runs out (display.js: the app draws its next frame). */
function onConfirm(fn) { onArmed = fn; }
/** Text readable on colour c: black on a light one (Ice White, Night Amber), else white. */
function onColour(c) {
    const n = parseInt(String(c).slice(1, 7), 16);
    const l = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] > 0.35 ? '#000000' : '#ffffff';
}
const SIGNS = { '-': 'minus', '+': 'plus', '<': 'left', '>': 'right', '^': 'up', v: 'down' };
/** A pressed button, chip or choice lights up this long (pressed: key -> when). */
const PRESS_MS = 180, pressed = new Map();
function pressing(key, run) {
    return () => {
        pressed.set(key, Date.now());
        if (onArmed) { onArmed(); setTimeout(onArmed, PRESS_MS + 20); }
        return run();
    };
}
const lit = (key) => pressed.has(key) && Date.now() - pressed.get(key) < PRESS_MS;
function button(cv, t, x, y, w, h, label, run, opts) {
    let o = opts || {};
    if (!cv.own) return 0;              // elsewhere the HMI's bar has the button
    if (o.confirm && run) {
        const key = o.key || label, act = run, live = () => armed.has(key) && Date.now() - armed.get(key) < 5000;
        if (live()) { label = 'Confirm'; o = Object.assign({}, o, { color: t.crit, primary: true, glyph: null }); }
        run = () => {
            if (live()) { armed.delete(key); if (onArmed) onArmed(); return act(); }
            armed.set(key, Date.now());
            if (onArmed) { onArmed(); setTimeout(onArmed, 5050); }
            return null;
        };
    }
    // a one-character label of a sign or an arrow is drawn as its glyph
    if (!o.glyph && SIGNS[label]) o = Object.assign({}, o, { glyph: SIGNS[label] });
    K.use(t.id);
    const text = labelText(label), opt = Object.assign({ align: 'center' }, LABEL), press = lit(o.key || label);
    let size = Math.min(25, h * 0.46);
    if (!w) w = Math.max(h * 2.4, cv.textWidth(text, size, opt) + h * 0.9);
    while (size > 14 && cv.textWidth(text, size, opt) > w - 10) size -= 0.5;
    // a word over a line of light; primary: in the theme's colour (or o.color), glowing
    const main = o.primary && !o.busy, own = o.color && o.color !== (t.sel || t.accent);
    if (main && own) { cv.fillRect(x, y, w, h, withAlpha(o.color, 0.12)); cv.fillRect(x, y + h - 3, w, 3, withAlpha(o.color, 0.9)); }
    else {
        K.ramp(cv, x, y, w, h, main ? K.R.red : K.R.pale, main ? 0.34 : press ? 0.3 : 0.09);
        K.ramp(cv, x, y + h - 3, w, 3, main ? K.R.redLine : K.R.pale, main ? 0.95 : o.busy ? 0.16 : 0.42);
    }
    if (main) K.glow(cv, x + w / 2, y + h, w * 0.42, own ? o.color : K.C.glow, 0.2);
    if (press && main) K.ramp(cv, x, y, w, h, K.R.pale, 0.25);
    const fg = o.busy ? withAlpha(t.dim, 0.6) : main ? '#ffffff' : o.color || '#d5dde8';
    if (o.glyph) glyph(cv, o.glyph, x + w / 2, y + h / 2, Math.min(13, h * 0.2), fg);
    else cv.text(text, x + w / 2, y + h / 2 + size * 0.34, size, fg, opt);
    if (!o.busy && run) cv.target(x, y, w, h, pressing(o.key || label, run), o.key || label, 0, 'line');
    return w;
}
/**
 * The arrows of a list longer than its page, right end at xr: "6-10 / 40", up, down, a page a press. top: the first row shown,
 * per: the rows that fit, set(top) moves it. Nothing where all rows fit. Returns the width taken.
 */
function pager(cv, t, xr, y, top, per, total, set) {
    if (total <= per) return 0;
    const last = Math.max(0, total - per), move = (d) => () => set(clamp(top + d * per, 0, last)), own = cv.own;
    if (own) { button(cv, t, xr - 52, y, 52, 46, '', move(1), { key: 'list-down', glyph: 'down', busy: top >= last }); button(cv, t, xr - 110, y, 52, 46, '', move(-1), { key: 'list-up', glyph: 'up', busy: top <= 0 }); }
    const w = cv.text((top + 1) + '-' + Math.min(total, top + per) + ' / ' + total, xr - (own ? 126 : 0), y + 32, 22, t.dim, { align: 'right' });
    return w + (own ? 126 : 0);
}
/** A button's glyph, centred at cx, cy, s px from the centre to its tips. */
function glyph(cv, g, cx, cy, s, c) {
    const lw = Math.max(2, s * 0.32);
    if (g === 'minus' || g === 'plus') {
        cv.line(cx - s, cy, cx + s, cy, lw, c);
        if (g === 'plus') cv.line(cx, cy - s, cx, cy + s, lw, c);
    } else if (g === 'centre') cv.arc(cx, cy, s * 0.55, s * 0.55 + lw, 0, 360, c);
    else {
        const d = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[g] || [0, -1], [dx, dy] = d, px = -dy, py = dx;
        cv.line(cx - dx * s, cy - dy * s, cx + dx * s, cy + dy * s, lw, c);
        cv.polyline([[cx + dx * s - (dx - px) * s * 0.6, cy + dy * s - (dy - py) * s * 0.6], [cx + dx * s, cy + dy * s],
            [cx + dx * s - (dx + px) * s * 0.6, cy + dy * s - (dy + py) * s * 0.6]], lw, c);
    }
}

/**
 * A row of choices in one box, the chosen one lit from below with a line under it: items = [{ label, run, on, busy, key }]. Drawn where
 * G.button is. Returns the width.
 */
function segment(cv, t, x, y, w, h, items) {
    if (!cv.own) return 0;
    K.use(t.id);
    const iw = w / Math.max(1, items.length), opt = Object.assign({ align: 'center' }, LABEL), size = Math.min(23, Math.max(18, h * 0.5));
    items.forEach((it, i) => {
        const ix = x + i * iw, a = it.busy ? 0.45 : 1, press = lit(it.key || it.label);
        if (it.on) {
            K.ramp(cv, ix, y, iw, h, K.R.red, 0.34 * a); K.ramp(cv, ix, y + h - 3, iw, 3, K.R.redLine, 0.95 * a);
            if (!it.busy) K.glow(cv, ix + iw / 2, y + h, iw * 0.3, K.C.glow, 0.2);
        } else {
            K.ramp(cv, ix, y + h - 2, iw, 2, K.R.pale, press ? 0.6 : 0.2);
        }
        cv.text(fit(cv, labelText(it.label), size, iw - 12, opt), ix + iw / 2, y + h / 2 + size * 0.36, size, K.white((it.on ? 1 : press ? 0.9 : 0.62) * a), opt);
        if (!it.busy && it.run) cv.target(ix, y, iw, h, pressing(it.key || it.label, it.run), it.key || it.label, 0, 'line');
    });
    return w;
}

/**
 * One of a list to pick: label on the left, on the right a ring, or while picked a sweep of the theme's
 * colour with a mark at its left and the ring filled with its place n (a number, or true for a dot).
 * Drawn where G.button is. opts: { key, busy, maxSize (the label's largest size, 19 unless given) }.
 */
function chip(cv, t, x, y, w, h, label, n, run, opts) {
    const o = opts || {};
    if (!cv.own) return 0;
    K.use(t.id);
    const on = !!n, a = o.busy ? 0.45 : 1, cy = y + h / 2, opt = LABEL, room = w - 62, txt = labelText(label);
    if (on) picked(cv, t, x, y, w, h, 0, o.busy);
    else K.hair(cv, x + 10, y + h - 1, w - 16, 0.2 * a);
    if (lit(o.key || label)) K.ramp(cv, x, y, w, h, K.R.pale, 0.2);
    // a long name a little smaller before it is cut
    let size = Math.min(o.maxSize || 21, h * 0.46);
    while (size > 14 && cv.textWidth(txt, size, opt) > room) size -= 0.5;
    cv.text(fit(cv, txt, size, room, opt), x + 18, cy + size * 0.36, size, K.white((on ? 1 : 0.74) * a), opt);
    if (on && n === true) K.tick(cv, x + w - 24, cy, 8, K.white(a));
    else if (on) cv.text(String(n), x + w - 24, cy + size * 0.36, size, K.white(a), { align: 'center', font: 'bold' });
    if (!o.busy && run) cv.target(x, y, w, h, pressing(o.key || label, run), o.key || label, 0, 'line');
    return w;
}
/** A picked row of a list: a sweep of the theme's colour from the left, an edge, a glowing mark at its left (dimmed: busy). */
function picked(cv, t, x, y, w, h, r, busy) {
    K.use(t.id);
    K.blade(cv, x, y + 1, w, h - 2, busy ? 0.4 : 1, 0);
}
/** s cut to w px at size (with an ellipsis). */
function fit(cv, s, size, w, opt) {
    if (cv.textWidth(s, size, opt) <= w) return s;
    let n = s.length;
    while (n > 1 && cv.textWidth(s.slice(0, n) + '…', size, opt) > w) n--;
    return s.slice(0, n) + '…';
}

/** Accent stripes (M-style) under a header. */
function stripes(cv, t, x, y, w) {
    const s = t.stripes || [t.accent];
    const sw = w / s.length;
    s.forEach((c, i) => cv.roundRect(x + i * sw, y, sw - (i < s.length - 1 ? 4 : 0), 4, 2, c));
}

module.exports = {
    BAR_H, TOP, BOTTOM, page, pageBottom, MARGIN, toMargin, frame, header, layer, onLayerDrop, panel, segBar, radial, needle, ring, bar, dial, item, meter, fact, edge, fade, hue, slider, spark, stat, readout,
    shiftLights, gear, chart, table, pill, tyres, gmeter, menuBar, stripes, button, pager, segment, chip, nameCase, picked, halo, glyph, onColour, onConfirm, smooth, hold, niceStep,
    fmt, isNum, clamp, mix, zoneColor, withAlpha, ramp,
};
