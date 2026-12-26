'use strict';
// SPDX-License-Identifier: MIT
/**
 * bm3find.js - finds where bootmod3 keeps the ethanol content, by reading only. bootmod3's own channel ("bootmod3
 * Flex Ethanol %") has no public address, but its CustomROM keeps its controls in a small block whose place is known
 * per bootmod3 build (bm3_blocks.js: the map switch is at its + 0x006). The ethanol value may sit in it too.
 *
 *   1. identify(): bootmod3's marker (bm3_blocks.MARKER, 255 bytes) -> its build (ROM token) -> the block's base
 *   2. scan(gaugeE): the block read (BLOCK_SIZE bytes), every place and way of storing (ethanol.js TYPES) that reads
 *      within TOLERANCE of what the flex gauge shows (gaugeE, the value set by hand) is a candidate. The first scan
 *      lists them; each later one keeps only those that match its own gauge value
 *   3. a single candidate left, after gauge values TO_CONFIRM % apart (a fill-up in between), is the place:
 *      found = { address, type }, kept in the file; Flex Fuel then reads that address alone (ethanol.js RAM source)
 *
 * A scan must only use a gauge value that is true now: the app scans shortly after the value set by hand changes
 * (the driver just read the gauge), never on an old one, or the right place would be thrown out after a fill-up.
 *
 *   watch()  between looks: the candidates read again; within WATCH_MS of the last look (the same drive: no fill-up
 *            since) one that drifts more than DRIFT from the gauge value is dropped; one that moves (a live value:
 *            a sensor's reading wobbles, a setting never does) is marked. ranked(): live ones first, then those
 *            with a fraction (a measured value), with their value now: the driver can pick() the one that follows
 *            the flex gauge. Or, by itself: after AUTO_READS watched reads, exactly one place live (moved at least
 *            AUTO_MOVES times, every value within DRIFT of the gauge value) is taken (found.auto): sensors wobble,
 *            settings don't. Two or more live: it waits (a fill-up's value decides).
 *
 *   lookAgain(set)  the place set by hand in bm3_ram.js (its address) reads wrong, e.g. after a bootmod3 update: start
 *            from nothing, the build read anew. Kept: from then on place(set) is the one found here, null until then
 *   place(set)  which place to read: 'set' (the one in bm3_ram.js), { address, type } (found here) or null (none yet)
 *
 *   const f = new Bm3Finder(read, { file, fs, now, log }).load()
 *     read({ sid: 0x23, data }) -> Promise of the reply bytes (null: no answer, undefined: not sent)
 *   await f.scan(gaugeE)   -> f.status()   { state, rom, base, count, sample: [{ address, type, value }], found, why }
 */
const { MARKER, BLOCK_SIZE, baseOf } = require('./bm3_blocks');
const { TYPES } = require('./ethanol');

const MARKER_SIZE = 0xFF;
const PIECES = [0x40, 0x10, 0x04];          // read sizes tried, largest first (some DMEs refuse long reads)
const TOLERANCE = 1.5;                       // % between the gauge and a candidate
const TO_CONFIRM = 3;                        // % the gauge values must span before a single candidate is the place
const WATCH_MS = 30 * 60 * 1000;             // watched this long after a look (the same drive)
const DRIFT = 2.5;                           // % a watched candidate may stray from the gauge value
const AUTO_READS = 12, AUTO_MOVES = 2;       // watched reads before it picks by itself, and how often the one moved

const hex = (n) => '0x' + (n >>> 0).toString(16).toUpperCase();

/** The bootmod3 build in its marker's bytes: the token after "#" (MG1: "BM3_" + binary + "~|~" + "_"s + "#" + token). */
function markerRom(bytes) {
    const text = Buffer.from(bytes).toString('latin1');
    if (text.slice(0, 4) !== 'BM3_') return null;
    const m = /#([A-Z0-9]{6,})(?:_|\x00)/.exec(text) || /BM3_(R[A-Z0-9]{8,})/.exec(text);
    return m ? m[1] : null;
}

/** Every place and type in the block's bytes that reads within TOLERANCE of e: ['offset:type', ...] */
function matches(bytes, e) {
    const out = [];
    for (let at = 0; at < bytes.length; at++) {
        Object.keys(TYPES).forEach((k) => {
            const T = TYPES[k];
            if (at + T.size > bytes.length || (T.size > 1 && at % T.size)) return;      // wider values sit aligned
            const v = T.f(bytes.slice(at, at + T.size));
            if (isFinite(v) && Math.abs(v - e) <= TOLERANCE) out.push(at + ':' + k);
        });
    }
    return out;
}

class Bm3Finder {
    constructor(read, opts) {
        const o = opts || {};
        this.read = read;
        this.file = o.file;
        this.fs = o.fs || require('fs');
        this.log = o.log;
        this.now = o.now || Date.now;
        this.s = { rom: null, base: null, candidates: null, lo: null, hi: null, scans: 0, found: null, at: 0, e: null };
        this.why = null;
        this.busy = false;
        this.live = {};             // candidate -> { now, min, max, moves }
        this.reads = 0;             // watched reads since the last look
    }

    load() {
        try {
            const j = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
            if (j && typeof j === 'object') this.s = Object.assign(this.s, j);
        } catch (e) { /* none yet */ }
        // (kept by 0.8.0, which didn't note the gauge value: its one value, when it had one)
        if ((this.s.e === null || this.s.e === undefined) && this.s.lo !== null && this.s.lo === this.s.hi) this.s.e = this.s.lo;
        return this;
    }

    save() { try { this.fs.writeFileSync(this.file, JSON.stringify(this.s)); } catch (e) { if (this.log) this.log.warn('bm3find: ' + e.message); } }

    /** n bytes from address, in the largest pieces the DME takes; throws with why. */
    async bytes(address, n) {
        const refused = [];
        for (const piece of PIECES) {
            const out = [];
            let ok = true;
            for (let at = 0; at < n && ok; at += piece) {
                const k = Math.min(piece, n - at), a = (address + at) >>> 0;
                const r = await this.read({ sid: 0x23, data: [0x14, (a >>> 24) & 0xFF, (a >>> 16) & 0xFF, (a >>> 8) & 0xFF, a & 0xFF, k] });
                if (r === undefined) throw new Error('cancelled');
                if (!r) throw new Error('the DME didn\'t answer');
                if (r[0] === 0x7F) { refused.push(piece + ' bytes: NRC ' + r[2]); ok = false; break; }
                if (r[0] !== 0x63 || r.length !== k + 1) throw new Error('unexpected reply');
                for (let i = 1; i < r.length; i++) out.push(r[i]);
            }
            if (ok) return out;
        }
        throw new Error('the DME refuses memory reads (' + refused.join(', ') + ')');
    }

    async identify() {
        const m = await this.bytes(MARKER, MARKER_SIZE);
        const rom = markerRom(m);
        if (!rom) throw new Error('no bootmod3 marker (is this a bootmod3 CustomROM?)');
        this.s.rom = rom;
        this.s.base = baseOf(rom);
        if (this.s.base === null) throw new Error('bootmod3 build ' + rom + ': its block isn\'t known yet');
    }

    /** One look at the block with the gauge's value now. */
    async scan(gaugeE) {
        if (this.busy || this.s.found || !(gaugeE >= 0 && gaugeE <= 100)) return this.status();
        this.busy = true;
        try {
            if (this.s.base === null || this.s.base === undefined) await this.identify();
            const bytes = await this.bytes(this.s.base, BLOCK_SIZE);
            const now = matches(bytes, gaugeE);
            this.s.candidates = this.s.candidates ? this.s.candidates.filter((c) => now.indexOf(c) >= 0) : now;
            this.s.lo = this.s.lo === null ? gaugeE : Math.min(this.s.lo, gaugeE);
            this.s.hi = this.s.hi === null ? gaugeE : Math.max(this.s.hi, gaugeE);
            this.s.scans++; this.s.at = this.now(); this.s.e = gaugeE;
            this.live = {}; this.reads = 0;
            this.note(bytes);
            this.sample = this.s.candidates.slice(0, 6).map((c) => {
                const [at, type] = c.split(':'), T = TYPES[type];
                return { address: this.s.base + Number(at), type, value: Math.round(T.f(bytes.slice(Number(at), Number(at) + T.size)) * 10) / 10 };
            });
            // one place left (types that read the same byte the same way, a 1-byte value and the top of a
            // 2-byte one, count as one: the narrowest is taken), after gauge values apart: that's it
            const places = this.s.candidates.map((c) => c.split(':')[0]).filter((x, i, all) => all.indexOf(x) === i);
            if (places.length === 1 && this.s.hi - this.s.lo >= TO_CONFIRM) {
                const at = places[0], type = this.s.candidates.map((c) => c.split(':')[1]).sort((x, y) => TYPES[x].size - TYPES[y].size)[0];
                this.s.found = { address: this.s.base + Number(at), type };
                if (this.log) this.log.info('bm3find: E% at ' + hex(this.s.found.address) + ' (' + type + ')');
            }
            this.why = null;
            this.save();
        } catch (e) {
            this.why = e.message;
        }
        this.busy = false;
        return this.status();
    }

    /** Each candidate's value in these bytes of the block: kept as now / lowest / highest / how often it moved. */
    note(bytes) {
        (this.s.candidates || []).forEach((c) => {
            const [at, type] = c.split(':'), T = TYPES[type], v = Math.round(T.f(bytes.slice(Number(at), Number(at) + T.size)) * 100) / 100;
            const l = this.live[c];
            if (!l) this.live[c] = { now: v, min: v, max: v, moves: 0 };
            else { if (v !== l.now) l.moves++; l.now = v; l.min = Math.min(l.min, v); l.max = Math.max(l.max, v); }
        });
    }

    /** The candidates read again (same drive as the last look): those straying from the gauge value go.
     * opts.peek: only their values now (the Find page, also once a place is found): nothing dropped or picked. */
    async watch(opts) {
        const s = this.s, peek = !!(opts && opts.peek);
        if (this.busy || (s.found && !peek) || !s.candidates || !s.candidates.length) return this.status();
        const prune = !peek && typeof s.e === 'number' && this.now() - s.at <= WATCH_MS;
        this.busy = true;
        try {
            const offs = s.candidates.map((c) => Number(c.split(':')[0]));
            const lo = Math.min.apply(null, offs), hi = Math.min(BLOCK_SIZE, Math.max.apply(null, offs) + 4);
            const part = await this.bytes(s.base + lo, hi - lo), bytes = new Array(lo).fill(0).concat(part);
            if (prune) s.candidates = s.candidates.filter((c) => {
                const [at, type] = c.split(':'), T = TYPES[type];
                if (Number(at) + T.size > bytes.length) return true;
                return Math.abs(T.f(bytes.slice(Number(at), Number(at) + T.size)) - s.e) <= DRIFT;
            });
            this.note(bytes);
            if (!peek) { this.reads++; this.autoPick(); }
            this.why = null;
            this.save();
        } catch (e) { this.why = e.message; }
        this.busy = false;
        return this.status();
    }

    /** Exactly one place live near the gauge value, after enough reads: that's it. */
    autoPick() {
        const s = this.s;
        if (s.found || this.reads < AUTO_READS || typeof s.e !== 'number') return null;
        const near = (v) => typeof v === 'number' && Math.abs(v - s.e) <= DRIFT;
        const live = (s.candidates || []).filter((c) => { const l = this.live[c]; return l && l.moves >= AUTO_MOVES && near(l.min) && near(l.max); });
        const places = live.map((c) => c.split(':')[0]).filter((x, i, all) => all.indexOf(x) === i);
        if (places.length !== 1) return null;
        // (types reading the same place read the same value there, a 1-byte one and the top of a 2-byte one whose
        // other byte is 0: the narrowest, which reads nothing beside it)
        const at = places[0], type = live.filter((c) => c.split(':')[0] === at).map((c) => c.split(':')[1])
            .sort((x, y) => TYPES[x].size - TYPES[y].size)[0];
        s.found = { address: s.base + Number(at), type, auto: true };
        if (this.log) this.log.info('bm3find: E% taken at ' + hex(s.found.address) + ' (' + type + '): the one live value');
        return s.found;
    }

    /** The candidates, likeliest first: moving (live), then with a fraction (measured), then the rest. */
    ranked() {
        const s = this.s;
        return (s.candidates || []).map((c) => {
            const [at, type] = c.split(':'), l = this.live[c] || {};
            return { key: c, address: s.base + Number(at), type, now: l.now, min: l.min, max: l.max, moves: l.moves || 0,
                fraction: typeof l.now === 'number' && Math.abs(l.now - Math.round(l.now)) > 0.04 };
        }).sort((a, b) => (b.moves > 0) - (a.moves > 0) || b.fraction - a.fraction || TYPES[b.type].size - TYPES[a.type].size || a.address - b.address);
    }

    /** The driver picked the one that follows the flex gauge. */
    pick(key) {
        if (!(this.s.candidates || []).some((c) => c === key)) return null;
        const [at, type] = key.split(':');
        this.s.found = { address: this.s.base + Number(at), type, picked: true };
        if (this.log) this.log.info('bm3find: E% picked at ' + hex(this.s.found.address) + ' (' + type + ')');
        this.save();
        return this.s.found;
    }

    /** Start again (another bootmod3 build, or a wrong value set by hand). */
    forget() { this.s = { rom: null, base: null, candidates: null, lo: null, hi: null, scans: 0, found: null, at: 0, e: null }; this.sample = []; this.live = {}; this.why = null; this.save(); }

    /** Instead of the address set in bm3_ram.js: look for the place, from nothing. */
    lookAgain(set) { this.forget(); this.s.over = set; this.save(); }

    /** The place to read. One found before an address was set, or instead of another one, doesn't replace it. */
    place(set) { return typeof set === 'number' && this.s.over !== set ? 'set' : this.s.found; }

    status() {
        const s = this.s, n = s.candidates ? s.candidates.length : null;
        const places = s.candidates ? s.candidates.map((c) => c.split(':')[0]).filter((x, i, all) => all.indexOf(x) === i).length : null;
        const state = s.found ? 'found' : this.why ? 'error' : n === null ? 'not yet' : n === 0 ? 'none' : places === 1 ? 'one' : 'many';
        return { state, rom: s.rom, base: s.base, count: places, sample: this.sample || [], found: s.found, why: this.why, scans: s.scans,
            span: s.lo === null ? 0 : s.hi - s.lo, at: s.at };
    }
}

module.exports = { Bm3Finder, markerRom, matches, MARKER_SIZE, TOLERANCE, TO_CONFIRM, WATCH_MS, DRIFT, AUTO_READS, AUTO_MOVES, hex };
