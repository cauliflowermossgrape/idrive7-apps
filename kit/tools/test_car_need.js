'use strict';
/**
 * kit/runtime/car.js need(): an interface is watched only for the fields wanted, a new one at once, fewer after
 * NEED_HOLD_MS (20 s), none at all let go; a group no longer read loses its value; all are read until need() is called.
 *
 *   node kit/tools/test_car_need.js
 */
const assert = require('assert');
const path = require('path');
const Car = require(path.join(__dirname, '..', 'runtime', 'car.js'));

let checks = 0;
const ok = (c, msg) => { checks += 1; assert(c, msg); };
const eq = (a, b, msg) => { checks += 1; assert.deepStrictEqual(a, b, msg); };

/* signals.watch as the kit's: { available, shutdown }, the handlers kept per interface while watched */
const watched = {}, log = { info() {}, warn() {} };
const signals = {
    watch(iface, inst, handlers) {
        const w = { fields: Object.keys(handlers).sort(), handlers, open: true };
        watched[iface] = (watched[iface] || []).concat([w]);
        return Promise.resolve({ available: true, shutdown: () => { w.open = false; return Promise.resolve(); } });
    },
};
const open = (iface) => (watched[iface] || []).filter((w) => w.open).map((w) => w.fields);
const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));
const CDS = 'de.bmw.infotainment.vehicle.CDS', FES = 'de.bmw.infotainment.drivingexcitement.FES', V2 = 'de.bmw.infotainment.vehicle.Vehicle2';

(async () => {
    let boost = null;
    const car = new Car({ log, signals, spec: {}, settings: { get: () => 'off' } }, ['rpm', 'temps', 'speed', 'torque'], {
        [FES]: { statusSwitchDriveDynamicSport2: (v) => { boost = v; } },
    });
    await settle();
    eq(open(CDS), [['statusEngineSpeed2', 'statusEngineTemperature']], 'before need(): every field');
    ok(car.watching('rpm') && car.watching('statusSwitchDriveDynamicSport2'), 'before need(): all read');

    watched[CDS][0].handlers.statusEngineSpeed2({ actualValueRPMEngineCrankshaft: 12000 });
    eq(car.data().rpm, 3000, 'engine speed read');

    // fewer: held NEED_HOLD_MS, then the interface watched again for the rest; one wanted by none is let go
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    car.need(['rpm', 'temps', 'speed', 'torque', 'statusSwitchDriveDynamicSport2']);
    await settle();
    eq(open(CDS), [['statusEngineSpeed2', 'statusEngineTemperature']], 'the first need(): at once');
    eq(open(V2), [['statusCarSpeed2']], 'the first need(): at once, fewer');
    car.need(['temps', 'speed']);
    await settle();
    eq(open(CDS), [['statusEngineSpeed2', 'statusEngineTemperature']], 'fewer: held a while');
    eq(car.data().rpm, 3000, 'its value too');
    now += 21000;
    car.need(['temps', 'speed']);
    await settle();
    eq(open(CDS), [['statusEngineTemperature']], 'then only the temperatures');
    eq(open(FES), [], 'boost and torque wanted by none: let go');
    ok(car.data().rpm === undefined && car.data().torque === undefined, 'no value for a group no longer read');
    ok(!car.watching('rpm') && car.watching('temps'), 'watching()');
    eq(open(V2), [['statusCarSpeed2']], 'the speed still read');

    // more: at once
    car.need(['temps', 'speed', 'rpm', 'statusSwitchDriveDynamicSport2']);
    await settle();
    eq(open(CDS), [['statusEngineSpeed2', 'statusEngineTemperature']], 'more: at once');
    eq(open(FES), [['statusSwitchDriveDynamicSport2']], 'an extra field by its name');
    watched[FES][watched[FES].length - 1].handlers.statusSwitchDriveDynamicSport2(120);
    eq(boost, 120, 'its handler');
    ok(car.carPresent(), 'the car present');
    Date.now = realNow;
    console.log('car need: ' + checks + ' checks pass');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
