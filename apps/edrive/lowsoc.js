'use strict';
/**
 * lowsoc.js - eDrive: Sport at a low charge, for a plug-in hybrid (setting "lowSocMode", off by default; issue #178). The
 * car leaves Electric for Hybrid by itself only once the electric range is used up; this switches it to the Sport mode
 * chosen once the charge eDrive shows falls to the level set (lowSocAt), so some charge is kept (climate while parked,
 * a low-emission zone later on). The combustion engine then does most of the work; the car's own strategy does the rest.
 *
 * Once per drive cycle (as batterycontrol.js: the car drive-ready, state 10, after it was below "starting"), only from
 * the modes chosen (lowSocFrom: Electric and Hybrid, or one of them), never from Battery Control or a Sport mode. The
 * switch goes through batterycontrol.js's FES proxy (one FES watch in the app) and is confirmed from the car's mode; at
 * most TRIES requests TRY_MS apart. Done (switched, or the driver chose another mode after a request, or given up): nothing
 * more until the next start, so a driver who goes back to Electric or Hybrid stays there. Each step logged.
 *
 *   const low = new LowSoc({ bc, settings, log }); low.state(n); low.soc(pct, t); low.wantsSoc() (read the charge now)
 */
const TARGETS = { sport: 'PHEV_SPORT_STANDARD', sportInd: 'PHEV_SPORT_INDIVIDUAL', sportPlus: 'PHEV_SPORT_PLUS' };
const FROM = { both: /^PHEV_(ELECTRIC|HYBRID)_/, electric: /^PHEV_ELECTRIC_/, hybrid: /^PHEV_HYBRID_/ };
const TRIES = 3, TRY_MS = 5000, SOC_FRESH_MS = 60000;

class LowSoc {
    constructor(o) {
        this.bc = o.bc; this.settings = o.settings; this.log = o.log;
        this.now = o.now || (() => Date.now());
        this.fresh = o.fresh || (() => process.uptime() < 180);
        this.cond = undefined; this.armed = false; this.cycle = null; this.last = null; this.timer = null;
        if (this.bc && this.bc.onMode) this.bc.onMode((m) => this.mode(m));
    }

    target() { return TARGETS[this.settings.get('lowSocMode')] || null; }
    limit() { const n = Number(this.settings.get('lowSocAt')); return n >= 5 && n <= 80 ? n : 20; }
    from(m) { return !!m && (FROM[this.settings.get('lowSocFrom')] || FROM.both).test(m); }

    /** The car's state (kit/condition.js numbers), as batterycontrol.js counts drive cycles. */
    state(n) {
        const first = this.cond === undefined;
        this.cond = n;
        if (n !== undefined && n < 8) { this.armed = true; this.cycle = null; }
        if (n === 10 && (this.armed || (first && this.fresh()))) { this.armed = false; this.cycle = { tries: 0, lastT: 0, done: false }; this.kick(); }
    }

    /** True while the charge should be read: the feature on, this drive's switch still to come, the car in a mode it leaves. */
    wantsSoc() { const c = this.cycle; return !!(this.target() && c && !c.done && this.bc.phev && this.from(this.bc.mode)); }

    /** The charge eDrive shows (%), read at t. */
    soc(pct, t) { if (typeof pct === 'number' && isFinite(pct)) { this.last = [t || this.now(), pct]; this.kick(); } }

    mode(m) {
        const c = this.cycle;
        if (!c || c.done || !c.tries) return this.kick();
        if (m === c.to) { c.done = true; this.log.info('low charge: ' + m + ' (the car reports it after ' + c.tries + (c.tries === 1 ? ' request)' : ' requests)')); }
        else if (m !== c.fromMode) { c.done = true; this.log.info('low charge: the driver chose ' + m + ', left as it is'); }
    }

    kick() {
        const c = this.cycle, to = this.target();
        if (!c || c.done || !to || !this.bc.phev || !this.from(this.bc.mode)) return;
        const t = this.now(), s = this.last;
        if (!s || t - s[0] > SOC_FRESH_MS || s[1] > this.limit()) return;
        if (c.tries >= TRIES) { c.done = true; this.log.warn('low charge: the car didn\'t take ' + to + ' after ' + c.tries + ' requests (mode ' + this.bc.mode + ')'); return; }
        if (c.tries && t - c.lastT < TRY_MS) return this.later();
        c.tries++; c.lastT = t; c.to = to; c.fromMode = this.bc.mode;
        this.log.info('low charge: ' + s[1].toFixed(1) + ' % (at most ' + this.limit() + ' %), switching ' + this.bc.mode + ' to ' + to + ' (request ' + c.tries + ')');
        this.bc.write(to).catch((e) => { if (this.bc.mode !== to) this.log.warn('low charge: ' + (e && e.message || e)); });
        this.later();
    }

    later() { clearTimeout(this.timer); this.timer = setTimeout(() => this.kick(), TRY_MS); if (this.timer.unref) this.timer.unref(); }
    stop() { clearTimeout(this.timer); this.timer = null; }
}

module.exports = { LowSoc, TARGETS, TRIES, TRY_MS };
