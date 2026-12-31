'use strict';
/**
 * phonelog.js - a saved log as QR codes a phone opens: a link to a small page (docs/log) with the log itself after the
 * '#'. Browsers do not send that part anywhere: the log goes from the screen to the phone, the page only draws it.
 *
 *   const c = codes({ at, ms, cols: [{ name, u, d }], rows: [[ms, v, v, ...], ...] });
 *   c.hz       the rows a second in the codes (fewer for a long log; the file has them all)
 *   c.qr       one or more QR codes (kit/qr.js encode()): scanned one after another, the page puts them together
 *
 * The log: a line of JSON { t, hz, n, c: [[name, unit, step, decimals], ...] }, then each value's steps from row to
 * row (zigzag, 7 bits a byte), deflated and cut in parts. A part in the link, digits only (what a QR code packs best):
 * 1, the log's number (4 digits), the part (1), of (1), then 15 digits for every 6 bytes (a shorter rest: DIGITS).
 */
const zlib = require('zlib');
const qr = require('./kit/qr');

const URL = 'https://cauliflowermossgrape.github.io/idrive7-apps/log/#';
const VERSION = 22, MAX_PARTS = 4, RATES = [10, 5, 2, 1, 0.5, 0.2, 0.1];
const DIGITS = [0, 3, 5, 8, 10, 13, 15];

/** the bytes a part takes in a code of VERSION */
const PART = (() => {
    let n = 6;
    while (qr.fits(URL.length, 7 + digitsFor(n + 1), VERSION, 'L')) n++;
    return n;
})();
function digitsFor(n) { return Math.floor(n / 6) * 15 + DIGITS[n % 6]; }

function digits(buf) {
    let out = '';
    for (let i = 0; i < buf.length; i += 6) {
        const k = Math.min(6, buf.length - i);
        let v = String(buf.readUIntBE(i, k));
        while (v.length < DIGITS[k]) v = '0' + v;
        out += v;
    }
    return out;
}

const two = (n) => (n < 10 ? '0' : '') + n;
function when(ms) {
    const d = new Date(ms);
    return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
}

/** the log at hz rows a second, packed; a value not there keeps the one before it */
function pack(log, hz) {
    const n = Math.max(1, Math.floor(log.ms / 1000 * hz) + 1), out = [], cols = [];
    log.cols.forEach((c, k) => {
        const dec = Math.min(3, c.d || 0), step = Math.pow(10, -dec);
        const first = log.rows.find((r) => typeof r[k + 1] === 'number');
        if (!first) return;
        cols.push([c.name, c.u || '', step, dec]);
        let i = 0, v = first[k + 1], last = 0;
        for (let j = 0; j < n; j++) {
            const t = Math.round(j / hz * 1000);
            while (i < log.rows.length && log.rows[i][0] <= t) { if (typeof log.rows[i][k + 1] === 'number') v = log.rows[i][k + 1]; i++; }
            const q = Math.round(v / step), d = q - last;
            last = q;
            let z = d >= 0 ? 2 * d : -2 * d - 1;
            while (z > 127) { out.push(z % 128 + 128); z = Math.floor(z / 128); }
            out.push(z);
        }
    });
    const head = Buffer.from(JSON.stringify({ t: when(log.at), hz, n, c: cols }) + '\n');
    return zlib.deflateRawSync(Buffer.concat([head, Buffer.from(out)]), { level: 9 });
}

function codes(log) {
    let hz, data;
    for (hz of RATES) { data = pack(log, hz); if (data.length <= PART * MAX_PARTS) break; }
    const total = Math.ceil(data.length / PART);
    if (total > 9) throw new Error('log too big for codes');
    const id = String(1000 + Math.floor(log.at / 1000) % 9000), url = Buffer.from(URL), out = [];
    for (let i = 0; i < total; i++) out.push(qr.encode(url, { ecl: 'L', digits: '1' + id + (i + 1) + total + digits(data.slice(i * PART, (i + 1) * PART)) }));
    return { hz, qr: out, bytes: data.length };
}

module.exports = { codes, pack, digits, PART, URL, MAX_PARTS };
