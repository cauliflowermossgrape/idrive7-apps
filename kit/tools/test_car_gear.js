'use strict';

// kit/car's gear on a manual (issue #209): the car sends the gear selection "R" with reverse in and "no value"
// (INITIALISIERUNG) otherwise, and no gear number; the gear is then learned from the rpm and speed and kept for
// the next drive. No SDK, vehicle or capture needed:
//   node kit/tools/test_car_gear.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const Car = require(path.join(__dirname, '..', 'runtime', 'car.js'));

let failed = 0;
const check = (name, fn) => {
    try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message); }
};
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-gear-'));
const quiet = { info() {}, warn() {}, error() {} };
function newCar(cluster) {
    const h = {};
    const ctx = {
        log: quiet, spec: {}, dataDir: dir,
        settings: { get: (k) => (k === 'demo' ? 'off' : undefined) },
        signals: { watch: (iface, v, fields) => { Object.assign(h, fields); return Promise.resolve({ available: true }); } },
    };
    return { car: new Car(ctx, ['rpm', 'speed', 'gear'].concat(cluster ? ['clusterGear'] : []), {}), h };
}
const sel = (h, x) => h.DataPowerTrain2({ statusGearSelectionDrive: x });
const drive = (h, rpm, kmh) => {
    h.statusEngineSpeed2({ actualValueRPMEngineCrankshaft: rpm / 0.25 });
    h.statusCarSpeed2({ speedVehicleCentreOfGravity: kmh / 0.015625 });
};
// rpm per km/h in each gear of a six-speed manual
const K = [4.11, 2.32, 1.54, 1.18, 1.0, 0.85].map((x) => x * 30);
const inGear = (h, n, times) => { for (let i = 0; i < (times || 40); i++) drive(h, 3000, 3000 / K[n - 1]); };

const a = newCar();
check('manual: "R" shows R while reverse is in', () => {
    sel(a.h, 'INITIALISIERUNG');
    sel(a.h, 'R');
    const d = a.car.data();
    assert(d.stage === 'R' && d.gear === -1, JSON.stringify(d));
});
check('manual: back to "no value" when out of reverse: no longer R, the gear from the rpm and speed', () => {
    sel(a.h, 'INITIALISIERUNG');
    for (let n = 1; n <= 6; n++) inGear(a.h, n);
    inGear(a.h, 3, 5);
    const d = a.car.data();
    assert(d.stage === undefined, 'stage ' + d.stage);
    assert(d.gear === 3 && d.gearGuessed, JSON.stringify(d));
});
check('automatic: a gear from the gearbox stays through a "no value" selection', () => {
    const b = newCar();
    b.h.statusGearboxDrive({ statusActualGearDrive: 'G4', statusActualStageDrive: 'D' });
    sel(b.h, 'INITIALISIERUNG');
    const d = b.car.data();
    assert(d.gear === 4 && d.stage === 'D' && !d.gearGuessed, JSON.stringify(d));
});
check('the learned gears are kept: next drive, 3rd reads 3 before 1st and 2nd were used', () => {
    fs.writeFileSync(path.join(dir, 'gear_ratios.json'), JSON.stringify({ gears: a.car.guess.save() }));
    const c = newCar();
    inGear(c.h, 3, 1);
    assert(c.car.data().gear === 3, 'got ' + c.car.data().gear);
});
check('without them, 3rd driven first reads 1 (the ratios are numbered as seen)', () => {
    fs.unlinkSync(path.join(dir, 'gear_ratios.json'));
    const c = newCar();
    inGear(c.h, 3);
    assert(c.car.data().gear === 1, 'got ' + c.car.data().gear);
});
check('a gear not used for 5 drives is dropped (a slipping clutch, a changed final drive)', () => {
    const g = new Car.GearGuess();
    g.load([{ k: 50, age: 0 }, { k: 90, age: 5 }]);
    const s = g.save();
    assert(s.length === 1 && s[0].k === 50 && s[0].age === 1, JSON.stringify(s));
    g.load([{ k: 'x' }, null, { k: -3 }]);
});

check('a manual with a gear source (the engine unit\'s own, #209): that gear, not the guess', () => {
    const c = newCar();
    let src = 4;
    c.car.gearSource = () => src;
    inGear(c.h, 2);
    let d = c.car.data();
    assert(d.gear === 4 && d.gearFrom === 'engine' && !d.gearGuessed, JSON.stringify(d));
    src = null;
    d = c.car.data();
    assert(d.gear === 1 && d.gearGuessed, 'source gone: the guess again ' + JSON.stringify(d));
});
check('an automatic: the gearbox gear, the source never asked over it', () => {
    const b = newCar();
    b.car.gearSource = () => { throw new Error('asked'); };
    b.h.statusGearboxDrive({ statusActualGearDrive: 'G5', statusActualStageDrive: 'D' });
    assert(b.car.data().gear === 5, JSON.stringify(b.car.data()));
});
check('reverse on a manual stays R, the source not asked', () => {
    const c = newCar();
    c.car.gearSource = () => 3;
    sel(c.h, 'R');
    assert(c.car.data().gear === -1 && c.car.data().stage === 'R', JSON.stringify(c.car.data()));
});

// the gear the cluster shows (Powertrain.dataDisplayGearboxSecure, issue #301: a G82 M4 manual, no gear anywhere)
const DISP = true;   // the 'clusterGear' group (the built app's spec has no signals: asked for by group)
const disp = (h, gear, pos) => h.dataDisplayGearboxSecure({ cRC_DataDisplayGearbox: 0, aLIV_DataDisplayGearbox: 3, dummy1: gear, dummy4: pos });
check('cluster gear: the values, names or wire numbers', () => {
    const f = Car.displayGearOf;
    assert(f({ dummy1: '_3_P_GANG', dummy4: 'DUNKELSCHALTUNG__AUS' }).gear === 3, '_3_P_GANG');
    assert(f({ dummy1: '_9_P__GANG', dummy4: 7 }).gear === 9, '_9_P__GANG');
    assert(f({ dummy1: 5, dummy4: 4 }).gear === 5 && f({ dummy1: 5, dummy4: 4 }).stage === 'D', '5 in D');
    assert(f({ dummy1: 15, dummy4: 2 }).gear === -1 && f({ dummy1: 15, dummy4: 'R' }).stage === 'R', 'R');
    assert(f({ dummy1: 0, dummy4: 'N' }).stage === 'N' && f({ dummy1: 'DUNKELSCHALTUNG', dummy4: 1 }).stage === 'P', 'N, P');
    assert(f({ dummy1: 'SIGNAL_UNGUELTIG', dummy4: 'SIGNAL_UNGUELTIG' }) === undefined && f({ dummy1: 0, dummy4: 0 }) === undefined && f(null) === undefined, 'none');
});
check('manual: the cluster\'s gear shown, not the guess, the engine unit not asked', () => {
    const c = newCar(DISP);
    c.car.gearSource = () => { throw new Error('asked'); };
    sel(c.h, 'INITIALISIERUNG');
    for (let n = 1; n <= 6; n++) inGear(c.h, n);
    inGear(c.h, 2, 5);
    disp(c.h, '_4_P_GANG', 'DUNKELSCHALTUNG__AUS');
    const d = c.car.data();
    assert(d.gear === 4 && d.gearFrom === 'cluster' && !d.gearGuessed && d.stage === undefined, JSON.stringify(d));
});
check('manual: the cluster blank (clutch in, neutral): back to the guess / the engine unit', () => {
    const c = newCar(DISP);
    c.car.gearSource = () => 2;
    disp(c.h, '_4_P_GANG', 0);
    disp(c.h, 'DUNKELSCHALTUNG', 'DUNKELSCHALTUNG__AUS');
    assert(c.car.data().gear === 2 && c.car.data().gearFrom === 'engine', JSON.stringify(c.car.data()));
});
check('automatic: the gearbox\'s own gear first, the cluster\'s not used', () => {
    const c = newCar(DISP);
    c.h.statusGearboxDrive({ statusActualGearDrive: 'G6', statusActualStageDrive: 'D' });
    disp(c.h, '_5_P_GANG', 'D');
    assert(c.car.data().gear === 6 && !c.car.data().gearFrom, JSON.stringify(c.car.data()));
});
check('an app that doesn\'t ask for it: not watched (one watch per interface: Engine Config has its own)', () => {
    const c = newCar();
    assert(!c.h.dataDisplayGearboxSecure, 'watched');
});

// the gear in the cluster's display data (DisplayDataServer currentGear), a G82 manual's drive (issue #301)
function newDataCar() {
    const h = {};
    const ctx = {
        log: quiet, spec: {}, dataDir: null,
        settings: { get: (k) => (k === 'demo' ? 'off' : undefined) },
        signals: { watch: (iface, v, fields) => { Object.assign(h, fields); return Promise.resolve({ available: true }); } },
    };
    return { car: new Car(ctx, ['rpm', 'speed', 'gear', 'dataGear'], {}), h };
}
check('display data: 3 = N, 100 = first gear ... 108 = ninth, others none', () => {
    const f = Car.dataGearOf;
    assert(f(3).stage === 'N' && f(3).gear === 0, 'N');
    assert(f(100).gear === 1 && f(105).gear === 6 && f(108).gear === 9 && f('101').gear === 2, 'gears');
    assert(f(0) === undefined && f(99) === undefined && f(109) === undefined && f(4) === undefined && f(undefined) === undefined, 'unknown');
});
check('display data: a manual\'s gear (no gearbox signal), not marked as a guess', () => {
    const c = newDataCar();
    sel(c.h, 'INITIALISIERUNG');
    c.h.functionalLibraryData({ currentGear: 102, speed: { kmH: 60 }, rpm: 2500 });
    let d = c.car.data();
    assert(d.gear === 3 && d.gearFrom === 'cluster' && !d.gearGuessed, JSON.stringify(d));
    c.h.functionalLibraryData({ currentGear: 3 });
    d = c.car.data();
    assert(d.gear === 0 && d.stage === 'N', JSON.stringify(d));
    c.h.functionalLibraryData({ speed: { kmH: 50 } });
    assert(c.car.data().stage === 'N', 'a struct without the gear keeps the last');
    sel(c.h, 'R');
    d = c.car.data();
    assert(d.gear === -1 && d.stage === 'R', 'reverse from the gear selection: ' + JSON.stringify(d));
});
check('display data: an automatic\'s own gear wins', () => {
    const c = newDataCar();
    c.h.statusGearboxDrive({ statusActualGearDrive: 'G4', statusActualStageDrive: 'D' });
    c.h.functionalLibraryData({ currentGear: 4 });
    const d = c.car.data();
    assert(d.gear === 4 && d.stage === 'D' && d.gearFrom === undefined, JSON.stringify(d));
});
check('display data: not watched unless asked for', () => {
    assert(!newCar().h.functionalLibraryData, 'watched');
});
check('Redline asks for the display data gear and lists it (optional)', () => {
    const red = fs.readFileSync(path.join(__dirname, '..', '..', 'apps', 'redline', 'main.js'), 'utf8');
    const spec = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'apps', 'redline', 'app.json'), 'utf8'));
    assert(/new Car\(ctx, \[[^\]]*'dataGear'/.test(red), 'group');
    const s = spec.signals[Car.DATA_GEAR[0]];
    assert(s && s._optional && s[Car.DATA_GEAR[1]], 'app.json signals');
});

check('Redline asks for it, Engine Config (its own Powertrain watch) doesn\'t', () => {
    const red = fs.readFileSync(path.join(__dirname, '..', '..', 'apps', 'redline', 'main.js'), 'utf8');
    const la = fs.readFileSync(path.join(__dirname, '..', '..', 'apps', 'live_adjustments', 'main.js'), 'utf8');
    assert(/new Car\(ctx, \[[^\]]*'clusterGear'/.test(red), 'redline');
    assert(!/'clusterGear'/.test(la), 'live_adjustments');
});

// how often the car's values come while it drives, in the log (issue #320: a 330e's screens at about 1 fps)
check('the values\' rates while driving: logged once a stretch over 10 km/h is measured, arrivals and changes a second', () => {
    const timers = [], realSet = global.setInterval, realNow = Date.now;
    let now = 1e9;
    global.setInterval = (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; };
    Date.now = () => now;
    const lines = [], h = {};
    try {
        const ctx = {
            log: { info: (m) => lines.push(m), warn() {}, error() {} }, spec: {}, dataDir: null,
            settings: { get: (k) => (k === 'demo' ? 'off' : undefined) },
            signals: { watch: (iface, v, fields) => { Object.assign(h, fields); return Promise.resolve({ available: true }); } },
        };
        new Car(ctx, ['rpm', 'speed', 'gear', 'dataGear'], {});
        const every = (ms) => timers.filter((t) => t.ms === ms);
        const [rates] = every(20000), [look] = every(1000);
        assert(rates && look, 'timers');
        // 20 s at 94 km/h: the rpm 10 times a second (each new), the speed once a second, the display data 20 times (the same)
        for (let i = 0; i < 200; i++) {
            now += 100;
            h.statusEngineSpeed2({ actualValueRPMEngineCrankshaft: 8000 + i * 4 });
            if (i % 10 === 0) { h.statusCarSpeed2({ speedVehicleCentreOfGravity: 6000 }); look.fn(); }
            h.functionalLibraryData({ currentGear: 102 }); h.functionalLibraryData({ currentGear: 102 });
        }
        rates.fn();
        const line = lines.find((l) => /^car: values a second while driving/.test(l));
        assert(line, 'logged: ' + lines.join(' | '));
        assert(/rpm 10\.0\/s \(10\.0 changed\)/.test(line) && /speed 1\.0\/s \(0\.1 changed\)/.test(line) && /display data 20\.0\/s \(0\.1 changed\)/.test(line), line);
        // the next stretch: not again before 10 minutes
        lines.length = 0;
        for (let i = 0; i < 20; i++) { now += 1000; h.statusCarSpeed2({ speedVehicleCentreOfGravity: 6000 }); look.fn(); }
        rates.fn();
        assert(!lines.some((l) => /^car: values/.test(l)), 'not again so soon');
        // standing (under 10 km/h at a look): not measured
        now += 11 * 60000;
        h.statusCarSpeed2({ speedVehicleCentreOfGravity: 0 }); look.fn();
        rates.fn();
        assert(!lines.some((l) => /^car: values/.test(l)), 'not while standing');
    } finally { global.setInterval = realSet; Date.now = realNow; }
});

fs.rmdirSync(dir, { recursive: true });
console.log(failed ? 'car gear: ' + failed + ' FAILED' : 'car gear: all ok');
process.exit(failed ? 1 : 0);
