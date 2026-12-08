'use strict';
/**
 * batterycontrol.js - eDrive: Battery Control switched on at every start, for a plug-in hybrid (setting "bcAtStart", off
 * by default; issue #178). The car starts in Hybrid each time, whatever was chosen last; this does once per drive cycle
 * what the driver would do with the car's eDrive button.
 *
 * The switch is the car's own: de.bmw.infotainment.drivingexcitement.FES fesVehicleDynamicSwitchHMI (setter), mode
 * PHEV_BATTERYCONTROL, the charge target the one already set in iDrive; the result read back from
 * statusFESVehicleDynamicSwitchHMI.actualValueModeDrivingExperience. Tested on a plug-in hybrid by the issue's reporter.
 *
 * Only when all hold: the setting on; the car drive-ready (its state 10, FAHREN) in a new drive cycle (since the car was
 * last below "starting", state 8); the car a plug-in hybrid (it reports PHEV_ modes); and its mode still the start
 * default, PHEV_HYBRID_STANDARD. Any other mode (the driver chose Electric, Sport ... or Battery Control already) is left
 * as it is, for the rest of the cycle. Sent at most TRIES times, TRY_MS apart, until the car reports Battery Control,
 * within WINDOW_MS of drive readiness; then nothing more until the next start. Each step logged.
 *
 *   const bc = new BatteryControl({ signals, log, settings }); bc.start(); bc.state(n) (the car's state); bc.stop()
 */
const FES = 'de.bmw.infotainment.drivingexcitement.FES';
const ON = 'PHEV_BATTERYCONTROL', START_DEFAULT = 'PHEV_HYBRID_STANDARD';
const TRIES = 3, TRY_MS = 5000, WINDOW_MS = 60000, FRESH_S = 180;
// wire numbers of the modes this needs (the binding may hand enums over as numbers)
const MODES = { 15: 'PHEV_SPORT_STANDARD', 16: 'PHEV_SPORT_INDIVIDUAL', 17: 'PHEV_HYBRID_STANDARD', 18: 'PHEV_HYBRID_ECO', 19: 'PHEV_HYBRID_COMFORT',
    20: 'PHEV_ELECTRIC_STANDARD', 21: 'PHEV_ELECTRIC_INDIVIDUAL', 22: 'PHEV_BATTERYCONTROL', 23: 'PHEV_SPORT_PLUS' };
const modeOf = (x) => (typeof x === 'number' ? MODES[x] || String(x) : x === undefined || x === null ? undefined : String(x));
const NO_VALUE = /^(INITIALISIERUNG|SIGNAL_|RESERVIERT)/;

class BatteryControl {
    constructor(o) {
        this.signals = o.signals; this.log = o.log; this.settings = o.settings;
        this.now = o.now || (() => Date.now());
        // eDrive started with the head unit (within FRESH_S): a car already drive-ready then is this drive's start (the
        // driver pressed Start before the head unit had booted); later (the app restarted mid-drive) it is not
        this.fresh = o.fresh || (() => process.uptime() < FRESH_S);
        this.mode = undefined; this.phev = false; this.cond = undefined;
        this.cycle = null;        // { since, tries, lastT, done } for the drive cycle under way
        this.sub = null; this.timer = null;
        this.listeners = [];      // fn(mode) on each change of the car's driving mode (lowsoc.js)
    }

    /** fn(mode) on every change of the car's driving mode (one FES watch for the app's mode features). */
    onMode(fn) { this.listeners.push(fn); return this; }

    start() {
        if (!this.signals || typeof this.signals.watch !== 'function') return this;
        Promise.resolve(this.signals.watch(FES, '1', {
            statusFESVehicleDynamicSwitchHMI: (v) => this.status(v),
        }, this.log)).then((s) => { this.sub = s; }).catch((e) => this.log.warn('battery control: ' + (e && e.message || e)));
        return this;
    }

    stop() { clearTimeout(this.timer); this.timer = null; if (this.sub && this.sub.shutdown) this.sub.shutdown(); this.sub = null; }

    on() { return this.settings.get('bcAtStart') === true; }

    /** The car's state (kit/condition.js numbers): a new drive cycle at drive readiness after it was below "starting". */
    state(n) {
        const first = this.cond === undefined;
        this.cond = n;
        // armed: the car was below "starting" (8) since the last cycle, or this is the first state seen and eDrive has just
        // started with the head unit (fresh); 8 and 12 (starting, ending readiness) keep it as it is
        if (n !== undefined && n < 8) { this.armed = true; this.cycle = null; }
        if (n === 10 && (this.armed || (first && this.fresh()))) { this.armed = false; this.cycle = { since: this.now(), tries: 0, lastT: 0, done: false }; this.kick(); }
    }

    /** statusFESVehicleDynamicSwitchHMI */
    status(v) {
        const m = modeOf(v && v.actualValueModeDrivingExperience);
        if (!m || NO_VALUE.test(m)) return;
        if (m !== this.mode) {
            const first = this.mode === undefined;
            this.mode = m;
            if (/^PHEV_/.test(m) && !this.phev) { this.phev = true; if (first) this.log.info('battery control: a plug-in hybrid (driving mode ' + m + ')'); }
            const c = this.cycle;
            if (c && !c.done && c.tries && m === ON) { c.done = true; this.log.info('battery control: on (the car reports it after ' + c.tries + (c.tries === 1 ? ' request)' : ' requests)')); }
            this.listeners.forEach((fn) => { try { fn(m); } catch (e) { this.log.warn('driving mode: ' + (e && e.message || e)); } });
        }
        this.kick();
    }

    /** Send if everything holds; checks again TRY_MS later while the cycle's window is open. */
    kick() {
        const c = this.cycle;
        if (!c || c.done || !this.on()) return;
        const t = this.now();
        if (t - c.since > WINDOW_MS) { c.done = true; if (c.tries) this.log.warn('battery control: the car didn\'t report it on after ' + c.tries + ' requests (mode ' + this.mode + ')'); return; }
        if (this.mode === undefined) return this.later();                       // no mode yet: wait for it
        if (!this.phev) { c.done = true; return; }                              // not a plug-in hybrid
        if (this.mode === ON) { c.done = true; if (!c.tries) this.log.info('battery control: already on'); return; }
        if (!c.tries && this.mode !== START_DEFAULT) { c.done = true; this.log.info('battery control: left as it is (driving mode ' + this.mode + ', not the start default)'); return; }
        if (c.tries && this.mode !== START_DEFAULT) { c.done = true; this.log.info('battery control: the driver chose ' + this.mode + ', left as it is'); return; }
        if (c.tries >= TRIES) { c.done = true; this.log.warn('battery control: the car didn\'t take it after ' + c.tries + ' requests (mode ' + this.mode + ')'); return; }
        if (c.tries && t - c.lastT < TRY_MS) return this.later();
        c.tries++; c.lastT = t;
        // a reply that comes late or not at all while the car already reports it on is no failure (the status is the answer)
        this.send().catch((e) => { if (this.mode !== ON) this.log.warn('battery control: ' + (e && e.message || e)); });
        this.later();
    }

    later() { clearTimeout(this.timer); this.timer = setTimeout(() => this.kick(), TRY_MS); if (this.timer.unref) this.timer.unref(); }

    async send() {
        this.log.info('battery control: switching it on (driving mode ' + this.mode + ', request ' + this.cycle.tries + ')');
        await this.write(ON);
    }

    /** The car's driving-mode switch to mode (a PHEV_ name), as its own button does; resolves when the car took the request. */
    async write(mode) {
        const p = this.sub && this.sub.proxy;
        if (!p || typeof this.signals.set !== 'function') throw new Error('no FES proxy');
        await this.signals.set(p, 'fesVehicleDynamicSwitchHMI', {
            operationTargetModeDrivingExperience: mode,
            operationSetupStartUpModusDrivingExperience: 'SIGNAL_UNBEFUELLT',
            operationUpdateTargetModusDrivingExperience: 3,
        }, 4000);
    }
}

module.exports = { BatteryControl, modeOf, FES, ON, START_DEFAULT, TRIES, TRY_MS, WINDOW_MS };
