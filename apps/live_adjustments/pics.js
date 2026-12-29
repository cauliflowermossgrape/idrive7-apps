'use strict';
/**
 * pics.js - the app's pictures (car.pics): the car in five paint colours, its
 * lamps, valves and flames, the tuners' logos. One is unpacked when a page first draws it; the renderer keeps it.
 *
 *   PICS.car('map', 'blue')   { pic, x, y, W, H }: the picture (Recorder.picture) and where it sits in the view's box
 *   PICS.get('valve')         the same for a picture that has no colour
 *   PICS.points.map           points on the car in the box: tips, wheels, axles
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

module.exports = { get, car, shine, COLOURS, BW, BH, get points() { return open().points; } };
