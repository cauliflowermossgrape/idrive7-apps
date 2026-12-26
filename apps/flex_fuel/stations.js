'use strict';
// SPDX-License-Identifier: MIT
/**
 * stations.js - Station Truth: what each fuel station really sold you, measured by the car.
 *
 * The ethanol in the station's fuel, from the blend sums worked backwards. At a fill-up (tank.js sees the fuel
 * level held FILL_L or more above the level held before it) the tank held F litres at E% b (the last reading
 * before the fill) and holds T litres after it; once the new fuel has reached the sensor (DRIVE_MS of driving,
 * then readings that agree within SETTLE_E for SETTLE_MS) it reads a. The fuel added, T - F litres, was then
 *
 *     x = (a * T - b * F) / (T - F)   % ethanol
 *
 * with an uncertainty from the fuel gauge (LEVEL_ERR litres each side) and the sensor (READ_ERR %), added in
 * quadrature: dx/da = T / A, dx/db = -F / A, dx/dT = (a - x) / A, dx/dF = (x - b) / A, A = T - F.
 * Only fills of MIN_ADD litres or more of one fuel are measured (a small top-up gives a range too wide to say
 * anything); a mixed fill (E85 and pump fuel together) is kept but not measured.
 *
 * The station: where the car stood at the fill-up (position.js, the navigation's GPS fix), kept with the fill.
 * A fill within NEAR_M of an earlier one is the same station: its brand, number and fuel are picked by
 * themselves. At a new place the driver picks the brand from BRANDS on the Stations page (the number then
 * tells two of the same brand apart: the next free one for a new place); without a fix (no GPS, a garage) the
 * last station picked is offered first and the driver can change it.
 *
 * Timing: Pull Guard's pulls (pullguard.js; each keeps its mean ignition angle above 2500 rpm, ign, and its E%)
 * between this fill and the next belong to this fill's fuel. Against the pulls of other fills at a similar E%
 * (within TIMING_E), a station's fuel that makes the DME pull timing shows as fewer degrees.
 *
 *   const s = new StationLog(file, { fs, log, now }).load()
 *   s.fill({ at, from, to, pos })    tank.js saw a fill-up (litres held before and after; pos: { lat, lon } or none)
 *   s.reading(e, at)                 a sensor reading of E% (not one set by hand, not the demo)
 *   s.drive(ms)                      the car drove this long (counted once a fill waits for its reading)
 *   s.set(id, { brand, n, kind })    what the driver picked for a fill
 *   s.pending()                      the newest fill, or null
 *   s.stations(pulls, here)          [{ key, brand, n, name, kind, fills, measured, e, err, last, timing, pos, m }], most used
 *                                    first (m: metres from here, a { lat, lon }, when both are known)
 *   s.near(pos)                      the earlier fill at that place (within NEAR_M), or null
 *   s.fills                          newest first: { id, at, from, to, before, after, brand, n, kind, state, e, err, why }
 */
const FILL_L = 8;                         // as tank.js
const MIN_ADD = 15;                       // litres of one fuel, to measure it
const DRIVE_MS = 4 * 60 * 1000;           // driving after the fill before a reading counts (the line holds the old fuel)
const SETTLE_MS = 90 * 1000;              // readings that agree over this long
const SETTLE_E = 1.5;                     // ... within this many %
const LEVEL_ERR = 2;                      // litres, the fuel gauge's (rounding, slosh)
const READ_ERR = 2;                       // %, the sensor's
const BEFORE_MAX_MS = 14 * 24 * 3600 * 1000;  // a reading older than this before a fill isn't trusted
const KEEP = 200;
const TIMING_E = 8;                       // pulls of other fills within this many % E compare
const BRANDS = ['Shell', 'BP', 'Esso', 'Exxon', 'Mobil', 'Chevron', 'Texaco', 'Sunoco', 'Marathon', 'Valero', 'Phillips 66',
    'Speedway', 'Circle K', 'Sheetz', 'Wawa', 'QuikTrip', 'Costco', 'Kroger', 'Aral', 'Total', 'Jet', 'Q8', 'OMV', 'Other'];
const KINDS = { e85: 'E85', pump: 'pump fuel', mixed: 'both' };
const NEAR_M = 150;                       // a fill-up this close to an earlier one: the same station
const { distance } = require('./position');

const isNum = (x) => typeof x === 'number' && isFinite(x);
const r1 = (x) => Math.round(x * 10) / 10;
const median = (a) => { const s = a.slice().sort((p, q) => p - q); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const mean = (a) => a.reduce((p, q) => p + q, 0) / a.length;

/** The ethanol in the fuel added: { e, err } (% and its +/-), from before (F l at b %) and after (T l at a %). */
function solve(F, b, T, a) {
    const A = T - F;
    if (!(A > 0)) return null;
    const x = (a * T - b * F) / A;
    const err = Math.sqrt(Math.pow(T / A * READ_ERR, 2) + Math.pow(F / A * READ_ERR, 2)
        + Math.pow((a - x) / A * LEVEL_ERR, 2) + Math.pow((x - b) / A * LEVEL_ERR, 2));
    return { e: r1(x), err: r1(err) };
}

class StationLog {
    constructor(file, opts) {
        this.file = file;
        this.fs = (opts && opts.fs) || require('fs');
        this.log = opts && opts.log;
        this.now = (opts && opts.now) || Date.now;
        this.fills = [];
        this.last = null;            // the last sensor reading: { e, at }
        this.pick = null;            // the station picked last: { brand, n, kind }
    }

    load() {
        try {
            const d = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
            if (Array.isArray(d.fills)) this.fills = d.fills.slice(0, KEEP);
            if (d.last && isNum(d.last.e)) this.last = d.last;
            if (d.pick) this.pick = d.pick;
        } catch (e) { /* none yet */ }
        return this;
    }
    save() {
        try { this.fs.writeFileSync(this.file, JSON.stringify({ v: 1, fills: this.fills, last: this.last, pick: this.pick })); } catch (e) {
            if (this.log) this.log.warn('stations: ' + e.message);
        }
    }

    pending() { return this.fills[0] || null; }

    /** tank.js saw a fill-up: from -> to litres, both held levels. */
    fill(o) {
        const at = o.at || this.now(), from = Number(o.from), to = Number(o.to);
        if (!isNum(from) || !isNum(to) || to - from < FILL_L) return null;
        const prev = this.fills[0];
        if (prev && prev.state === 'waiting') { prev.state = 'noafter'; prev.why = 'no settled reading before the next fill-up (drive with Flex Fuel open after filling)'; }
        const before = this.last && this.last.at < at && at - this.last.at < BEFORE_MAX_MS && (!prev || this.last.at > prev.at) ? this.last : null;
        const p = this.pick || {};
        const pos = o.pos && isNum(o.pos.lat) && isNum(o.pos.lon) ? { lat: Math.round(o.pos.lat * 1e6) / 1e6, lon: Math.round(o.pos.lon * 1e6) / 1e6 } : null;
        const f = { id: at, at, from, to, pos, before, after: null, readings: [], driven: 0,
            brand: p.brand || null, n: p.n || 1, kind: p.kind || 'e85', picked: false, auto: false, state: 'waiting', e: null, err: null, why: null };
        // a known place: the station there, by itself
        const known = pos && this.near(pos);
        if (known) { f.brand = known.brand; f.n = known.n; f.kind = known.kind; f.picked = true; f.auto = true; } else if (pos && f.brand) f.n = this.numberFor(f.brand, pos);
        if (!before) { f.state = 'nobefore'; f.why = 'no E% reading from before this fill-up (open Flex Fuel before you fill up)'; }
        this.fills.unshift(f);
        this.fills = this.fills.slice(0, KEEP);
        this.check(f);
        this.save();
        if (this.log) this.log.info('stations: fill-up ' + from + ' -> ' + to + ' l' + (before ? ', E' + before.e + ' before' : ', no reading before'));
        return f;
    }

    /** the car drove ms more: counts for the newest fill while it waits for its reading */
    drive(ms) {
        const f = this.fills[0];
        if (f && f.state === 'waiting' && ms > 0) f.driven += ms;
    }

    /** a sensor reading of E% */
    reading(e, at) {
        if (!isNum(e) || e < 0 || e > 100) return;
        at = at || this.now();
        this.last = { e: r1(e), at };
        const f = this.fills[0];
        if (!f || f.state !== 'waiting' || at <= f.at || f.driven < DRIVE_MS) return;
        f.readings.push([at, r1(e)]);
        // the readings of the last SETTLE_MS: settled when they span it and agree
        const from = at - SETTLE_MS;
        const old = f.readings.filter((r) => r[0] < from);
        const keep = old.length ? [old[old.length - 1]] : [];   // (the one just before the window: does it span it)
        f.readings = keep.concat(f.readings.filter((r) => r[0] >= from));
        const vs = f.readings.map((r) => r[1]);
        if (f.readings.length >= 3 && at - f.readings[0][0] >= SETTLE_MS && Math.max.apply(null, vs) - Math.min.apply(null, vs) <= SETTLE_E) {
            f.after = { e: r1(median(vs)), at };
            f.readings = [];
            f.state = 'read';
            this.check(f);
            this.save();
            if (this.log) this.log.info('stations: E' + f.after.e + ' after the fill-up' + (isNum(f.e) ? ': the fuel added was E' + f.e + ' +/-' + f.err : ''));
        }
    }

    /** what the driver picked for a fill: { brand, n, kind } (any of them) */
    set(id, o) {
        const f = this.fills.find((x) => x.id === id);
        if (!f) return null;
        if (o.brand !== undefined) { f.brand = o.brand; if (o.n === undefined && f.pos && f.brand) f.n = this.numberFor(f.brand, f.pos, f.id); }
        if (o.n !== undefined) f.n = Math.max(1, Math.min(9, Math.round(o.n)));
        f.auto = false;
        if (o.kind !== undefined && KINDS[o.kind]) f.kind = o.kind;
        f.picked = true;
        this.pick = { brand: f.brand, n: f.n, kind: f.kind };
        this.check(f);
        this.save();
        return f;
    }

    /** the latest earlier fill with a station within NEAR_M of pos (not fill `but`) */
    near(pos, but) {
        if (!pos) return null;
        let best = null, bm = NEAR_M;
        this.fills.forEach((f) => {
            if (f.id === but || !f.pos || !f.brand) return;
            const m = distance(pos, f.pos);
            if (m <= bm) { best = f; bm = m; }
        });
        return best;
    }
    /** the number for a brand at pos: the one it has there already, else the next free one (another place) */
    numberFor(brand, pos, but) {
        const same = this.fills.filter((f) => f.id !== but && f.brand === brand);
        const here = same.find((f) => f.pos && distance(pos, f.pos) <= NEAR_M);
        if (here) return here.n;
        const used = same.filter((f) => f.pos).map((f) => f.n);
        return used.length ? Math.min(9, Math.max.apply(null, used) + 1) : 1;
    }

    /** the fill's result from what it has */
    check(f) {
        f.e = null; f.err = null;
        if (!f.before) return;
        if (!f.after) { f.why = null; return; }
        if (f.kind === 'mixed') { f.state = 'mixed'; f.why = 'E85 and pump fuel together: the two can\'t be told apart'; return; }
        if (f.to - f.from < MIN_ADD) { f.state = 'small'; f.why = 'only ' + Math.round(f.to - f.from) + ' l added: ' + MIN_ADD + ' l or more to measure'; return; }
        const r = solve(f.from, f.before.e, f.to, f.after.e);
        if (!r) return;
        if (r.e < -r.err || r.e > 100 + r.err) { f.state = 'odd'; f.why = 'the numbers don\'t add up (E' + r.e + '): a level or a reading was off'; return; }
        f.e = Math.max(0, Math.min(100, r.e)); f.err = r.err; f.state = 'done'; f.why = null;
    }

    /** each station's fills: the measured ones averaged (weighted by 1/err^2), and its pulls' timing */
    stations(pulls, here) {
        const by = new Map();
        this.fills.forEach((f) => {
            if (!f.brand) return;
            const key = f.brand + '|' + f.n + '|' + f.kind;
            if (!by.has(key)) by.set(key, { key, brand: f.brand, n: f.n, kind: f.kind, name: f.brand + (f.n > 1 ? ' ' + f.n : ''), fills: 0, measured: 0, list: [], last: f.at, ids: [] });
            const s = by.get(key);
            s.fills++; s.ids.push(f.id);
            if (f.pos && !s.pos) s.pos = f.pos;              // (the newest fill's place)
            if (f.state === 'done') { s.measured++; s.list.push(f); }
        });
        const tm = timing(this.fills, pulls || []);
        return Array.from(by.values()).map((s) => {
            if (s.list.length) {
                const w = s.list.map((f) => 1 / Math.pow(Math.max(0.5, f.err), 2)), sw = w.reduce((p, q) => p + q, 0);
                s.e = r1(s.list.reduce((p, f, i) => p + f.e * w[i], 0) / sw);
                s.err = r1(1 / Math.sqrt(sw));
                const es = s.list.map((f) => f.e);
                s.lo = Math.min.apply(null, es); s.hi = Math.max.apply(null, es);
            } else { s.e = null; s.err = null; }
            const ds = s.ids.map((id) => tm.get(id)).filter(Boolean);
            s.timing = ds.length ? { d: r1(mean(ds.map((x) => x.d))), pulls: ds.reduce((p, x) => p + x.pulls, 0), knock: r1(mean(ds.map((x) => x.knock))) } : null;
            s.m = here && s.pos ? Math.round(distance(here, s.pos)) : null;
            delete s.list; delete s.ids;
            return s;
        }).sort((p, q) => q.fills - p.fills || q.last - p.last);
    }
}

/** fill id -> { d (degrees of timing against the other fills' pulls at a similar E%), pulls, knock (mean peak) } */
function timing(fills, pulls) {
    const out = new Map();
    const ps = pulls.filter((p) => isNum(p.ign) && isNum(p.at));
    if (!ps.length) return out;
    const sorted = fills.slice().sort((p, q) => p.at - q.at);
    const owner = (at) => { let id = null; for (const f of sorted) { if (f.at <= at) id = f.id; else break; } return id; };
    const tagged = ps.map((p) => ({ p, id: owner(p.at) })).filter((x) => x.id !== null);
    sorted.forEach((f) => {
        const mine = tagged.filter((x) => x.id === f.id).map((x) => x.p);
        if (mine.length < 2) return;
        const e = median(mine.map((p) => p.e).filter(isNum));
        const others = tagged.filter((x) => x.id !== f.id && (!isNum(e) || (isNum(x.p.e) && Math.abs(x.p.e - e) <= TIMING_E))).map((x) => x.p);
        if (others.length < 3) return;
        out.set(f.id, {
            d: mean(mine.map((p) => p.ign)) - mean(others.map((p) => p.ign)), pulls: mine.length,
            knock: mean(mine.map((p) => (p.peaks && isNum(p.peaks.knock) ? p.peaks.knock : 0))),
        });
    });
    return out;
}

module.exports = { StationLog, solve, timing, BRANDS, KINDS, NEAR_M, MIN_ADD, DRIVE_MS, SETTLE_MS, SETTLE_E, LEVEL_ERR, READ_ERR, TIMING_E };
