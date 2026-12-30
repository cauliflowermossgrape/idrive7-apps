// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * tank_scale - fits the fuel counted from the engine's injection signal to what leaves the tank. The tank's level comes in
 * whole litres, late, and moves with the car, so one drive can't be read from it; over many litres the two must agree.
 * Kept the same in Live Data (idrive7-apps) and Cluster functions (idrive-apps).
 *
 *   const s = new TankScale(saved);
 *   s.feed(litres, tank)   // the litres counted since the last call (not scaled; null: not known), the tank's level in l or null
 *       -> a line for the log when the level fell or the tank was filled, else null
 *   s.k                    // litres from the tank for a litre counted: 1 until FROM l have left the tank
 *   s.toJSON()             // to keep
 *
 * A span runs from a fall of the level (its edge: exact) to the last one before the tank is filled. One of SPAN l or more
 * counts on after it. A fall of more than JUMP l at once: fuel was used uncounted, a new span.
 */
const FROM = 15, SPAN = 8, JUMP = 2, FILLED = 3, MOST = 120, MIN_K = 0.8, MAX_K = 1.25, MISSES = 120;

const isNum = (v) => typeof v === 'number' && isFinite(v);

class TankScale {
    constructor(saved) {
        const s = saved && typeof saved === 'object' ? saved : {}, num = (v, d) => (isNum(v) && v >= 0 ? v : d);
        this.low = num(s.low, null);        // the lowest level since the tank was filled
        this.start = num(s.start, null);    // the span's first edge; null: none yet
        this.l = num(s.l, 0);               // counted since it
        this.edge = num(s.edge, 0);         // counted up to its last edge
        this.tank = num(s.tank, 0);         // the spans before it: litres from the tank,
        this.counted = num(s.counted, 0);   // and counted
        this.missed = 0;
        this.k = 1;
        this._fit();
    }

    /* The span's litres from the tank. */
    _drop() { return this.start === null ? 0 : this.start - this.low; }

    _fit() {
        const d = this.tank + this._drop(), l = this.counted + (this.start === null ? 0 : this.edge), k = l > 0 ? d / l : 0;
        this.k = d >= FROM && k >= MIN_K && k <= MAX_K ? k : 1;
    }

    /* The span is over: counted on when long enough, the older ones less and less. */
    _close() {
        const d = this._drop();
        if (d >= SPAN) {
            this.tank += d; this.counted += this.edge;
            if (this.tank > MOST) { this.counted *= MOST / this.tank; this.tank = MOST; }
        }
        this.start = null; this.l = 0; this.edge = 0;
        this._fit();
    }

    feed(litres, tank) {
        if (isNum(litres)) { this.l += litres; this.missed = 0; } else if (++this.missed === MISSES) this._close();
        if (!isNum(tank)) return null;
        if (this.low === null) { this.low = tank; return null; }
        if (tank >= this.low + FILLED) {
            const was = this.low;
            this._close(); this.low = tank;
            return 'tank filled: ' + was + ' -> ' + tank + ' l, ' + this._words();
        }
        if (tank >= this.low) return null;
        const jump = this.low - tank;
        if (jump > JUMP) this._close();
        this.low = tank;
        if (this.start === null) { this.start = tank; this.l = 0; this.edge = 0; } else { this.edge = this.l; this._fit(); }
        return 'tank ' + tank + ' l: ' + this._drop() + ' l left it, ' + this.edge.toFixed(2) + ' l counted; ' + this._words();
    }

    _words() { return 'in all ' + (this.tank + this._drop()).toFixed(0) + ' l to ' + (this.counted + this.edge).toFixed(2) + ' l, scale ' + this.k.toFixed(3); }

    toJSON() { return { low: this.low, start: this.start, l: this.l, edge: this.edge, tank: this.tank, counted: this.counted }; }
}

module.exports = { TankScale };
