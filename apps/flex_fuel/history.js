'use strict';
// SPDX-License-Identifier: MIT
/**
 * history.js - the readings kept over time, in the app's data folder (ethanol-history.json).
 *
 *   const h = new History(file, { fs, log, now })
 *   h.load()
 *   h.add(e, at)      keeps a reading when it moved by STEP % or more, or MAX_GAP has passed since the last kept one
 *   h.since(ms)       [[at, e], ...] kept from that time on, oldest first
 *   h.save()          writes the file (at most once every SAVE_MS from add(); flush() writes now)
 *
 * At most MAX_POINTS readings, none older than MAX_AGE: a year of history in a few dozen KB.
 */
const STEP = 1;                         // %
const MAX_GAP = 10 * 60 * 1000;         // a reading every 10 minutes while it stays the same
const MAX_POINTS = 3000;
const MAX_AGE = 365 * 24 * 3600 * 1000;
const SAVE_MS = 30 * 1000;

class History {
    constructor(file, opts) {
        this.file = file;
        this.fs = (opts && opts.fs) || require('fs');
        this.log = opts && opts.log;
        this.now = (opts && opts.now) || Date.now;
        this.points = [];
        this.dirty = false;
        this.savedAt = 0;
    }

    load() {
        try {
            const d = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
            this.points = Array.isArray(d.points) ? d.points.filter((p) => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1])) : [];
        } catch (e) { this.points = []; }       // first start, or a broken file: start again
        return this;
    }

    add(e, at) {
        if (typeof e !== 'number' || !isFinite(e)) return false;
        at = at || this.now();
        const last = this.points[this.points.length - 1];
        if (last && at < last[0]) return false;                         // the clock went back: skip
        if (last && Math.abs(e - last[1]) < STEP && at - last[0] < MAX_GAP) return false;
        this.points.push([at, e]);
        const oldest = at - MAX_AGE;
        while (this.points.length && (this.points.length > MAX_POINTS || this.points[0][0] < oldest)) this.points.shift();
        this.dirty = true;
        if (at - this.savedAt >= SAVE_MS) this.save();
        return true;
    }

    since(ms) { return this.points.filter((p) => p[0] >= ms); }

    save() {
        if (!this.dirty) return;
        try {
            this.fs.writeFileSync(this.file, JSON.stringify({ v: 1, points: this.points }));
            this.dirty = false;
            this.savedAt = this.now();
        } catch (e) { if (this.log) this.log.warn('history: ' + e.message); }
    }

    flush() { this.save(); }
}

module.exports = { History, STEP, MAX_GAP, MAX_POINTS };
