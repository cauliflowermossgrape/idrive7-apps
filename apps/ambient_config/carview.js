'use strict';
/**
 * carview.js - the cabin as the driver's passengers see it, lit as the car is: a picture of the cabin in the dark and,
 * for each light, a picture of what that light alone falls on, laid over it in the light's own colour. So a red door
 * shows on the seat beside it, and two colours mix where they meet.
 *
 *   drawCarView(cv, t, box, lights, colourOf, opts)
 *     box       { x, y, w }: where it goes; its height is w * RATIO
 *     lights    [{ part: 'upper' | 'lower', x, y, ... }]   lin.js places (x from the driver's side 0..1, y from the dash)
 *     colourOf  (light) => { rgb, bright } | null (the car's own colour, which is not known: white, faint)
 *     opts      { rhd }: the driver sits at the right
 *
 * cabin.pics: the length of a JSON header (u32), the header ({ pics, lines }), then the parts it points at: each colour
 * of the cabin, or a light, as deflated steps along each row. A light is one grey picture; the renderer only adds
 * colours, so it is laid three times, as red, green and blue, each as strong as that part of its colour.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { makePicture } = require('./kit/record');

const FILE = path.join(__dirname, 'cabin.pics');
const BW = 1200, BH = 640, RATIO = BH / BW;

let head = null, base = 0;
function open() {
    if (head) return head;
    try {
        const fd = fs.openSync(FILE, 'r');
        try {
            const n = Buffer.alloc(4);
            fs.readSync(fd, n, 0, 4, 0);
            const h = Buffer.alloc(n.readUInt32LE(0));
            fs.readSync(fd, h, 0, h.length, 4);
            head = JSON.parse(h.toString()); base = 4 + h.length;
        } finally { fs.closeSync(fd); }
    } catch (e) { head = { pics: {}, lines: {} }; }
    return head;
}
function plane(r, e, flip) {
    const b = Buffer.alloc(r[1]), fd = fs.openSync(FILE, 'r');
    try { fs.readSync(fd, b, 0, r[1], base + r[0]); } finally { fs.closeSync(fd); }
    const a = zlib.inflateRawSync(b);
    for (let j = 0, o = 0; j < e.h; j++) {
        for (let i = 0, v = 0; i < e.w; i++, o++) { v = (v + a[o]) & 255; a[o] = v; }
        if (flip) a.subarray(o - e.w, o).reverse();
    }
    return a;
}
const made = new Map();
/** the cabin (ch -1) or one colour (0 red, 1 green, 2 blue) of a light, for the driver at the left or the right */
function picture(name, ch, flip) {
    const key = name + ch + (flip ? 'r' : '');
    let p = made.get(key);
    if (p !== undefined) return p;
    const e = open().pics[name];
    p = e ? makePicture(e.w, e.h, () => {
        const d = new Uint8Array(e.w * e.h * 4);
        if (ch < 0) {
            e.c.concat([e.a]).forEach((r, k) => { const a = plane(r, e, flip); for (let i = 0, o = k; i < a.length; i++, o += 4) d[o] = a[i]; });
        } else { const a = plane(e.g, e, flip); for (let i = 0, o = ch; i < a.length; i++, o += 4) d[o] = a[i]; }
        return d;
    }) : null;
    made.set(key, p);
    return p;
}

/** which of the picture's lights a car's light is; null: not in view (the rear) */
function zone(l) {
    const side = l.x < 0.2 ? 'L' : l.x > 0.8 ? 'R' : '', mid = l.x > 0.4 && l.x < 0.6;
    if (l.part === 'upper') return side && l.y > 0.2 && l.y < 0.5 ? 'door' + side : l.y < 0.2 ? 'dash' : mid && l.y < 0.5 ? 'cons' : null;
    if (side) return l.y < 0.5 ? 'pock' + side : null;
    return mid ? (l.y < 0.5 ? 'cons' : null) : l.y < 0.3 ? 'foot' + (l.x < 0.5 ? 'L' : 'R') : null;
}

function drawCarView(cv, t, box, lights, colourOf, opts) {
    const flip = !!(opts && opts.rhd), k = box.w / BW, h = open(), dim = opts && opts.a != null ? opts.a : 1;
    if (!h.pics.base || !cv.picture) return;
    const lay = (e, p, a) => {
        if (!(a > 0.004)) return;
        cv.alpha(Math.min(1, a));
        cv.picture(p, box.x + (flip ? BW - e.x - e.W : e.x) * k, box.y + e.y * k, e.W * k, e.H * k);
    };
    lay(h.pics.base, picture('base', -1, flip), dim);
    // what each place shows: the colours of its lights, evenly
    const sum = {};
    lights.forEach((l) => {
        const z = zone(l);
        if (!z) return;
        const c = colourOf(l), s = sum[z] || (sum[z] = { n: 0, c: [0, 0, 0] });
        // (the eye sees the first per cents of brightness most)
        const f = c ? Math.pow(Math.max(0, Math.min(100, c.bright)) / 100, 0.6) / 255 : 0.16 / 255, rgb = c ? c.rgb : [255, 255, 255];
        s.n++; for (let i = 0; i < 3; i++) s.c[i] += rgb[i] * f;
    });
    const lines = [];
    Object.keys(sum).forEach((z) => {
        const s = sum[z], e = h.pics[z], c = s.c.map((v) => v / s.n);
        if (!e || Math.max.apply(null, c) < 0.01) return;
        for (let i = 0; i < 3; i++) if (c[i] > 0.004) lay(e, picture(z, i, flip), c[i] * dim);
        (h.lines[z] || []).forEach((l) => lines.push([l, c]));
    });
    // the light lines themselves, sharp: nearly white in the middle
    if (!(opts && opts.small)) {
        lines.forEach(([l, c]) => {
            const m = Math.max.apply(null, c), core = c.map((v) => Math.round(255 * Math.min(1, v * 0.72 + m * 0.28)));
            cv.alpha(0.85 * dim);
            // (soft at the picture's edges, where it runs out)
            cv.polyline(l.filter((p) => p[0] > 70 && p[0] < BW - 24 && p[1] < BH - 46).map((p) => [box.x + (flip ? BW - p[0] : p[0]) * k, box.y + p[1] * k]), 4.4 * k, core);
        });
    }
    cv.alpha(1);
}

module.exports = { drawCarView, RATIO, zone };
