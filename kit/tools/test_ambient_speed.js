'use strict';
// Ambient config reads the car's speed only while something needs it (apps/ambient_config/speed_watch.js): one watch at a
// time, let go when nothing does, no old speed kept; and a car whose lights go silent is still learned (lights.js).
//   node kit/tools/test_ambient_speed.js
const path = require('path'), Module = require('module');
const ROOT = path.join(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime');
const load = Module._load;
Module._load = function (req, parent, isMain) { return load.call(this, req.startsWith('./kit/') ? path.join(KIT, req.slice(6)) : req, parent, isMain); };
const { SpeedWatch } = require(path.join(ROOT, 'apps', 'ambient_config', 'speed_watch'));
const { Lights } = require(path.join(ROOT, 'apps', 'ambient_config', 'lights'));

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log('FAIL ' + msg); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { for (const t = Date.now(); !fn() && Date.now() - t < (ms || 3000);) await sleep(20); };
const quiet = { info() {}, warn() {}, error() {} };

(async () => {
    {
        const subs = []; let wanted = false, open = 0, most = 0; const seen = [];
        const signals = { watch: async (iface, inst, h, log, o) => {
            await sleep(5); open++; most = Math.max(most, open);
            const s = { iface, h, o, shutdown: async () => { await sleep(5); open--; } };
            subs.push(s); return s;
        } };
        const w = new SpeedWatch({ signals, log: quiet, wanted: () => wanted, onSpeed: (k) => seen.push(k) });
        const send = (s, kmh) => s.h.statusCarSpeed2({ speedVehicleCentreOfGravity: Math.round(kmh / 0.015625) });
        w.look(); await sleep(20);
        ok(subs.length === 0 && w.speed() === null && !w.moving(), 'nothing needs it: not read');
        wanted = true; w.look(); w.look(); await sleep(30);
        ok(subs.length === 1 && subs[0].iface === 'de.bmw.infotainment.vehicle.Vehicle2' && subs[0].o.pollMs === 2000, 'needed: one watch, re-read every 2 s');
        send(subs[0], 50);
        ok(w.moving() && w.speed() === 50 && seen.join() === '50', 'driving at 50 km/h: moving');
        subs[0].h.statusCarSpeed2({ speedVehicleCentreOfGravity: 65535 });
        ok(w.moving(), 'an invalid value changes nothing');
        send(subs[0], 0);
        ok(!w.moving() && w.speed() === 0, 'stopped: standing');
        send(subs[0], 80); wanted = false; w.look(); send(subs[0], 81); await sleep(30);
        ok(open === 0 && w.speed() === null && !w.moving(), 'no longer needed: let go, no old speed kept');
        for (let i = 0; i < 5; i++) { wanted = !wanted; w.look(); }
        await sleep(150);
        ok(open === 1 && most === 1, 'switched on and off quickly: one watch at a time, on at the end');
    }
    // no speed until the writes go silent at 30 km/h: the car is learned all the same
    {
        let kmh = null, silent = 0;
        const q = new Lights({ known: [{ bus: 0, nad: 1, loc: 0x0f, name: 'Passenger front door line' }], log: quiet, speed: () => kmh,
            diag: { physical: async (at, sid, d) => { await sleep(1); return sid === 0x22 ? [0x62].concat(d, [1, 2, 3]) : null; } } });
        q.on('silent', () => { silent++; kmh = 30; });
        q.show({ kind: 'solid', upper: { rgb: [1, 2, 3], bright: 50 }, lower: { rgb: [1, 2, 3], bright: 50 }, speed: 2 });
        await until(() => q.quietDriving, 9000);
        ok(silent === 1 && q.quietDriving, 'silent said once, the car learned with the speed read since');
        q.stop();
    }
    console.log(fails ? fails + ' of ' + checks + ' FAILED' : 'ambient speed: ' + checks + ' checks pass');
    process.exit(fails ? 1 : 0);
})();
