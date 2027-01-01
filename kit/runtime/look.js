'use strict';
/**
 * look.js - how Engine Config and Fault Scanner draw: a dark room, choices and lists as open rows. The chosen row is a
 * blade of light in the theme's colour, a button a word over a line of light, a tile a corner of light; nothing is a
 * filled box. Works on the kit's recorder (record.js); a plain Canvas gets the same without pictures and light.
 *
 * The colours of the blade, the buttons and the room follow the colour theme (themes.js); what a colour means does not:
 * red a fault, orange a warning, green all right. stage() starts a page and takes the theme.
 *
 * Text is translated unless a function is told it is a name or a value (lit).
 */
const { makePicture } = require('./record');
const { rgba } = require('./canvas');
const { t: translate } = require('./i18n');

const W = 1600, H = 520;
const RED = '#ff4a50', DIM = '#98a3b1', SOFT = '#c3ccd8', GREEN = '#3ddc84', ORANGE = '#ffb43a', BLUE = '#59a8ff', WHITE = '#ffffff';

const cl = (v, a, b) => Math.max(a == null ? 0 : a, Math.min(b == null ? 1 : b, v));
const lerp = (a, b, p) => a + (b - a) * p;
const ease = (p) => { p = cl(p); return p * p * (3 - 2 * p); };
const hx = (n) => (n < 16 ? '0' : '') + Math.round(n).toString(16);
const hex = (rgb, a) => '#' + rgb.map((v) => hx(cl(v, 0, 255))).join('') + (a == null ? '' : hx(cl(a) * 255));
const white = (a) => hex([255, 255, 255], a);

/** a template from the catalogue with its figures: fill('Map {n} active', { n: 2 }) */
const fill = (s, o) => Object.keys(o).reduce((x, k) => x.replace('{' + k + '}', o[k]), translate(s));
/** 'Map 3 · accepted by the DME': the line as a whole, or piece by piece, from the catalogue */
function pieces(s) {
    s = String(s);
    const whole = translate(s);
    return whole !== s ? whole : s.split(' · ').map((p) => translate(p)).join(' · ');
}

/* ------------------------------------------------------------------ light -- */
// horizontal ramps; few and fixed (the renderer keeps them by their stops), their strength is cv.alpha()
const N = 12;
const out = (rgb, p) => Array.from({ length: N + 1 }, (_, i) => hex(rgb, Math.pow(1 - i / N, p)));                       // fading out to the right
const both = (rgb, p) => Array.from({ length: N + 1 }, (_, i) => hex(rgb, Math.pow(Math.sin(i / N * Math.PI), p)));      // to both ends
/**
 * The colour themes: rgb the accent, blade and pale the light of a blade and its edge, line the line under a main
 * button, burb a row of bars from the first to the last, room the light in the room. C is the one in use.
 */
const THEMES = {
    m_tricolour: { rgb: [240, 43, 48], blade: [208, 24, 34], line: [255, 58, 62], pale: [255, 120, 120], burb: [[255, 150, 50], [255, 34, 40]], room: [26, 34, 46] },
    m_red: { rgb: [225, 0, 26], blade: [176, 0, 20], line: [235, 0, 28], pale: [255, 90, 95], burb: [[255, 120, 110], [225, 0, 26]], room: [42, 22, 27] },
    ice: { rgb: [205, 220, 240], blade: [118, 138, 166], line: [233, 242, 255], pale: [255, 255, 255], burb: [[130, 150, 178], [240, 247, 255]], room: [34, 37, 42] },
    amber: { rgb: [255, 157, 0], blade: [196, 104, 0], line: [255, 157, 0], pale: [255, 206, 120], burb: [[255, 214, 120], [255, 120, 0]], room: [42, 33, 20] },
};
const R = { hair: out([190, 205, 228], 0.9), tile: out([120, 145, 185], 1.1), pale: both([170, 190, 220], 0.6) }, C = {};
function use(id) {
    const q = THEMES[id] || THEMES.m_tricolour;
    if (C.q === q) return;
    const lit = (k) => q.line.map((v) => lerp(v, 255, k));
    Object.assign(C, { q, rgb: q.rgb, burb: q.burb, room: q.room, accent: hex(q.rgb), line: hex(lit(0.12)), glow: hex(q.line), bar: lit(0.25), core: lit(0.86), under: hex(q.rgb, 0.16) });
    Object.assign(R, q.ramps || (q.ramps = { blade: out(q.blade, 1.25), edge: out(q.pale, 1.1), red: both(q.blade, 0.6), redLine: both(q.line, 0.6) }));
}
use();

function ramp(cv, x, y, w, h, stops, a) {
    if (!(a > 0.004) || !cv.rampRect) return;
    if (cv.alpha) cv.alpha(cl(a));
    cv.rampRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h), 0, stops);
    if (cv.alpha) cv.alpha(1);
}
const hair = (cv, x, y, w, a) => ramp(cv, x, y, w, 1, R.hair, a);

const made = new Map();     // the drawn pictures, kept
/** a round light of a colour, soft to its edge, that only adds; near colours share one (a colour that runs along a scale makes few) */
function glowPic(colour) {
    const c = rgba(colour).slice(0, 3).map((v) => Math.min(255, Math.round(v / 36.5) * 36.5)), key = 'glow:' + c;
    let p = made.get(key);
    if (!p) {
        const N = 64;
        p = makePicture(N, N, () => {
            const d = new Uint8Array(N * N * 4);
            for (let j = 0, o = 0; j < N; j++) for (let i = 0; i < N; i++, o += 4) {
                const e = (Math.pow(i + 0.5 - N / 2, 2) + Math.pow(j + 0.5 - N / 2, 2)) / (N * N / 4), f = e < 1 ? (1 - e) * (1 - e) : 0;
                d[o] = c[0] * f; d[o + 1] = c[1] * f; d[o + 2] = c[2] * f;
            }
            return d;
        });
        made.set(key, p);
    }
    return p;
}

/** the room: a soft light at the right and one on the floor, with a grain so the dark has no steps; solid */
function room(c) {
    const key = 'room:' + c;
    let p = made.get(key);
    if (!p) {
        const W = 800, H = 260;
        p = makePicture(W, H, () => {
            const d = new Uint8Array(W * H * 4);
            let s = 7;
            for (let j = 0, o = 0; j < H; j++) for (let i = 0; i < W; i++, o += 4) {
                s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
                const n = s / 0x7fffffff, x = i * 2, y = j * 2, a = (x - 1100) / 560, b = (y - 215) / 250, u = (x - 1100) / 620, v = (y - 420) / 75;
                const m = Math.exp(-(a * a + b * b) * 1.5) * (y < 330 ? 1 : Math.max(0, 1 - (y - 330) / 70)), q = Math.min(1, Math.max(0, (y - 330) / 40)), f = Math.exp(-(u * u + v * v) * 1.4) * q * q * (3 - 2 * q);
                d[o] = 7 + m * c[0] + f * c[0] * 0.92 + n; d[o + 1] = 9 + m * c[1] + f * c[1] * 0.82 + n; d[o + 2] = 13 + m * c[2] + f * c[2] * 0.76 + n; d[o + 3] = 255;
            }
            return d;
        });
        made.set(key, p);
    }
    return p;
}

function pic(cv, p, x, y, w, h, a) {
    if (!p || !cv.picture || !(a > 0.004)) return;
    if (a < 1) cv.alpha(a);
    cv.picture(p, x, y, w, h);
    if (a < 1) cv.alpha(1);
}
/** a soft round light: colour, strength 0..1 */
const glow = (cv, x, y, r, colour, a) => { if (cv.picture && a > 0.004) pic(cv, glowPic(colour), x - r, y - r, 2 * r, 2 * r, cl(a)); };

/** the room, over the whole width and past the page's ends (the screen shows a little more than the page) */
function stage(cv, t) {
    use(t && t.id);
    cv.clear(t.bg);
    if (!cv.picture) return;
    cv.fillRect(0, -80, W, H + 160, '#07090d');
    cv.picture(room(C.room), 0, 0, W, H);
}

/* ------------------------------------------------------------------- text -- */
/** text at y (baseline), smaller where it would be wider than max (cut: the same size, cut short); o: align, bold, lit (a name or value, not translated) */
function text(cv, s, x, y, size, colour, o) {
    o = o || {};
    const q = { font: o.bold ? 'bold' : 'label', literal: true, align: o.align || 'left' };
    s = o.lit ? String(s) : pieces(s);
    if (o.max) {
        const w = cv.textWidth(s, size, q);
        if (w > o.max && !o.cut) size = Math.max(Math.min(size, 17), size * o.max / w);
        while (s.length > 2 && cv.textWidth(s, size, q) > o.max + 1) s = s.slice(0, -2) + '…';
    }
    return cv.text(s, x, y, size, colour, q) || 0;
}
function tick(cv, x, y, s, colour, w) { cv.polyline([[x - s, y], [x - s * 0.25, y + s * 0.7], [x + s, y - s * 0.7]], w || 4, colour); }
function cross(cv, x, y, s, colour, w) { cv.line(x - s, y - s, x + s, y + s, w || 3.4, colour); cv.line(x + s, y - s, x - s, y + s, w || 3.4, colour); }
function spin(cv, x, y, r, s, colour) { const a = (s * 420) % 360; cv.arc(x, y, r - 1.8, r + 1.8, a - 360, a - 110, colour); }

/* --------------------------------------------------------------- controls -- */
/** a word over a line of light; o: main (red), busy (not pressable), glyph (drawn instead of the word) */
function button(cv, G, x, y, w, h, label, run, key, o) {
    o = o || {};
    const main = o.main && !o.busy;
    ramp(cv, x, y, w, h, main ? R.red : R.pale, main ? 0.3 : 0.09);
    ramp(cv, x, y + h - 3, w, 3, main ? R.redLine : R.pale, main ? 0.95 : 0.38);
    if (main) glow(cv, x + w / 2, y + h, w * 0.42, C.glow, 0.2);
    const c = o.busy ? DIM : main ? WHITE : '#d5dde8';
    if (o.glyph) G.glyph(cv, o.glyph, x + w / 2, y + h / 2, 11, c);
    else text(cv, label, x + w / 2, y + h / 2 + 8, 25, c, { align: 'center', bold: true, max: w - 12 });
    if (!o.busy && run) cv.target(x, y, w, h, run, key, 0, 'line');
}

/** a row of light: the chosen one. show 0..1 (fading in), flash 0..1 (brighter for a moment) */
function blade(cv, x, y, w, h, show, flash) {
    const s = show == null ? 1 : show, f = flash || 0;
    ramp(cv, x, y, w, h, R.blade, (0.8 + 0.2 * f) * s);
    ramp(cv, x, y, w * 0.8, 1, R.edge, 0.55 * s); ramp(cv, x, y + h - 1, w * 0.8, 1, R.edge, 0.3 * s);
    glow(cv, x + 2, y + h / 2, h * 0.95, C.glow, (0.34 + 0.5 * f) * s);
    cv.roundRect(x - 1, y, 6, h, 3, hex(C.bar, s)); cv.roundRect(x + 1, y + 4, 2, h - 8, 1, hex(C.core, s));
}

/**
 * The choices as open rows. items: [{ k, n (a number in front), a (the name), lit, b (what it adds), run }]; pos: where
 * the blade is (it slides), show 0..1 (0: none is chosen or known), send: the row a command is on its way for.
 */
function rows(cv, items, x, y, w, h, o) {
    const n = items.length, rh = h / n, z = rh > 80 ? 40 : rh > 66 ? 36 : 31, pos = o.pos, show = o.show;
    for (let i = 1; i < n; i++) hair(cv, x + 22, y + i * rh, w - 60, 0.17 * (1 - show * cl(1.2 - Math.min(Math.abs(pos - i), Math.abs(pos - i + 1)) * 1.6)));
    if (show > 0.01) blade(cv, x, y + pos * rh + 4, w, rh - 8, show, o.flash);
    items.forEach((m, i) => {
        const cy = y + (i + 0.5) * rh, on = cl(1 - Math.abs(pos - i) * 1.6) * show, s = Math.round(z * (1 + 0.1 * on));
        let tx = x + 30 + 8 * on;
        if (m.n != null) { text(cv, m.n, tx + 10, cy + s * 0.35, s, white(on > 0.5 ? 0.62 : 0.34), { align: 'center', lit: true }); tx += 52; }
        const room = x + w - tx - 60;
        const q = { font: 'bold', literal: true }, name = m.lit ? m.a : pieces(m.a);
        text(cv, name, tx, cy + s * 0.35, s, white(m.run ? 0.7 + 0.3 * on : 0.45 + 0.55 * on), { bold: true, lit: true, max: room });
        let e = tx + Math.min(room, cv.textWidth(name, s, q) || 0) + 20;
        if (m.b && x + w - e > 90) {
            const b = m.blit ? m.b : pieces(m.b), left = x + w - e - 40;
            text(cv, b, e, cy + s * 0.35, 25, on > 0.5 ? white(0.85) : DIM, { lit: true, max: left });
            e += Math.min(left, cv.textWidth(b, 25, { font: 'label', literal: true }) || 0) + 22;
        }
        if (o.send === i) spin(cv, e + 14, cy, 11, o.s, WHITE);
        else if (on > 0.95 && o.send == null && !o.untold) tick(cv, e + 14, cy, 10, WHITE);
        if (m.run) cv.target(x, cy - rh / 2 + 2, w, rh - 4, m.run, m.k, 0, 'line');
    });
}

function tile(cv, x, y, w, h) {
    ramp(cv, x, y, w, h, R.tile, 0.1); ramp(cv, x, y, w, 1, R.hair, 0.42);
    cv.roundRect(x, y, 2, h, 1, hex([200, 215, 240], 0.34));
}

/** the line that says what the DME did. type: busy | go | warn | dim; more: a smaller line under it */
function says(cv, x, y, s, line, type, max, more) {
    if (!line) return;
    if (type === 'busy') spin(cv, x + 12, y - 8, 10, s, WHITE);
    else if (type === 'go') tick(cv, x + 12, y - 8, 9, GREEN);
    else if (type === 'warn') { cv.arc(x + 12, y - 8, 9, 11.5, 0, 360, ORANGE); cv.fillRect(x + 11, y - 14, 3, 7, ORANGE); cv.fillRect(x + 11, y - 5, 3, 3, ORANGE); }
    else cv.circle(x + 12, y - 8, 4, DIM);
    text(cv, line, x + 36, y, 25, type === 'go' ? '#8be8b4' : type === 'warn' ? ORANGE : SOFT, { lit: true, max: max - 36 });
    if (more) text(cv, more, x + 36, y + 26, 21, DIM, { max: max - 36 });
}

module.exports = { W, H, C, use, RED, DIM, SOFT, GREEN, ORANGE, BLUE, WHITE, R, cl, lerp, ease, hex, white, fill, pieces, ramp, hair, pic, glow, stage,
    text, tick, cross, spin, button, blade, rows, tile, says };
