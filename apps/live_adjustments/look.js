'use strict';
/**
 * look.js - how the app draws: a dark room with the car on the right, choices as open rows on the left. The chosen row
 * is a blade of red light, a button a word over a line of light, a tile a corner of light; nothing is a filled box.
 * Works on the kit's recorder (record.js); a plain Canvas gets the same without pictures and light.
 *
 * Text is translated unless a function is told it is a name or a value (lit).
 */
const PICS = require('./pics');
const { t: translate } = require('./kit/i18n');

const W = 1600, H = 520;
const RED = '#f02b30', DIM = '#98a3b1', SOFT = '#c3ccd8', GREEN = '#3ddc84', ORANGE = '#ffb43a', BLUE = '#59a8ff', WHITE = '#ffffff';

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
const R = {
    blade: out([208, 24, 34], 1.25), edge: out([255, 120, 120], 1.1), hair: out([190, 205, 228], 0.9), tile: out([120, 145, 185], 1.1),
    red: both([214, 30, 38], 0.6), redLine: both([255, 58, 62], 0.6), pale: both([170, 190, 220], 0.6),
};
function ramp(cv, x, y, w, h, stops, a) {
    if (!(a > 0.004) || !cv.rampRect) return;
    if (cv.alpha) cv.alpha(cl(a));
    cv.rampRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h), 0, stops);
    if (cv.alpha) cv.alpha(1);
}
const hair = (cv, x, y, w, a) => ramp(cv, x, y, w, 1, R.hair, a);
function pic(cv, p, x, y, w, h, a) {
    if (!p || !cv.picture || !(a > 0.004)) return;
    if (a < 1) cv.alpha(a);
    cv.picture(p, x, y, w, h);
    if (a < 1) cv.alpha(1);
}
/** a soft round light: colour, strength 0..1 */
const glow = (cv, x, y, r, colour, a) => { if (cv.picture && a > 0.004) pic(cv, PICS.glow(colour), x - r, y - r, 2 * r, 2 * r, cl(a)); };

/** the room, over the whole width and past the page's ends (the screen shows a little more than the page) */
function stage(cv, t) {
    cv.clear(t.bg);
    if (!cv.picture) return;
    cv.fillRect(0, -80, W, H + 160, '#07090d');
    cv.picture(PICS.stage(), 0, 0, W, H);
}

/* -------------------------------------------------------------------- car -- */
// where each view's box (1000 x 476) stands on the page, and its size
const AT = { map: [912, 112, 0.68], burb: [790, 44, 0.98], flap: [600, 40, 1], cool: [780, 44, 0.96], snd: [780, 60, 0.86], val: [780, 60, 0.92], xd: [742, 58, 0.9], top: [170, 96, 0.72] };
/** point i of a view, on the page */
function point(view, i) {
    const p = (PICS.points[view] || [])[i] || [0, 0], a = AT[view];
    return [a[0] + p[0] * a[2], a[1] + p[1] * a[2]];
}
function place(cv, view, p, a) {
    if (!p) return;
    const o = AT[view], s = o[2];
    pic(cv, p.pic, o[0] + p.x * s, o[1] + p.y * s, p.W * s, p.H * s, a == null ? 1 : a);
}
const car = (cv, view, colour) => { if (cv.picture) place(cv, view, PICS.car(view, colour)); };
const lamps = (cv, view, a) => { if (cv.picture) place(cv, view, PICS.get(view + '.lamp'), cl(a)); };

/** a band of light going over the car, p 0..1 from its left to its right */
function sweep(cv, view, colour, p) {
    if (!cv.picture || !(p > 0 && p < 1)) return;
    const c = PICS.shine(view, colour);
    if (!c) return;
    const o = AT[view], s = o[2], x = o[0] + c.x * s, y = o[1] + c.y * s, w = c.W * s, h = c.H * s;
    // slices on the screen's own pixels: they meet without a seam
    const sc = cv.textScale || 1, cut = (v) => Math.round(v * sc), cols = 57, sw = 4, y0 = cut(y), y1 = cut(y + h), mid = x - 140 + p * (w + 280);
    for (let i = 0; i < cols; i++) {
        const u = i - (cols - 1) / 2, x0 = cut(Math.max(x, mid + (u - 0.5) * sw)), x1 = cut(Math.min(x + w, mid + (u + 0.5) * sw));
        if (x1 <= x0) continue;
        cv.clip((x0 + 0.02) / sc, (y0 + 0.02) / sc, (x1 - x0 - 0.04) / sc, (y1 - y0 - 0.04) / sc);
        pic(cv, c.pic, x, y, w, h, Math.exp(-u * u / 200) * Math.sin(p * Math.PI) * 0.95);
    }
    cv.noclip();
}

const rnd = (a, b) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };
/** bursts of flame out of the four tips, all at the same moment; s = seconds, level 0..12: how often, how long */
function flames(cv, s, level) {
    const F = cv.picture && level > 0 && PICS.get('flame');
    if (!F) return;
    const rate = 1.6 + level * 0.3, k = Math.floor(s * rate), ph = (s * rate) % 1;
    if (rnd(k, 3) >= 0.45 + level * 0.05) return;
    const size = (0.3 + 0.062 * level) * (0.75 + 0.5 * rnd(k, 9)) / 1.044, z = AT.burb[2] * lerp(0.45, 1, cl(size / 1.25)) * 1.2;
    const fade = ph < 0.35 ? 1 : Math.pow(1 - (ph - 0.35) / 0.65, 1.4);
    // between two of the drawn moments of a burst: both, each its share
    let j = 0;
    while (j < F.ph.length - 2 && F.ph[j + 1] < ph) j++;
    const f = cl((ph - F.ph[j]) / (F.ph[j + 1] - F.ph[j])), C = F.cell[0], w = C * z, turn = k % 2;
    const [cx, cy] = point('burb', 8);
    glow(cv, cx, cy + 6, 230, '#ff6e1e', 0.24 * fade * Math.min(1, ph * 3.4));
    for (let i = 0; i < 4; i++) {
        const [tx, ty] = point('burb', i * 2), x = tx - F.tip[0] * z, y = ty - F.tip[1] * z;
        cv.clip(x, y, w, w);
        [[j, 1 - f], [j + 1, f]].forEach(([q, a]) => pic(cv, F.pic, x - q * w, y - (turn * 4 + i) * w, F.pic.w * z, F.pic.h * z, a * fade));
    }
    cv.noclip();
}

/** the valves in the two outer tips: open 0 (shut) .. 1; moving 0..1 lights their rings */
function valves(cv, open, moving) {
    const V = cv.picture && PICS.get('valve');
    if (V) {
        const o = AT.flap, s = o[2], C = V.cell, q = cl(open) * 24, i = Math.min(23, Math.floor(q)), f = q - i;
        V.at.forEach((p, t) => {
            const x = o[0] + p[0] * s, y = o[1] + p[1] * s;
            cv.clip(x, y, C * s, C * s);
            [[i, 1], [i + 1, f]].forEach(([k, a]) => { const n = k * 2 + t; pic(cv, V.pic, x - (n % 10) * C * s, y - Math.floor(n / 10) * C * s, V.pic.w * s, V.pic.h * s, a); });
        });
        cv.noclip();
    }
    [0, 3].forEach((k) => { const [x, y] = point('flap', k * 2); glow(cv, x, y, 80, '#ff383a', 0.22 * moving); cv.arc(x, y, 45, 48, 0, 360, RED); });
}

/** the drivetrain over the see-through car: gearbox, shafts, wheels; front blue, rear red, each lit 0..1 */
function drive(cv, view, front, rear) {
    const k = AT[view][2], P = (i) => point(view, i), F = P(16), B = P(17), gear = P(18);
    const shaft = (a, b, rgb, v) => {
        if (v > 0.02) [[34, 0.05], [24, 0.07], [14, 0.12]].forEach(([w, al]) => cv.line(a[0], a[1], b[0], b[1], w * k + 4, hex(rgb, al * v * 1.6)));
        cv.line(a[0], a[1], b[0], b[1], 5, hex([200, 212, 230], 0.22));
        if (v > 0.02) cv.line(a[0], a[1], b[0], b[1], 4, hex(rgb.map((q) => lerp(q, 255, 0.45)), v));
    };
    const blue = [70, 150, 255], red = [255, 50, 54];
    shaft(gear, B, red, rear); shaft(P(14), P(15), red, rear); shaft(gear, F, blue, front); shaft(P(12), P(13), blue, front);
    [[12, blue, front], [13, blue, front], [14, red, rear], [15, red, rear]].forEach(([i, rgb, v]) => {
        const [x, y] = P(i), c = hex(rgb);
        glow(cv, x, y, 86 * k, c, 0.55 * v); glow(cv, x, y, 40 * k, c, 0.4 * v);
        const w = 92 * k, h = 34 * k;
        if (view === 'top') cv.roundRect(x - w / 2, y - h / 2, w, h, 8, v > 0.02 ? hex(rgb.map((q) => lerp(q, 255, 0.4)), 0.35 + 0.5 * v) : hex([200, 212, 230], 0.18));
    });
    [[F, front], [B, rear]].forEach(([q, v]) => cv.circle(q[0], q[1], 9 * k, v > 0.02 ? WHITE : hex([200, 212, 230], 0.35)));
    cv.roundRect(gear[0] - 15 * k, gear[1] - 10 * k, 30 * k, 20 * k, 5, WHITE);
}

/* ------------------------------------------------------------------- text -- */
/** text at y (baseline), smaller where it would be wider than max; o: align, bold, lit (a name or value, not translated) */
function text(cv, s, x, y, size, colour, o) {
    o = o || {};
    const q = { font: o.bold ? 'bold' : 'label', literal: true, align: o.align || 'left' };
    s = o.lit ? String(s) : pieces(s);
    if (o.max) {
        const w = cv.textWidth(s, size, q);
        if (w > o.max) size = Math.max(Math.min(size, 17), size * o.max / w);
        while (s.length > 2 && cv.textWidth(s, size, q) > o.max + 1) s = s.slice(0, -2) + '…';
    }
    return cv.text(s, x, y, size, colour, q) || 0;
}
function tick(cv, x, y, s, colour, w) { cv.polyline([[x - s, y], [x - s * 0.25, y + s * 0.7], [x + s, y - s * 0.7]], w || 4, colour); }
function cross(cv, x, y, s, colour, w) { cv.line(x - s, y - s, x + s, y + s, w || 3.4, colour); cv.line(x + s, y - s, x - s, y + s, w || 3.4, colour); }
function spin(cv, x, y, r, s, colour) { const a = (s * 420) % 360; cv.arc(x, y, r - 1.8, r + 1.8, a - 360, a - 110, colour); }

/** the tuner's name at the head of a page (its name only: the logos are the makers' own) */
const TUNERS = { bm3: 'bootmod3', mhd: 'MHD', mgf: 'MG Flasher' };
function logo(cv, who) { if (TUNERS[who]) text(cv, TUNERS[who], 44, 85, 30, WHITE, { bold: true, lit: true, max: 260 }); }

/* --------------------------------------------------------------- controls -- */
/** a word over a line of light; o: main (red), busy (not pressable), glyph (drawn instead of the word) */
function button(cv, G, x, y, w, h, label, run, key, o) {
    o = o || {};
    const main = o.main && !o.busy;
    ramp(cv, x, y, w, h, main ? R.red : R.pale, main ? 0.3 : 0.09);
    ramp(cv, x, y + h - 3, w, 3, main ? R.redLine : R.pale, main ? 0.95 : 0.38);
    if (main) glow(cv, x + w / 2, y + h, w * 0.42, '#ff3236', 0.2);
    const c = o.busy ? DIM : main ? WHITE : '#d5dde8';
    if (o.glyph) G.glyph(cv, o.glyph, x + w / 2, y + h / 2, 11, c);
    else text(cv, label, x + w / 2, y + h / 2 + 8, 25, c, { align: 'center', bold: true, max: w - 12 });
    if (!o.busy && run) cv.target(x, y, w, h, run, key, 0, 'line');
}

/**
 * The choices as open rows. items: [{ k, n (a number in front), a (the name), lit, b (what it adds), run }]; pos: where
 * the blade is (it slides), show 0..1 (0: none is chosen or known), send: the row a command is on its way for.
 */
function rows(cv, items, x, y, w, h, o) {
    const n = items.length, rh = h / n, z = rh > 80 ? 40 : rh > 66 ? 36 : 31, pos = o.pos, show = o.show;
    for (let i = 1; i < n; i++) hair(cv, x + 22, y + i * rh, w - 60, 0.17 * (1 - show * cl(1.2 - Math.min(Math.abs(pos - i), Math.abs(pos - i + 1)) * 1.6)));
    if (show > 0.01) {
        const py = y + pos * rh + 4, ph = rh - 8, f = o.flash || 0;
        ramp(cv, x, py, w, ph, R.blade, (0.8 + 0.2 * f) * show);
        ramp(cv, x, py, w * 0.8, 1, R.edge, 0.55 * show); ramp(cv, x, py + ph - 1, w * 0.8, 1, R.edge, 0.3 * show);
        glow(cv, x + 2, py + ph / 2, ph * 0.95, '#ff383a', (0.34 + 0.5 * f) * show);
        cv.roundRect(x - 1, py, 6, ph, 3, hex([255, 100, 102], show)); cv.roundRect(x + 1, py + 4, 2, ph - 8, 1, hex([255, 227, 226], show));
    }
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

module.exports = { W, H, RED, DIM, SOFT, GREEN, ORANGE, BLUE, WHITE, R, cl, lerp, ease, hex, white, fill, pieces, ramp, hair, glow, stage, car, lamps, sweep, flames, valves, drive, point,
    text, tick, cross, spin, logo, button, rows, tile, says };
