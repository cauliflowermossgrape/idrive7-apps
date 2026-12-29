'use strict';
/**
 * motion.js - what moves on the pages, by the clock: the blade sliding to the chosen row, the valves turning, the
 * car's lamps and a band of light when the DME took another map. step(v, now) gives v.fx (ui.js) and whether the next
 * frame is wanted soon: with nothing moving the page is drawn a few times a second only.
 */
const { choices } = require('./ui');

const MAP_MS = 1300, TURN_MS = 900;
const BURN_MS = 8000;       // the flames on Burbles: this long after the page opened or the choice changed, then the page rests
const ease = (p) => { p = Math.max(0, Math.min(1, p)); return p * p * (3 - 2 * p); };

class Motion {
    constructor() { this.t = 0; this.page = null; this.pos = 0; this.show = 0; this.angle = null; this.from = 0; this.to = 0; this.turnT = 0; this.map = undefined; this.mapT = -1e9; this.level = null; this.burnT = 0; }

    /** open: where the valves should be, 0..1 */
    step(v, now, open, animate) {
        const dt = Math.min(200, Math.max(0, now - this.t)), c = choices(v), sel = c ? c.sel : null, fresh = v.page !== this.page || !this.t;
        this.t = now; this.page = v.page;
        let soon = false;
        // the blade: where it belongs at once on a page just opened, else it slides there
        const k = animate ? 1 - Math.exp(-dt / 75) : 1, to = sel == null ? 0 : 1;
        if (fresh || (sel != null && this.show < 0.05)) this.pos = sel == null ? this.pos : sel;
        else if (sel != null) { this.pos += (sel - this.pos) * k; if (Math.abs(sel - this.pos) < 0.004) this.pos = sel; else soon = true; }
        if (fresh) this.show = to;
        else { this.show += (to - this.show) * k; if (Math.abs(to - this.show) < 0.01) this.show = to; else soon = true; }
        // the valves: a turn of its own length, slow at both ends
        if (this.angle === null || !animate) { this.angle = this.from = this.to = open; this.turnT = -1e9; }
        else if (open !== this.to) { this.from = this.angle; this.to = open; this.turnT = now; }
        const p = (now - this.turnT) / TURN_MS;
        this.angle = p >= 1 ? this.to : this.from + (this.to - this.from) * ease(p);
        const turning = p < 1 && this.from !== this.to;
        // another map than the one before: the lamps and the band of light
        const map = v.tune && !v.tune.busy ? v.tune.map : undefined;
        if (map !== undefined && map !== null) {
            if (this.map !== undefined && this.map !== null && map !== this.map && v.page === 'Engine Map' && animate) this.mapT = now;
            this.map = map;
        }
        const q = (now - this.mapT) / MAP_MS, on = v.page === 'Engine Map' && q >= 0 && q < 1;
        const m = v.tune || {}, level = m.tuner === 'mgf' ? m.slot : m.targetAgg;
        if (fresh || level !== this.level) { this.level = level; this.burnT = now; }
        const burning = v.page === 'Burbles' && animate && level > 0 && now - this.burnT < BURN_MS;
        soon = soon || (turning && v.page === 'Exhaust Flap') || on || burning || !!(m.busy || v.busy || (v.xdrive && v.xdrive.busy) || (v.log && v.log.busy));
        return { soon, fx: { s: now / 1000 % 3600, pos: this.pos, show: this.show, angle: this.angle, moving: turning ? Math.sin(Math.PI * p) : 0, sweep: on ? q : 0, lamp: on ? Math.pow(Math.sin(Math.PI * ease(q)), 0.7) : 0, animate, burning } };
    }
}

module.exports = { Motion, MAP_MS, TURN_MS, BURN_MS };
