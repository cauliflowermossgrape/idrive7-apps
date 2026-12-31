'use strict';
/**
 * look.js - how the app draws: the kit's look (kit/look.js: the dark room, open rows, blades of light) and the car on
 * the right of it, with its lamps, flames, valves and drivetrain (pictures: pics.js).
 */
const K = require('./kit/look');
const PICS = require('./pics');
const { C, WHITE, cl, lerp, hex, pic, glow } = K;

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
    [0, 3].forEach((k) => { const [x, y] = point('flap', k * 2); glow(cv, x, y, 80, C.glow, 0.22 * moving); cv.arc(x, y, 45, 48, 0, 360, C.accent); });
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

/** the tuner's name at the head of a page (its name only: the logos are the makers' own) */
const TUNERS = { bm3: 'bootmod3', mhd: 'MHD', mgf: 'MG Flasher' };
function logo(cv, who) { if (TUNERS[who]) K.text(cv, TUNERS[who], 44, 85, 30, WHITE, { bold: true, lit: true, max: 260 }); }

module.exports = Object.assign({}, K, { car, lamps, sweep, flames, valves, drive, point, logo });
