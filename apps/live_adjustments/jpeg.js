'use strict';
/**
 * jpeg.js - a baseline JPEG to RGB, for the app's own pictures (car.pics: three components, no restarts, colour at full
 * or half resolution). Written for the kit; no dependencies.
 *
 *   decode(buf) -> { w, h, y, cb, cr, cw, half }     the three planes; half: colour planes at half resolution
 *   rgba(img, alpha, additive) -> Uint8Array         premultiplied RGBA (alpha: a byte a pixel, or null: solid;
 *                                                    additive: colour with no alpha, a picture that only adds light)
 */
const ZZ = new Uint8Array([0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
    35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63]);

/** a Huffman table as one look-up of 16 bits: (length << 8) | symbol */
function huff(counts, symbols) {
    const t = new Uint16Array(65536);
    let code = 0, k = 0;
    for (let len = 1; len <= 16; len++) {
        for (let i = 0; i < counts[len - 1]; i++) {
            t.fill((len << 8) | symbols[k++], code << (16 - len), (code + 1) << (16 - len));
            code++;
        }
        code <<= 1;
    }
    return t;
}

// the inverse cosine transform, columns then rows, in 11 bit fixed point
const C1 = 2841, C2 = 2676, C3 = 2408, C5 = 1609, C6 = 1108, C7 = 565;
function idct(b, out, o, stride) {
    for (let i = 0; i < 8; i++) {
        let x1 = b[i + 32] << 11, x2 = b[i + 48], x3 = b[i + 16], x4 = b[i + 8], x5 = b[i + 56], x6 = b[i + 40], x7 = b[i + 24], x0, x8;
        if (!(x1 | x2 | x3 | x4 | x5 | x6 | x7)) { const v = b[i] << 3; for (let k = i; k < 64; k += 8) b[k] = v; continue; }
        x0 = (b[i] << 11) + 128;
        x8 = C7 * (x4 + x5); x4 = x8 + (C1 - C7) * x4; x5 = x8 - (C1 + C7) * x5;
        x8 = C3 * (x6 + x7); x6 = x8 - (C3 - C5) * x6; x7 = x8 - (C3 + C5) * x7;
        x8 = x0 + x1; x0 -= x1;
        x1 = C6 * (x3 + x2); x2 = x1 - (C2 + C6) * x2; x3 = x1 + (C2 - C6) * x3;
        x1 = x4 + x6; x4 -= x6; x6 = x5 + x7; x5 -= x7;
        x7 = x8 + x3; x8 -= x3; x3 = x0 + x2; x0 -= x2;
        x2 = (181 * (x4 + x5) + 128) >> 8; x4 = (181 * (x4 - x5) + 128) >> 8;
        b[i] = (x7 + x1) >> 8; b[i + 8] = (x3 + x2) >> 8; b[i + 16] = (x0 + x4) >> 8; b[i + 24] = (x8 + x6) >> 8;
        b[i + 32] = (x8 - x6) >> 8; b[i + 40] = (x0 - x4) >> 8; b[i + 48] = (x3 - x2) >> 8; b[i + 56] = (x7 - x1) >> 8;
    }
    for (let r = 0; r < 64; r += 8, o += stride) {
        let x1 = b[r + 4] << 8, x2 = b[r + 6], x3 = b[r + 2], x4 = b[r + 1], x5 = b[r + 7], x6 = b[r + 5], x7 = b[r + 3], x0, x8;
        x0 = (b[r] << 8) + 8192;
        x8 = C7 * (x4 + x5) + 4; x4 = (x8 + (C1 - C7) * x4) >> 3; x5 = (x8 - (C1 + C7) * x5) >> 3;
        x8 = C3 * (x6 + x7) + 4; x6 = (x8 - (C3 - C5) * x6) >> 3; x7 = (x8 - (C3 + C5) * x7) >> 3;
        x8 = x0 + x1; x0 -= x1;
        x1 = C6 * (x3 + x2) + 4; x2 = (x1 - (C2 + C6) * x2) >> 3; x3 = (x1 + (C2 - C6) * x3) >> 3;
        x1 = x4 + x6; x4 -= x6; x6 = x5 + x7; x5 -= x7;
        x7 = x8 + x3; x8 -= x3; x3 = x0 + x2; x0 -= x2;
        x2 = (181 * (x4 + x5) + 128) >> 8; x4 = (181 * (x4 - x5) + 128) >> 8;
        // (a Uint8ClampedArray keeps each in 0..255)
        out[o] = ((x7 + x1) >> 14) + 128; out[o + 1] = ((x3 + x2) >> 14) + 128; out[o + 2] = ((x0 + x4) >> 14) + 128; out[o + 3] = ((x8 + x6) >> 14) + 128;
        out[o + 4] = ((x8 - x6) >> 14) + 128; out[o + 5] = ((x0 - x4) >> 14) + 128; out[o + 6] = ((x3 - x2) >> 14) + 128; out[o + 7] = ((x7 - x1) >> 14) + 128;
    }
}

function decode(buf) {
    const qt = [], dc = [], ac = [];
    let p = 2, w = 0, h = 0, comps = null;
    for (;;) {
        if (buf[p] !== 0xFF) throw new Error('jpeg: no marker at ' + p);
        const m = buf[p + 1], len = buf.readUInt16BE(p + 2), end = p + 2 + len;
        let q = p + 4;
        if (m === 0xDB) {
            while (q < end) { const t = new Int32Array(64), id = buf[q++]; if (id >> 4) throw new Error('jpeg: 16 bit table'); for (let i = 0; i < 64; i++) t[ZZ[i]] = buf[q++]; qt[id & 15] = t; }
        } else if (m === 0xC4) {
            while (q < end) {
                const id = buf[q++], n = buf.slice(q, q + 16);
                let k = 0;
                for (let i = 0; i < 16; i++) k += n[i];
                q += 16;
                (id >> 4 ? ac : dc)[id & 15] = huff(n, buf.slice(q, q + k)); q += k;
            }
        } else if (m === 0xC0) {
            h = buf.readUInt16BE(q + 1); w = buf.readUInt16BE(q + 3);
            if (buf[q + 5] !== 3) throw new Error('jpeg: not in colour');
            comps = [0, 1, 2].map((i) => ({ id: buf[q + 6 + i * 3], s: buf[q + 7 + i * 3], q: buf[q + 8 + i * 3], pred: 0 }));
        } else if (m === 0xC1 || m === 0xC2) throw new Error('jpeg: not baseline');
        else if (m === 0xDA) {
            for (let i = 0; i < 3; i++) { const c = comps.find((x) => x.id === buf[q + 1 + i * 2]), t = buf[q + 2 + i * 2]; c.dc = dc[t >> 4]; c.ac = ac[t & 15]; }
            p = end;
            break;
        }
        p = end;
    }
    const half = comps[0].s === 0x22, mcu = half ? 16 : 8, mw = Math.ceil(w / mcu), mh = Math.ceil(h / mcu);
    const yw = mw * mcu, cw = mw * 8, planes = [new Uint8ClampedArray(yw * mh * mcu), new Uint8ClampedArray(cw * mh * 8), new Uint8ClampedArray(cw * mh * 8)];
    const blk = new Int32Array(64);
    let acc = 0, bits = 0;                                                  // the next bits, at the top of acc's low `bits`
    const fill = () => { while (bits <= 16) { let b = p < buf.length ? buf[p++] : 0; if (b === 0xFF) { if (buf[p] === 0) p++; else { b = 0; p = buf.length; } } acc = ((acc << 8) | b) & 0xFFFFFFF; bits += 8; } };
    const sym = (t) => { if (bits < 16) fill(); const e = t[(acc >> (bits - 16)) & 0xFFFF]; bits -= e >> 8; return e & 255; };
    const val = (n) => { if (bits < n) fill(); bits -= n; const v = (acc >> bits) & ((1 << n) - 1); return v < (1 << (n - 1)) ? v - (1 << n) + 1 : v; };
    const block = (c, out, o, stride) => {
        const t = qt[c.q];
        const n = sym(c.dc);
        if (n) c.pred += val(n);
        const d = c.pred * t[0];
        let k = 1, flat = true;
        while (k < 64) {
            const rs = sym(c.ac), s = rs & 15;
            if (!s) { if (rs !== 0xF0) break; k += 16; continue; }
            k += rs >> 4;
            const z = ZZ[k++];
            if (flat) { blk.fill(0); flat = false; }
            blk[z] = val(s) * t[z];
        }
        if (flat) { const v = ((d + 4) >> 3) + 128; for (let r = 0; r < 8; r++, o += stride) out.fill(v, o, o + 8); return; }
        blk[0] = d;
        idct(blk, out, o, stride);
    };
    for (let my = 0; my < mh; my++) {
        for (let mx = 0; mx < mw; mx++) {
            const o = my * mcu * yw + mx * mcu;
            block(comps[0], planes[0], o, yw);
            if (half) { block(comps[0], planes[0], o + 8, yw); block(comps[0], planes[0], o + 8 * yw, yw); block(comps[0], planes[0], o + 8 * yw + 8, yw); }
            const co = my * 8 * cw + mx * 8;
            block(comps[1], planes[1], co, cw); block(comps[2], planes[2], co, cw);
        }
    }
    return { w, h, y: planes[0], cb: planes[1], cr: planes[2], yw, cw, half };
}

function rgba(im, alpha, additive) {
    const { w, h, y, cb, cr, yw, cw } = im, sh = im.half ? 1 : 0, out = new Uint8ClampedArray(w * h * 4);
    for (let j = 0, o = 0; j < h; j++) {
        const yo = j * yw, co = (j >> sh) * cw;
        for (let i = 0; i < w; i++, o += 4) {
            const a = alpha ? alpha[j * w + i] : 255;
            if (!a) continue;
            const l = y[yo + i], u = cb[co + (i >> sh)] - 128, v = cr[co + (i >> sh)] - 128;
            let r = l + 1.402 * v, g = l - 0.344136 * u - 0.714136 * v, b = l + 1.772 * u;
            if (a < 255) { r = r > 255 ? a : r * a / 255; g = g > 255 ? a : g * a / 255; b = b > 255 ? a : b * a / 255; }
            out[o] = r; out[o + 1] = g; out[o + 2] = b; if (!additive) out[o + 3] = a;
        }
    }
    return new Uint8Array(out.buffer);
}

module.exports = { decode, rgba };
