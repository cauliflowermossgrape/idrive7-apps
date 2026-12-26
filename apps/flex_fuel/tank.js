'use strict';
// SPDX-License-Identifier: MIT
/**
 * tank.js - the fuel tank's size, learned from the fuel level the instrument cluster reports (KombiIF
 * statusRangeTankStatus.fluidLevelFuelTank, litres). The car reports no capacity of its own, so:
 *
 *   - A level the cluster holds (within SAME_L for HOLD_MS, at least 2 readings) counts; sloshing doesn't.
 *   - The tank holds at least the highest such level ever seen: maxL.
 *   - That is its size once a fill-up was seen: a held level FILL_L or more above the one held before it (also
 *     across restarts: the last held level is kept). Until then size() is null and the setting is used.
 *     A partial fill-up gives a size too small, but the next fuller one raises it: it only goes up.
 *
 *   const t = new TankLearner(file, { fs, log, now }).load()
 *   t.feed(litres, at)   -> true when the learned size changed
 *   t.size()             -> litres, or null (not learned yet)
 *   t.state()            -> { maxL, filled, lastL }
 *   t.forget()           starts learning afresh (another car, a wrong value)
 *   opts.onFill({ at, from, to })  at every fill-up seen (the held levels before and after it, litres)
 */
const SAME_L = 1.5;            // a level within this of the held one is the same level (sloshing, rounding)
const HOLD_MS = 20 * 1000;     // ... for this long, to count
const FILL_L = 8;              // a rise this big between two held levels is a fill-up
const MIN_L = 25, MAX_L = 150; // tank sizes outside these aren't believed

class TankLearner {
    constructor(file, opts) {
        this.file = file;
        this.fs = (opts && opts.fs) || require('fs');
        this.log = opts && opts.log;
        this.now = (opts && opts.now) || Date.now;
        this.onFill = (opts && opts.onFill) || null;    // ({ at, from, to }) at every fill-up seen (Station Truth)
        this.maxL = null;       // highest held level
        this.filled = false;    // a fill-up was seen
        this.lastL = null;      // the last held level (kept across restarts)
        this.run = null;        // the level being watched: { lo, hi, from, last, n, held }
    }

    load() {
        try {
            const d = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
            const ok = (x) => typeof x === 'number' && x > 0 && x < MAX_L;
            this.maxL = ok(d.maxL) ? d.maxL : null;
            this.filled = d.filled === true;
            this.lastL = ok(d.lastL) ? d.lastL : null;
        } catch (e) { /* first start */ }
        return this;
    }

    save() {
        try { this.fs.writeFileSync(this.file, JSON.stringify({ v: 1, maxL: this.maxL, filled: this.filled, lastL: this.lastL })); } catch (e) {
            if (this.log) this.log.warn('tank: ' + e.message);
        }
    }

    feed(l, at) {
        if (typeof l !== 'number' || !isFinite(l) || l <= 0 || l >= MAX_L) return false;
        at = at || this.now();
        const r = this.run;
        if (r && Math.max(r.hi, l) - Math.min(r.lo, l) <= SAME_L && at >= r.last) {
            r.lo = Math.min(r.lo, l); r.hi = Math.max(r.hi, l); r.last = at; r.n++;
        } else this.run = { lo: l, hi: l, from: at, last: at, n: 1, held: false };
        const h = this.run;
        if (h.held || h.n < 2 || h.last - h.from < HOLD_MS) return false;
        // the level is held: count it once
        h.held = true;
        const level = Math.round(h.lo);
        const before = this.size();
        if (this.lastL !== null && level - this.lastL >= FILL_L) {
            if (!this.filled && this.log) this.log.info('tank: fill-up seen (' + this.lastL + ' -> ' + level + ' l)');
            this.filled = true;
            if (this.onFill) { try { this.onFill({ at, from: this.lastL, to: level }); } catch (e) { if (this.log) this.log.warn('tank: ' + e.message); } }
        }
        if (this.maxL === null || level > this.maxL) this.maxL = level;
        this.lastL = level;
        this.save();
        const after = this.size();
        if (after !== before && this.log) this.log.info('tank size learned: ' + after + ' l');
        return after !== before;
    }

    size() { return this.filled && this.maxL >= MIN_L ? this.maxL : null; }

    state() { return { maxL: this.maxL, filled: this.filled, lastL: this.lastL }; }

    forget() {
        this.maxL = null; this.filled = false; this.run = null;   // (lastL stays: the next fill-up is seen from it)
        this.save();
        if (this.log) this.log.info('tank size forgotten: learning again');
    }
}

module.exports = { TankLearner, SAME_L, HOLD_MS, FILL_L, MIN_L };
