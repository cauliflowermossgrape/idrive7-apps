'use strict';
// Engine Config's xDrive live (apps/live_adjustments/xdrive_live.js): the split taken only when valid, an xDrive
// car remembered, wheel slip against the four's average and front against rear above 5 km/h, steering and yaw.
//   node kit/tools/test_xdrive_live.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { XDriveLive } = require(path.join(__dirname, '..', '..', 'apps', 'live_adjustments', 'xdrive_live'));

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log('FAIL ' + msg); } };
const near = (a, b) => Math.abs(a - b) < 0.01;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xdl-'));
const h = {};
const ctx = { log: { info() {}, warn() {} }, dataDir: dir, signals: { watch: async (i, inst, fns) => { Object.assign(h, fns); up.push(i.split('.').pop()); return { shutdown: () => { up.splice(up.indexOf(i.split('.').pop()), 1); } }; } } };
const up = [], settle = () => new Promise((r) => setTimeout(r, 20));
let d = { speed: 0, gLat: 0.31, gLong: -0.12 };
let sample;
const car = { data: () => d, onSample: (fn) => { sample = fn; } };

(async () => {
    const x = new XDriveLive(ctx, car);
    x.read(true);
    x.start();
    x.read(false); await settle();
    ok(up.join() === 'BasicDataSet', 'in the background: only the split, until the car is known: ' + up);
    x.read(true); x.read(false); x.read(true); await settle();
    ok(up.slice().sort().join() === 'BasicDataSet,CDS2,Powertrain,SteeringAngle', 'on screen: all, each once: ' + up);
    h.basicDataSet({ valueDistributionLongitudinalTorqueRearAxisFrontAxis: 6000, qualifierValueDistributionLongitudinalTorqueRearAxisFrontAxis: 'SIGNALWERT_IST_UNGUELTIG' });
    ok(x.view().rear === null && !x.seen, 'an invalid split: none');
    h.basicDataSet({ valueDistributionLongitudinalTorqueRearAxisFrontAxis: 6000, qualifierValueDistributionLongitudinalTorqueRearAxisFrontAxis: 'SIGNALWERT_IST_GUELTIG' });
    ok(near(x.view().rear, 60) && x.seen, '60 % to the rear: an xDrive car');
    ok(new XDriveLive(ctx, car).seen, 'remembered for the next start');
    h.ActualValueRPMWheel({ actualValueRPMWheelFLH: 1000, actualValueRPMwheelFRH: 1000, actualValueRPMWheelRLH: 1100, actualValueRPMWheelRRH: 900 });
    ok(x.view().wheels === null, 'standing: no slip');
    d = Object.assign({}, d, { speed: 40 });
    const v = x.view();
    ok(near(v.wheels.RL, 10) && near(v.wheels.RR, -10) && near(v.wheels.FL, 0) && near(v.axle, 0), 'slip against the average, front against rear');
    // both fields of a car's log: the one with a CRC has its bytes swapped
    const angle = (f, n) => { h[f]({ actualValueSteeringAngleDriver: n }); return x.view().steer; };
    ok(near(angle('ActualSteeringAngleDriver', 7296), 32796 * 0.04395 - 1440.11), 'the angle with a CRC: bytes swapped');
    ok(near(angle('actualSteeringAngleDriverNoCRC', 32767 - 1000), -43.95), 'the angle without one');
    ok(near(angle('ActualSteeringAngleDriver', 54143), -43.95) && near(angle('actualSteeringAngleDriverNoCRC', 7296), -43.95) && near(angle('actualSteeringAngleDriverNoCRC', 65535), -43.95), 'no jump: the other field, a nonsense angle, no data');
    h.statusYawVelocityVehicle({ yawVelocityVehicle: 32768 + 1000 });
    ok(near(x.view().steer, -43.95) && near(x.view().yaw, 5), 'steering and yaw scaled');
    ok(near(x.view().gLat, 0.31), 'g from the car');
    ok(x.view().max.slip === null, 'standing: none kept');
    h.ActualValueRPMWheel({ actualValueRPMWheelFLH: 1000, actualValueRPMwheelFRH: 1000, actualValueRPMWheelRLH: 1100, actualValueRPMWheelRRH: 900 });
    h.ActualValueRPMWheel({ actualValueRPMWheelFLH: 1000, actualValueRPMwheelFRH: 1000, actualValueRPMWheelRLH: 1000, actualValueRPMWheelRRH: 1000 });
    ok(near(x.view().max.slip, 10), 'the highest slip of a wheel');
    [[0.5, 0.3], [-0.9, -1.1], [0.2, 0.1], [9, -9]].forEach(([gLat, gLong]) => sample({ gLat, gLong }));
    sample({ gLat: 1.5, gLong: 1.5, demo: true });
    const top = x.view().max;
    ok(near(top.lat, 0.9) && near(top.acc, 0.3) && near(top.brake, 1.1), 'the highest g: to a side, accelerating, braking; no nonsense, no demo');
    x.reset();
    ok(['lat', 'acc', 'brake', 'slip'].every((k) => x.view().max[k] === null), 'reset');
    d = Object.assign({}, d, { speed: 12 });
    h.ActualValueRPMWheel({ actualValueRPMWheelFLH: 300, actualValueRPMwheelFRH: 300, actualValueRPMWheelRLH: 330, actualValueRPMWheelRRH: 270 });
    ok(x.view().max.slip === null && x.view().wheels, 'manoeuvring: slip shown, not kept');
    d = Object.assign({}, d, { demo: true });
    ok(x.view().gLat === null, 'never the demo drive');
    x.read(false); await settle();
    ok(!up.length, 'in the background again, an xDrive car: nothing: ' + up);
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('xdrive live: ' + checks + ' checks, ' + fails + ' failed');
    process.exit(fails ? 1 : 0);
})();
