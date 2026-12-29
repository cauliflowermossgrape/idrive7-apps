'use strict';
/**
 * car.js - the common driving signals, scaled, with demo fallback.
 *
 *   const car = new Car(ctx, ['rpm', 'speed', 'accel', 'temps', 'gear', 'torque'], extra);
 *   extra (optional) = { iface: { field: fn } }, more fields on the same watches (one proxy per interface)
 *   car.setRedline(rpm) -> the demo drive revs to this rpm (default 7000)
 *   car.data()      -> { rpm, speed, gLong, gLat, coolant, oil, gear, torque, demo }
 *   car.onSample(fn)-> fn(data, tMs) on every new speed/rpm/accel sample (also in demo, 20 Hz)
 *
 * Scalings are BMW's own (M Laptimer TypeConverters); an app's app.json
 * "config.scaling" entries override them. The app's app.json "signals" must
 * list the interfaces (see SIGNALS below for the exact entries).
 * Demo: setting "demo" = auto (until the car answers) / on / off.
 * data().stage = the selector position 'P' / 'R' / 'N' / 'D' (gearbox signal), else undefined.
 * 'clusterGear' (with 'gear'): the gear the cluster shows as well, a manual's only one (#301); data().gearFrom 'cluster'.
 * 'dataGear' (with 'gear'): the gear in the cluster's display data (DisplayDataServer), what a G8x manual shows (#301);
 * data().gearFrom 'cluster' too.
 * data().condition = BMW's vehicle state number ('condition' group; 10 = drive-ready), else undefined;
 * data().conditionKnown = false while the last state sent isn't one of those (e.g. 15, no value).
 */
const Sim = require('./sim');

const SCALE = {
    rpm: { factor: 0.25, offset: 0, invalid: 65535 },
    speed: { factor: 0.015625, offset: 0, invalid: 65535 },
    accel: { factor: 0.002, offset: -65, invalid: 65535 },
    temp: { factor: 1, offset: -48, invalid: 255 },
    // 12 bit, 0.5 Nm per bit with 0 Nm at raw 2047 (negative = engine braking), 4095 = 'no value'
    torque: { factor: 0.5, offset: -1023.5, invalid: 65535, invalidFrom: 4095 },
};
const GEARS = { G1: 1, G2: 2, G3: 3, G4: 4, G5: 5, G6: 6, G7: 7, G8: 8, G9: 9, G10: 10, R: -1, N_OR_P: 0 };
// the binding may hand enums over as names or as wire numbers (G1 = 3 ... G10 = 12, R = 1, N_OR_P = 2)
const gearOf = (x) => (typeof x === 'number' ? (x >= 3 && x <= 12 ? x - 2 : x === 1 ? -1 : x === 2 ? 0 : undefined) : GEARS[x]);
// selector position (statusActualStageDrive): names or wire numbers (P = 1, R = 2, N = 3, D = 4);
// the gear field alone can't tell P from N (both N_OR_P)
const STAGES = { P: 'P', R: 'R', N: 'N', D: 'D', 1: 'P', 2: 'R', 3: 'N', 4: 'D' };
const stageOf = (x) => STAGES[x];
// VehicleCondition.statusConditionVehicle (BMW's vehicle state): names or wire numbers -> number.
// 5 = WOHNEN (living, no ignition), 7 = PRUEFEN_ANALYSE_DIAGNOSE (ignition on), 8 = drive
// readiness starting, 10 = FAHREN (drive-ready / READY, also with the engine off on a hybrid),
// 12 = drive readiness ending; 15 = no value.
const { conditionOf } = require('./condition');
/**
 * DataPowerTrain2.statusGearSelectionDrive: P / R / N and the engaged gear in one enum, names or
 * wire numbers (N = 1, R = 2, P = 3, NP = 4, _1 = 5 ... _9 = 13) -> { stage, gear } or undefined.
 * Some cars never send statusGearboxDrive; this field comes in another event group.
 */
function selectionOf(x) {
    const n = typeof x === 'number' ? x : { N: 1, R: 2, P: 3, NP: 4 }[x] || (/^_\d$/.test(String(x)) ? 4 + Number(String(x).slice(1)) : undefined);
    if (n === 1) return { stage: 'N', gear: 0 };
    if (n === 2) return { stage: 'R', gear: -1 };
    if (n === 3) return { stage: 'P', gear: 0 };
    if (n === 4) return { stage: undefined, gear: 0 };              // N or P, not told apart
    if (n >= 5 && n <= 13) return { stage: 'D', gear: n - 4 };
    return undefined;                                               // initialising / invalid
}

/**
 * The gear the cluster shows (de.bmw.powertrain.Powertrain dataDisplayGearboxSecure; the head unit's catalog names its
 * parts dummy1..8): dummy1 the gear (_1_P_GANG .. _9_P__GANG = 1..9, 0 blank, 15 no value), dummy4 the position
 * (P = 1, R = 2, N = 3, D = 4, 0 off, 7 no value). A manual's gear comes only from here (no gearbox unit, the engine
 * unit sends it for the cluster, issue #301); BMW's own car-data app reads it too. -> { stage, gear } or undefined.
 */
const DISPLAY_POS = { P: 'P', R: 'R', N: 'N', D: 'D', 1: 'P', 2: 'R', 3: 'N', 4: 'D' };
function displayGearOf(v) {
    if (!v || typeof v !== 'object') return undefined;
    const g = v.dummy1 !== undefined ? v.dummy1 : v.displayGear, pos = DISPLAY_POS[v.dummy4 !== undefined ? v.dummy4 : v.displayPositionGearbox];
    const m = /^_(\d)_P_+GANG$/.exec(String(g));
    const n = typeof g === 'number' ? (g >= 1 && g <= 9 ? g : undefined) : m ? Number(m[1]) : undefined;
    if (pos === 'R') return { stage: 'R', gear: -1 };
    if (pos === 'P' || pos === 'N') return { stage: pos, gear: 0 };
    if (n !== undefined) return { stage: pos, gear: n };
    return undefined;
}
const DISPLAY_GEAR = ['de.bmw.powertrain.Powertrain', 'dataDisplayGearboxSecure'];

/**
 * The gear in the cluster's display data (DisplayDataServer functionalLibraryData.currentGear, a plain number): 3 neutral,
 * 100 first gear ... 108 ninth. Learned from a G82 M4 manual's drive (issue #301): each new number came as the lever
 * moved, its rpm per km/h then between that gear's and the one before, 100 at the lights with the clutch down, 3 rolling
 * out of gear and parked. Anything else (not seen yet) -> undefined. -> { stage, gear } or undefined.
 */
function dataGearOf(n) {
    if (typeof n === 'string' && /^\d+$/.test(n)) n = Number(n);
    if (n === 3) return { stage: 'N', gear: 0 };
    if (typeof n === 'number' && n >= 100 && n <= 108) return { stage: undefined, gear: n - 99 };
    return undefined;
}
const DATA_GEAR = ['de.bmw.infotainment.displaydataserver.DisplayDataServer', 'functionalLibraryData'];

// app.json "signals" entries per group (copy into the app)
const RATE_MS = 20000, RATE_EVERY_MS = 10 * 60000;   // the values' rates while driving: measured over, logged every (_rates)
const SIGNALS = {
    rpm: ['de.bmw.infotainment.vehicle.CDS', 'statusEngineSpeed2'],
    temps: ['de.bmw.infotainment.vehicle.CDS', 'statusEngineTemperature'],
    speed: ['de.bmw.infotainment.vehicle.Vehicle2', 'statusCarSpeed2'],
    accel: ['de.bmw.infotainment.vehicle.CDS2', 'statusLongitudinalAccelerationMassCenter', 'statusLateralAccelerationMassCenter'],
    gear: ['de.bmw.infrastructure.VehicleInformation', 'statusGearboxDrive', 'DataPowerTrain2'],
    torque: ['de.bmw.infotainment.drivingexcitement.FES', 'statusActualValueTorque2'],
    condition: ['de.bmw.infrastructure.VehicleCondition', 'VehicleCondition'],
    clusterGear: DISPLAY_GEAR,
    dataGear: DATA_GEAR,
};

/* The group of each field (one of `extra` is its own group), and the values a group gives (need()). */
const FIELD_GROUP = {};
Object.keys(SIGNALS).forEach((g) => SIGNALS[g].slice(1).forEach((f) => { FIELD_GROUP[f] = g; }));
FIELD_GROUP.vehicleConditionNoCrc = 'condition';
FIELD_GROUP.functionalLibraryData = 'dataGear';
const LIVE_KEYS = { rpm: ['rpm'], temps: ['coolant', 'oil'], speed: ['speed'], accel: ['gLong', 'gLat'], gear: ['gear', 'stage'], condition: ['condition'], torque: ['torque'] };
const NEED_HOLD_MS = 20000;

/* No engine runs below this. A hybrid's engine stopping leaves its last value of the run-down as
 * the signal (160 rpm seen with the engine off), so anything lower reads as stopped. */
const ENGINE_STOPPED_RPM = 400;
const engineRpm = (v) => (typeof v === 'number' && v < ENGINE_STOPPED_RPM ? 0 : v);

/**
 * Learns the gearbox from rpm/speed ratios (one cluster per gear) so a gear
 * can be shown even when the car doesn't publish statusGearboxDrive.
 */
class GearGuess {
    constructor() { this.cl = []; }
    feed(rpm, kmh) {
        if (!(rpm > 1100 && kmh > 8)) return null;
        const k = rpm / kmh;
        let c = this.cl.find((x) => Math.abs(x.k - k) / x.k < 0.05);
        if (!c) { if (this.cl.length > 24) this.cl.sort((a, b) => b.n - a.n).pop(); c = { k, n: 0 }; this.cl.push(c); }
        c.n++; c.k += (k - c.k) / Math.min(c.n, 50);
        if (c.n > 30 && c.age !== 0) { c.age = 0; this.changed = true; }
        const gears = this.cl.filter((x) => x.n > 30).sort((a, b) => b.k - a.k);
        const i = gears.findIndex((x) => Math.abs(x.k - k) / x.k < 0.05);
        return i < 0 ? null : i + 1;
    }
    /** The gears learned on earlier drives (save()'s list): each counts at once, so a gear is numbered right
     * before the lower ones were used this drive (a manual: the car sends no gear). One not used for 5 drives
     * is dropped (a ratio from a slipping clutch, a changed final drive). */
    load(list) {
        if (!Array.isArray(list)) return;
        list.forEach((x) => {
            if (!x || !(x.k > 0) || !isFinite(x.k) || this.cl.length > 24) return;
            const age = (Number(x.age) || 0) + 1;
            if (age <= 5) this.cl.push({ k: x.k, n: 31, age });
        });
    }
    save() { this.changed = false; return this.cl.filter((x) => x.n > 30).map((x) => ({ k: Math.round(x.k * 1e4) / 1e4, age: x.age || 0 })); }
}

class Car {
    constructor(ctx, groups, extra) {
        this.ctx = ctx; this.log = ctx.log;
        const over = (ctx.spec.config && ctx.spec.config.scaling) || {};
        this.S = Object.assign({}, SCALE, over);
        this.live = {}; this.lastCar = 0; this.listeners = [];
        this.sim = new Sim(); this.simData = this.sim.sample();
        this.demoActive = false; this.guess = new GearGuess();
        this._gearFile();
        const sc = (k, raw) => {
            const c = this.S[k];
            if (!c || raw === undefined || raw === null || raw === c.invalid || (c.invalidFrom !== undefined && raw >= c.invalidFrom)) return null;
            return raw * c.factor + (c.offset || 0);
        };
        const put = (k, v, tick) => {
            if (v === null || v === undefined || (typeof v === 'number' && !isFinite(v))) return;
            this._count(k, v !== this.live[k]);
            this.live[k] = v; this.lastCar = Date.now();
            // learned gear while driving; nothing at a standstill - the guess can't tell P, N or D
            // there, and "N" shown in park or in D was wrong
            if (k === 'rpm' || k === 'speed') { const g = this.guess.feed(this.live.rpm, this.live.speed); if (g !== null || this.live.speed < 3) this.guessed = this.live.speed < 3 ? undefined : g; }
            if (tick && !this.demoActive) this._emit(this.live, this.lastCar);
        };
        const watches = {};
        const add = (iface, field, fn) => { (watches[iface] = watches[iface] || {})[field] = fn; };
        if (groups.includes('rpm')) add('de.bmw.infotainment.vehicle.CDS', 'statusEngineSpeed2', (v) => put('rpm', engineRpm(sc('rpm', v.actualValueRPMEngineCrankshaft)), true));
        if (groups.includes('temps')) add('de.bmw.infotainment.vehicle.CDS', 'statusEngineTemperature', (v) => { put('coolant', sc('temp', v.temperatureEngineDrive)); put('oil', sc('temp', v.temperatureEngineOilDrive)); });
        if (groups.includes('speed')) add('de.bmw.infotainment.vehicle.Vehicle2', 'statusCarSpeed2', (v) => put('speed', sc('speed', v.speedVehicleCentreOfGravity), true));
        if (groups.includes('accel')) {
            add('de.bmw.infotainment.vehicle.CDS2', 'statusLongitudinalAccelerationMassCenter', (v) => { const a = sc('accel', v.longitudinalAccelerationCentreOfGravity); put('gLong', a === null ? null : a / 9.80665, true); });
            add('de.bmw.infotainment.vehicle.CDS2', 'statusLateralAccelerationMassCenter', (v) => { const a = sc('accel', v.lateralAccelerationCentreOfGravity); put('gLat', a === null ? null : a / 9.80665); });
        }
        if (groups.includes('gear')) {
            add('de.bmw.infrastructure.VehicleInformation', 'statusGearboxDrive', (v) => {
                const g = gearOf(v.statusActualGearDrive), s = stageOf(v.statusActualStageDrive);
                if (s !== undefined) put('stage', s);
                if (g !== undefined) { put('gear', g); this.selOwns = false; }
            });
            const selSeen = [];
            add('de.bmw.infrastructure.VehicleInformation', 'DataPowerTrain2', (v) => {
                const raw = v && v.statusGearSelectionDrive, sel = selectionOf(raw);
                if (selSeen.length < 12 && selSeen.indexOf(String(raw)) < 0) { selSeen.push(String(raw)); this.log.info('gear selection: ' + JSON.stringify(raw)); }
                if (!sel) {
                    // no value ("INITIALISIERUNG"): a manual sends "R" with reverse in and this otherwise, so the
                    // R it sent last no longer holds (issue #209); the gear then comes from the rpm and speed
                    if (this.selOwns) { delete this.live.stage; delete this.live.gear; this.selOwns = false; }
                    return;
                }
                if (sel.stage !== undefined) put('stage', sel.stage);
                put('gear', sel.gear); this.selOwns = true;
            });
            // the cluster's own gear (a manual's only one), for apps that ask for it (group 'clusterGear', app.json signals
            // SIGNALS.clusterGear, "_optional"; not for one with its own Powertrain watch: one watch per interface):
            // after the gearbox's own fields, before the engine unit's read (gearSource) and the guess
            if (groups.includes('clusterGear')) {
                const dispSeen = [];
                add(DISPLAY_GEAR[0], DISPLAY_GEAR[1], (v) => {
                    const x = displayGearOf(v);
                    const key = v && JSON.stringify([v.dummy1, v.dummy4]);
                    if (dispSeen.length < 16 && dispSeen.indexOf(key) < 0) { dispSeen.push(key); this.log.info('cluster gear: ' + key + ' -> ' + (x ? (x.stage || '') + x.gear : 'none')); }
                    this.display = x; if (x) this.lastCar = Date.now();
                });
            }
            // the gear in the cluster's display data (group 'dataGear', app.json SIGNALS.dataGear "_optional"): after the
            // cluster's own gear field. Its struct comes many times a second (speed, rpm ...): only the gear is kept.
            if (groups.includes('dataGear')) {
                const dataSeen = [];
                add(DATA_GEAR[0], DATA_GEAR[1], (v) => {
                    const was = this.ddsLast; this.ddsLast = JSON.stringify(v);
                    this._count('display data', this.ddsLast !== was);
                    const raw = v && v.currentGear;
                    if (raw === undefined) return;
                    const x = dataGearOf(raw);
                    if (dataSeen.length < 16 && dataSeen.indexOf(String(raw)) < 0) { dataSeen.push(String(raw)); this.log.info('display data gear: ' + JSON.stringify(raw) + ' -> ' + (x ? (x.stage || '') + x.gear : 'none')); }
                    this.dataGear = x;
                });
            }
        }
        // (conditionKnown: false while the car's last state was one this table doesn't know, "no value" 15 among them;
        // condition then keeps the last known one. Each new raw state logged once, so a log shows what a car sends.)
        const condSeen = [];
        // (both copies: some cars send only the one without a CRC)
        const onCondition = (v) => {
            const raw = v && v.statusConditionVehicle, n = conditionOf(raw);
            if (raw === undefined || raw === null) return;
            if (condSeen.length < 16 && condSeen.indexOf(String(raw)) < 0) { condSeen.push(String(raw)); this.log.info('vehicle state: ' + JSON.stringify(raw) + (n === undefined ? ' (not known)' : '')); }
            this.live.conditionKnown = n !== undefined;
            put('condition', n);
        };
        if (groups.includes('condition')) {
            add('de.bmw.infrastructure.VehicleCondition', 'VehicleCondition', onCondition);
            add('de.bmw.infrastructure.VehicleCondition', 'vehicleConditionNoCrc', onCondition);
        }
        // negative torque (engine braking while the rpm falls) counts as 0
        if (groups.includes('torque')) add('de.bmw.infotainment.drivingexcitement.FES', 'statusActualValueTorque2', (v) => { const tq = sc('torque', v.actualValueTorqueCrankshaft); put('torque', tq === null ? null : Math.max(0, tq)); });
        Object.keys(extra || {}).forEach((iface) => Object.keys(extra[iface]).forEach((f) => add(iface, f, extra[iface][f])));
        // a parked car sends nothing new for minutes (fields are notified on change), so "no data for
        // a while" doesn't mean "no car": once a signal's provider is there, stay on live data
        // each interface's watch: iface -> { fields, sub, ready, shrinkAt } (need(); every field until it is called)
        this.watches = watches; this.subs = {}; this.wanted = null; this.seenProvider = false;
        this.t0 = Date.now();
        this._rates();
        this._sync(Date.now());

        // demo feed (20 Hz), only while the demo is on; with the car's data it looks once a second whether the demo is
        // wanted (the app in the background, on a car, costs no timer 20 times a second). On a busy or slow CPU the
        // timer fires late; replay every missed 50 ms step (up to 3 s) with its own timestamp, so timers, dyno and
        // brake maths see the same data on any machine.
        let simT = Date.now();
        const step = () => {
            const now = Date.now();
            const d = this._wantDemo();
            if (d !== this.demoActive) {
                this.demoActive = d; this.log.info(d ? 'demo data on' : 'live car data');
                if (d) { simT = now - 50; this.simData = this.sim.sample(simT); }
                this.listeners.forEach((l) => l.reset && l.reset());
            }
            if (d) {
                if (now - simT > 3000) simT = now - 3000;
                while (simT + 50 <= now) {
                    simT += 50;
                    this.simData = this.sim.sample(simT);
                    this._emit(this.simData, simT);
                }
            }
            const t = setTimeout(step, d ? 50 : 1000);
            if (!d && t.unref) t.unref();
        };
        setTimeout(step, 50);
    }

    /** A value arrived (changed: it differs from the last one), counted for _rates(). */
    _count(k, changed) {
        const r = this.rate || (this.rate = { n: {}, c: {} });
        r.n[k] = (r.n[k] || 0) + 1;
        if (changed) r.c[k] = (r.c[k] || 0) + 1;
    }

    /**
     * How often the car's values come while it drives (over 10 km/h for a whole RATE_MS), logged after the first such
     * stretch and then every RATE_EVERY_MS: a car that sends its rpm or speed once a second updates every screen
     * once a second, however fast they draw (issue #320). "rpm 12/s (9 changed)": arrivals a second, and how many
     * of them were a new value.
     */
    _rates() {
        let from = Date.now(), moving = true, logged = 0;
        const t = setInterval(() => {
            const now = Date.now(), r = this.rate || { n: {}, c: {} }, secs = (now - from) / 1000;
            if (moving && !this.demoActive && (now - logged >= RATE_EVERY_MS || !logged)) {
                const keys = ['rpm', 'speed', 'gLong', 'torque', 'display data'].filter((k) => r.n[k]);
                if (keys.length) {
                    logged = now;
                    this.log.info('car: values a second while driving: ' + keys.map((k) => k + ' ' + (r.n[k] / secs).toFixed(1) + '/s (' + ((r.c[k] || 0) / secs).toFixed(1) + ' changed)').join(', '));
                }
            }
            this.rate = { n: {}, c: {} }; from = now; moving = true;
        }, RATE_MS);
        if (t.unref) t.unref();
        // the stretch counts only if the car was over 10 km/h at every look (once a second)
        const look = setInterval(() => { if (!(this.live.speed > 10)) moving = false; }, 1000);
        if (look.unref) look.unref();
    }

    /** The learned gears kept in the app's data folder (gear_ratios.json): loaded now, saved a minute after one is new. */
    _gearFile() {
        if (!this.ctx.dataDir) return;
        const fs = require('fs'), file = require('path').join(this.ctx.dataDir, 'gear_ratios.json');
        try { this.guess.load(JSON.parse(fs.readFileSync(file, 'utf8')).gears); } catch (e) { /* none yet */ }
        const t = setInterval(() => {
            if (!this.guess.changed) return;
            try { fs.writeFileSync(file, JSON.stringify({ gears: this.guess.save() })); } catch (e) { this.log.warn('gear ratios: ' + e.message); }
        }, 60000);
        if (t.unref) t.unref();
    }

    /** Has the car answered: a value arrived, or a signal's provider is available. */
    carPresent() {
        if (!this.seenProvider) this.seenProvider = Object.keys(this.subs).some((i) => this.subs[i].sub && this.subs[i].sub.available);
        return this.lastCar > 0 || this.seenProvider;
    }

    /**
     * Only these are read from now on: groups ('rpm', 'temps', ...) and fields of `extra` by name. The car stops sending
     * the rest, and a group no longer read has no value in data(). A new one is read at once; fewer after NEED_HOLD_MS of
     * not being wanted (at the first call: at once), so a page closed and opened again builds nothing anew.
     */
    need(list) {
        const first = this.wanted === null;
        this.wanted = new Set(list);
        this._sync(Date.now(), first);
    }
    /** Whether a group, or an extra field, is read now. */
    watching(name) { return this.wanted === null || this.wanted.has(name); }

    _sync(now, atOnce) {
        Object.keys(this.watches).forEach((iface) => {
            const all = this.watches[iface], fields = Object.keys(all).filter((f) => this.watching(FIELD_GROUP[f] || f));
            const cur = this.subs[iface], have = cur ? cur.fields : [];
            const more = fields.some((f) => have.indexOf(f) < 0), fewer = have.some((f) => fields.indexOf(f) < 0);
            if (!more && !fewer) { if (cur) cur.shrinkAt = 0; return; }
            if (!more) {
                if (!cur.shrinkAt) cur.shrinkAt = now;
                if (now - cur.shrinkAt < NEED_HOLD_MS && !atOnce) return;
            }
            have.filter((f) => fields.indexOf(f) < 0).forEach((f) => (LIVE_KEYS[FIELD_GROUP[f]] || []).forEach((k) => { delete this.live[k]; }));
            const name = iface.split('.').pop();
            // the old watch is let go before the new one: two at a time share one subscription in the car's middleware
            const before = cur ? cur.ready.then((s) => s.shutdown && s.shutdown()).catch(() => {}) : null;
            if (!fields.length) { delete this.subs[iface]; this.log.info('signal ' + name + ' let go'); return; }
            const next = this.subs[iface] = { fields, sub: null, shrinkAt: 0 }, handlers = {};
            fields.forEach((f) => { handlers[f] = all[f]; });
            const watch = () => this.ctx.signals.watch(iface, '1', handlers, this.log);
            next.ready = (before ? before.then(watch) : watch()).then((s) => {
                next.sub = s;
                this.log.info('signal ' + name + (s.error ? ' error: ' + s.error : ' subscribed') + (this.wanted ? ' (' + fields.join(', ') + ')' : ''));
                return s;
            });
        });
    }

    _wantDemo() {
        const m = this.ctx.settings.get('demo');
        return m === 'on' || (m !== 'off' && !this.carPresent() && Date.now() - this.t0 > 5000);
    }

    data() {
        const src = this.demoActive ? this.simData : this.live;
        const d = Object.assign({}, src, { demo: this.demoActive });
        if (d.gear === undefined && !this.demoActive) {
            // a gear from elsewhere (the app's gearSource(), e.g. the engine unit's own on a manual, #209), else the guess
            const x = this.display || this.dataGear;
            const g = x ? null : typeof this.gearSource === 'function' ? this.gearSource() : null;
            if (x) { d.gear = x.gear; d.gearFrom = 'cluster'; if (d.stage === undefined && x.stage) d.stage = x.stage; }
            else if (typeof g === 'number' && g >= 1) { d.gear = g; d.gearFrom = 'engine'; } else { d.gear = this.guessed; d.gearGuessed = true; }
        }
        return d;
    }

    /** fn(data, tMs) per sample; fn.reset() (optional) when the source switches live<->demo. */
    onSample(fn, reset) { this.listeners.push({ fn, reset }); }
    /** The demo drive's rev limit (the app's redline). */
    setRedline(rpm) { this.sim.setRedline(rpm); }

    _emit(d, t) {
        const data = Object.assign({}, d, { demo: this.demoActive });
        this.listeners.forEach((l) => { try { l.fn(data, t); } catch (e) { this.log.warn('sample: ' + e); } });
    }
}

Car.SIGNALS = SIGNALS;
Car.GearGuess = GearGuess;
Car.selectionOf = selectionOf;
Car.gearOf = gearOf;
Car.displayGearOf = displayGearOf;
Car.DISPLAY_GEAR = DISPLAY_GEAR;
Car.dataGearOf = dataGearOf;
Car.DATA_GEAR = DATA_GEAR;
Car.conditionOf = conditionOf;
module.exports = Car;
