'use strict';
/**
 * tops.js - the highest torque and power each gauge has shown, kept over a restart (issue #361): their scales start at
 * a B58's (600 Nm, 300 kW) and grow with what the car makes, so a stronger car's stay grown. Kept in the car's units
 * (Nm, kW) in data/tops.json, written only when one passes the next ten. One reading alone doesn't count (a bad one
 * would stay for good; the same one drawn again is still one), nor anything over MAX. Choosing the gauge's value again forgets it.
 */
const fs = require('fs');
const UNITS = require('./units');

const MAX = { Nm: 2500, kW: 2000 }, STEP = 10;

class Tops {
    constructor(file, log) {
        this.file = file; this.log = log; this.last = {}; this.top = {};
        let saved = null;
        try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { /* none yet */ }
        if (saved && typeof saved === 'object') Object.keys(saved).forEach((k) => { if (saved[k] > 0 && saved[k] <= MAX.Nm) this.top[k] = saved[k]; });
    }

    /** { base, k } of a torque or power unit as shown (lb-ft, hp, PS too), or null. */
    static unit(u) { if (MAX[u]) return { base: u, k: 1 }; const b = UNITS.back(u); return b && MAX[b.base] ? b : null; }

    /** The top kept for value key, in the shown unit u; null: none, or another kind of value. */
    get(key, u) { const c = Tops.unit(u); return c && this.top[key] ? this.top[key] * c.k : null; }

    /** A reading n (in u) of value key. */
    feed(key, u, n) {
        const c = Tops.unit(u);
        if (!c || !isFinite(n)) return;
        const v = n / c.k;
        if (v === this.last[key]) return;           // the same reading drawn again
        const both = Math.min(v, this.last[key] === undefined ? -Infinity : this.last[key]), was = this.top[key] || 0;
        this.last[key] = v;
        if (both <= was || both > MAX[c.base]) return;
        this.top[key] = both;
        if (Math.floor(both / STEP) > Math.floor(was / STEP)) this._save();
    }

    forget(key) { delete this.last[key]; if (this.top[key] !== undefined) { delete this.top[key]; this._save(); } }

    _save() { try { fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.top)); fs.renameSync(this.file + '.tmp', this.file); } catch (e) { this.log.warn('save tops: ' + e); } }
}

module.exports = { Tops };
