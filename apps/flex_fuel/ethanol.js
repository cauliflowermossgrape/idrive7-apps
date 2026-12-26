'use strict';
// SPDX-License-Identifier: MIT
/**
 * ethanol.js - the ethanol content of the fuel (E%), as the engine unit (DME, 0x12) reports it.
 *
 * A flex fuel kit (MHD's, bootmod3's...) wires the ethanol sensor to the DME; the DME's software then knows the
 * fuel's ethanol share. Two standard ways to read it, both read-only diagnostic requests (the same for every
 * tune: no tuner-specific way of reading E% is documented, MHD's known requests are controls, 2F xx):
 *
 *   550D   BMW identifier "Prozent Alkohol im Kraftstoff" (PROZENT_ALK_KRST): 22 55 0D -> 62 55 0D <x>
 *   OBD52  OBD-II PID 0x52 "Ethanol fuel %":                                  01 52    -> 41 52 <x>
 *          both x * 100 / 255 %
 *
 * Which of them a tuned DME fills depends on the tune: the Source page shows what each one answered.
 *
 *   OBD40  OBD-II PID 0x40, "PIDs supported 41-60": 01 40 -> 41 40 <4 bytes>, one bit a PID; does the DME
 *          (as tuned) say it has PID 52? Asked once a probe, for the Source page only.
 *
 *   RAM    a tune's own memory: bootmod3 keeps E% in a RAM channel ("bootmod3 Flex Ethanol %") that no standard
 *          request has. ramSource(config) -> the source for bm3-ram.json's address: 23 14 <address> <size> ->
 *          63 <bytes>, decoded as config.type (TYPES; null: not decoded, every reading shown by candidates()).
 *          Only when an address is set; the read-only link must list it (kit/readonly-diag.js opts.memory).
 *          config.copy: a second address with the same value, read with every reading. More than COPY_TOL apart, or
 *          no percentage there: 'mismatch' (a bootmod3 update moved them, or another build), and not believed.
 *          While the channel fails, the DME's own 0 % isn't taken for the fuel either: such a tune leaves it at 0.
 *
 *   decode(source, reply) -> { state: 'ok', value, raw } | { state: 'refused', nrc, raw } | { state: 'none' }
 *                            | { state: 'bad', raw }         (reply: bytes, null = no answer)
 *   new EthanolReader(read, opts)
 *     read(source) -> Promise of the reply bytes (null: no answer; undefined: not sent)
 *     opts.prefer() -> 'auto' | '550D' | 'OBD52';  opts.now() -> ms
 *     opts.looking() -> true while the tune's own channel is being looked for: the DME's 0 % isn't taken
 *     await reader.poll()   probes every source when it has none (or the one it used failed 3 times in a row),
 *                           else reads the one it uses; in Auto, while the reading is 0 %, probes again every
 *                           ZERO_REPROBE_MS (a source that missed the probe, the DME just woken, is found then)
 *     reader.current()      { value, source, at } of the last good reading, or null
 *     reader.results        { key: { state, value, raw, at, nrc } } of each source's last try
 */

const SCALE = 100 / 255;
const DME = 0x12;
const SOURCES = [
    { key: '550D', label: 'DME identifier 550D', short: 'DME 550D', sid: 0x22, data: [0x55, 0x0D] },
    { key: 'OBD52', label: 'OBD-II PID 52', short: 'OBD 52', sid: 0x01, data: [0x52] },
];
const FAILS_BEFORE_PROBE = 3;
const ZERO_REPROBE_MS = 30 * 1000;
const COPY_TOL = 3;                 // % the channel's two copies may differ (the value moving between the two reads)
const SUPPORT = { key: 'OBD40', label: 'OBD-II PIDs supported (41-60)', short: 'OBD 40', sid: 0x01, data: [0x40] };

/* What a RAM channel's bytes may be: big-endian first (the DMEs' CPUs), then little-endian, each with the
 * scalings tunes use for a percentage. */
const TYPES = {
    u8: { size: 1, f: (b) => b[0], label: '1 byte' },
    u8_255: { size: 1, f: (b) => b[0] * 100 / 255, label: '1 byte x 100/255' },
    u16_10: { size: 2, f: (b) => ((b[0] << 8) | b[1]) / 10, label: '2 bytes / 10' },
    u16_100: { size: 2, f: (b) => ((b[0] << 8) | b[1]) / 100, label: '2 bytes / 100' },
    u16_65535: { size: 2, f: (b) => ((b[0] << 8) | b[1]) * 100 / 65535, label: '2 bytes x 100/65535' },
    u16_128: { size: 2, f: (b) => ((b[0] << 8) | b[1]) / 128, label: '2 bytes / 128' },
    u16le_10: { size: 2, f: (b) => ((b[1] << 8) | b[0]) / 10, label: '2 bytes LE / 10' },
    u16le_100: { size: 2, f: (b) => ((b[1] << 8) | b[0]) / 100, label: '2 bytes LE / 100' },
    f32: { size: 4, f: (b) => Buffer.from(b.slice(0, 4)).readFloatBE(0), label: 'float' },
    f32_100: { size: 4, f: (b) => Buffer.from(b.slice(0, 4)).readFloatBE(0) * 100, label: 'float x 100' },
    f32le: { size: 4, f: (b) => Buffer.from(b.slice(0, 4)).readFloatLE(0), label: 'float LE' },
    f32le_100: { size: 4, f: (b) => Buffer.from(b.slice(0, 4)).readFloatLE(0) * 100, label: 'float LE x 100' },
};

/** bm3-ram.json -> a RAM source, or null when it has no (valid) address. */
function ramSource(config) {
    const c = config || {};
    const a = typeof c.address === 'string' ? parseInt(c.address, 16) : c.address;
    if (!(Number.isInteger(a) && a >= 0 && a <= 0xFFFFFFFF)) return null;
    const type = TYPES[c.type] ? c.type : null;
    // 4 bytes, so every candidate can be shown; c.exact: just the type's own bytes (a place the finder found)
    const size = c.exact && type ? TYPES[type].size : Math.max(4, type ? TYPES[type].size : 4);
    // (the copy: only with a type, to compare the two values)
    const copy = type && c.copy ? ramSource({ address: c.copy, type, exact: c.exact }) : null;
    return { key: 'RAM', label: 'bootmod3 RAM channel at 0x' + (a >>> 0).toString(16).toUpperCase(), short: 'BM3 RAM', sid: 0x23,
        data: [0x14, (a >>> 24) & 0xFF, (a >>> 16) & 0xFF, (a >>> 8) & 0xFF, a & 0xFF, size], address: a, size, type, ram: true, copy };
}

/** Every reading a RAM reply's bytes could be, that is a percentage (0..100). */
function candidates(bytes) {
    return Object.keys(TYPES).filter((k) => bytes.length >= TYPES[k].size).map((k) => ({ type: k, label: TYPES[k].label, value: TYPES[k].f(bytes) }))
        .filter((c) => isFinite(c.value) && c.value >= 0 && c.value <= 100).map((c) => Object.assign(c, { value: Math.round(c.value * 10) / 10 }));
}

const hexOf = (bytes) => Array.prototype.map.call(bytes || [], (b) => (b < 16 ? '0' : '') + b.toString(16).toUpperCase()).join(' ');
const byKey = (key) => SOURCES.filter((s) => s.key === key)[0] || null;

function decode(source, reply) {
    if (!reply || !reply.length) return { state: 'none' };
    const raw = hexOf(reply);
    if (reply[0] === 0x7F) return { state: 'refused', nrc: reply[2], raw };
    if (source.ram) {
        // 63 <bytes>: no echo of the address
        if (reply[0] !== 0x63 || reply.length < 1 + source.size) return { state: 'bad', raw };
        const bytes = Array.prototype.slice.call(reply, 1, 1 + source.size), cands = candidates(bytes);
        if (!source.type) return { state: 'raw', raw, bytes, candidates: cands };            // not decoded yet
        const v = TYPES[source.type].f(bytes);
        if (!isFinite(v) || v < 0 || v > 100) return { state: 'bad', raw, bytes, candidates: cands };
        return { state: 'ok', value: Math.round(v * 10) / 10, raw, bytes, candidates: cands };
    }
    const head = [source.sid + 0x40].concat(source.data);
    const fits = reply.length > head.length && head.every((b, i) => reply[i] === b);
    if (!fits) return { state: 'bad', raw };
    const x = reply[head.length];
    return { state: 'ok', value: Math.round(x * SCALE * 10) / 10, raw };
}

/** 01 40's reply -> { state: 'ok', pid52: bool, raw } (or decode()'s other states). Bit of PID n: byte (n - 0x41) >> 3,
 * mask 0x80 >> ((n - 0x41) & 7): PID 52 is byte 2, 0x40. */
function decodeSupport(reply) {
    if (!reply || !reply.length) return { state: 'none' };
    const raw = hexOf(reply);
    if (reply[0] === 0x7F) return { state: 'refused', nrc: reply[2], raw };
    if (reply.length < 6 || reply[0] !== 0x41 || reply[1] !== 0x40) return { state: 'bad', raw };
    const i = 0x52 - 0x41;
    return { state: 'ok', pid52: (reply[2 + (i >> 3)] & (0x80 >> (i & 7))) !== 0, raw };
}

class EthanolReader {
    /** opts.sources: the sources to ask (default SOURCES; with a RAM channel: [ram].concat(SOURCES)) */
    constructor(read, opts) {
        this.read = read;
        this.opts = opts || {};
        this.sources = this.opts.sources || SOURCES;
        this.now = this.opts.now || Date.now;
        this.results = {};
        this.using = null;          // the source key it reads
        this.fails = 0;
        this.last = null;           // { value, source, at }
        this.probes = 0;
        this.support = null;        // decodeSupport() of the last probe, with at
        this.probedAt = 0;
    }

    async tryOne(source) {
        let reply;
        try { reply = await this.read(source); } catch (e) { reply = null; }
        if (reply === undefined) return null;                   // not sent (cancelled): no news
        const r = decode(source, reply);
        if (source.copy && r.state === 'ok') {
            let second;
            try { second = await this.read(source.copy); } catch (e) { second = null; }
            if (second === undefined) return null;
            const c = decode(source.copy, second);
            r.copy = c.state === 'ok' ? c.value : null;         // (no answer or refused: nothing to compare with)
            if (c.state === 'bad' || (c.state === 'ok' && Math.abs(c.value - r.value) > COPY_TOL)) {
                r.state = 'mismatch'; r.first = r.value; r.copyRaw = c.raw;
                delete r.value;
            }
        }
        if (this.sources.indexOf(source) < 0) return null;      // (changed meanwhile: setSources())
        r.at = this.now();
        this.results[source.key] = r;
        return r;
    }

    /** Which source to use, from the last results: the one asked for, or (auto) the first that answers with more
     * than 0 % (a DME without a sensor reading may answer 0), else the first that answers at all. */
    choose() {
        const pref = this.opts.prefer ? this.opts.prefer() : 'auto';
        const ok = this.sources.filter((s) => this.results[s.key] && this.results[s.key].state === 'ok');
        if (pref !== 'auto') return ok.some((s) => s.key === pref) ? pref : null;
        const nonZero = ok.filter((s) => this.results[s.key].value > 0);
        // the tune's own channel fails, or is looked for: the DME's 0 % says nothing about the fuel
        if (!nonZero.length && this.opts.looking && this.opts.looking()) return null;
        if (!nonZero.length && this.sources.some((s) => s.ram && s.type && !ok.some((o) => o.key === s.key))) return null;
        return (nonZero[0] || ok[0] || {}).key || null;
    }

    async probe() {
        this.probes++;
        this.probedAt = this.now();
        for (const s of this.sources) {
            const r = await this.tryOne(s);
            // no answer: once more (a DME just woken is slow); the copies apart: too (the value may have been moving)
            if (r && (r.state === 'none' || r.state === 'mismatch')) await this.tryOne(s);
        }
        let sup;
        try { sup = await this.read(SUPPORT); } catch (e) { sup = null; }
        if (sup !== undefined) this.support = Object.assign(decodeSupport(sup), { at: this.now() });
        this.using = this.choose();
        this.fails = 0;
        this.keep(this.using);                  // (the reading shown is always the chosen source's)
        return this.using;
    }

    async poll() {
        const pref = this.opts.prefer ? this.opts.prefer() : 'auto';
        if (!this.using || this.fails >= FAILS_BEFORE_PROBE || (pref !== 'auto' && pref !== this.using)) return this.probe();
        if (pref === 'auto' && this.last && this.last.value === 0 && this.now() - this.probedAt >= ZERO_REPROBE_MS) return this.probe();
        const r = await this.tryOne(this.byKey(this.using));
        if (r) { this.fails = r.state === 'ok' ? 0 : this.fails + 1; this.keep(this.using); }
        return this.using;
    }

    /** The source's last result, when good, becomes the reading. */
    keep(key) {
        const r = key && this.results[key];
        if (r && r.state === 'ok') this.last = { value: r.value, source: key, at: r.at };
    }

    byKey(key) { return this.sources.filter((s) => s.key === key)[0] || null; }

    /** Other sources to ask from now on: the results of the ones that are gone go, and the reading (a 0 % read
     * before the tune's channel was found isn't the fuel): the next poll() gives it. */
    setSources(list) {
        this.sources.filter((s) => list.indexOf(s) < 0).forEach((s) => { delete this.results[s.key]; });
        this.last = null;
        this.sources = list;
        this.reprobe();
    }

    /** Forget the source in use: the next poll() probes every one again. */
    reprobe() { this.using = null; }

    current() { return this.last; }
}

module.exports = { SOURCES, SUPPORT, DME, SCALE, ZERO_REPROBE_MS, COPY_TOL, TYPES, decode, decodeSupport, ramSource, candidates, EthanolReader, hexOf, byKey };
