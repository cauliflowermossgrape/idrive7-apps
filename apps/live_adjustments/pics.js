'use strict';
/**
 * pics.js - the app's pictures (car.pics): the car in five paint colours, its
 * lamps, valves and flames, the tuners' logos. One is unpacked when a page first draws it; the renderer keeps it.
 *
 *   PICS.car('map', 'blue')   { pic, x, y, W, H }: the picture (Recorder.picture) and where it sits in the view's box
 *   PICS.get('valve')         the same for a picture that has no colour
 *   PICS.points.map           points on the car in the box: tips, wheels, axles
 *   PICS.glow('#ff3a3e')      a soft round light
 *   PICS.shine('map', 'blue') the car again, as light only (the sweep over it)
 *
 * The box of every view is BW x BH. In the file: the length of a JSON header (u32), the header, then the parts it
 * points at: colour as JPEG, transparency as deflated steps along each row.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const jpeg = require('./jpeg');
const { makePicture } = require('./kit/record');
const { rgba } = require('./kit/canvas');

const FILE = path.join(__dirname, 'car.pics');
const COLOURS = ['grey', 'black', 'white', 'blue', 'red'];
const BW = 1000, BH = 476;

let head = null, base = 0;
const made = new Map();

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
    } catch (e) { head = { pics: {}, points: {} }; }                         // no pictures: the pages draw without them
    return head;
}
function part(r) {
    const b = Buffer.alloc(r[1]), fd = fs.openSync(FILE, 'r');
    try { fs.readSync(fd, b, 0, r[1], base + r[0]); } finally { fs.closeSync(fd); }
    return b;
}

/** unpacking leaves a few MB behind, and Node 8 gives them back late: collected once, after the page is drawn */
let tidy = null;
function collect() {
    if (tidy || typeof global.gc !== 'function') return;
    tidy = setTimeout(() => { tidy = null; global.gc(); }, 1500);
    if (tidy.unref) tidy.unref();
}

function pixels(e) {
    collect();
    const im = jpeg.decode(part(e.j));
    let a = null;
    if (e.a) {
        a = zlib.inflateRawSync(part(e.a));
        for (let j = 0, o = 0; j < e.h; j++) for (let i = 0, v = 0; i < e.w; i++, o++) { v = (v + a[o]) & 255; a[o] = v; }
        fade(a, e);
    }
    return jpeg.rgba(im, a, !e.a);
}

/** a picture cut off by its view's box (the floor, the bumper) runs out softly there */
function fade(a, e) {
    const top = e.x !== undefined && e.H > 300 && e.y < 2, end = e.H > 300 && e.y + e.H > BH - 4, N = 44;
    const row = (j, k) => { for (let i = 0, o = j * e.w; i < e.w; i++, o++) a[o] = a[o] * k; };
    for (let q = 0; q < N && top; q++) row(q, q / N);
    for (let q = 0; q < N && end; q++) row(e.h - 1 - q, q / N);
}

function get(name) {
    let p = made.get(name);
    if (p === undefined) {
        const e = open().pics[name];
        p = e ? Object.assign({ pic: makePicture(e.w, e.h, () => pixels(e)) }, e) : null;
        made.set(name, p);
    }
    return p;
}
const car = (view, colour) => get(view + '.' + (COLOURS.indexOf(colour) >= 0 ? colour : COLOURS[0]));

/** the car's own light, brighter where the paint is: drawn over it in slices, a band of light goes along the car */
function shine(view, colour) {
    const key = 'shine:' + view + '.' + colour;
    let p = made.get(key);
    if (p === undefined) {
        const c = car(view, colour);
        p = c ? Object.assign({}, c, { pic: makePicture(c.pic.w, c.pic.h, () => {
            const d = c.pic.load();
            for (let i = 0; i < d.length; i += 4) { const u = (d[i] + d[i + 1] + d[i + 2]) / 765, k = d[i + 3] > 150 ? 235 * u * Math.min(1, u * 5) : 0; d[i] = k; d[i + 1] = k; d[i + 2] = Math.min(255, k * 1.06); d[i + 3] = 0; }
            return d;
        }) }) : null;
        made.set(key, p);
    }
    return p;
}

/** a round light of a colour, soft to its edge, that only adds */
function glow(colour) {
    const key = 'glow:' + colour;
    let p = made.get(key);
    if (!p) {
        const N = 64, c = rgba(colour);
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

/** the room: a soft light behind the car and one on the floor, with a grain so the dark has no steps; solid */
function stage() {
    let p = made.get('stage');
    if (!p) {
        const W = 800, H = 260;
        p = makePicture(W, H, () => {
            const d = new Uint8Array(W * H * 4);
            let s = 7;
            for (let j = 0, o = 0; j < H; j++) for (let i = 0; i < W; i++, o += 4) {
                s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
                const n = s / 0x7fffffff, x = i * 2, y = j * 2, a = (x - 1100) / 560, b = (y - 215) / 250, u = (x - 1100) / 620, v = (y - 420) / 75;
                const m = Math.exp(-(a * a + b * b) * 1.5) * (y < 330 ? 1 : Math.max(0, 1 - (y - 330) / 70)), q = Math.min(1, Math.max(0, (y - 330) / 40)), f = Math.exp(-(u * u + v * v) * 1.4) * q * q * (3 - 2 * q);
                d[o] = 7 + m * 26 + f * 24 + n; d[o + 1] = 9 + m * 34 + f * 28 + n; d[o + 2] = 13 + m * 46 + f * 35 + n; d[o + 3] = 255;
            }
            return d;
        });
        made.set('stage', p);
    }
    return p;
}

module.exports = { get, car, shine, glow, stage, COLOURS, BW, BH, get points() { return open().points; } };
