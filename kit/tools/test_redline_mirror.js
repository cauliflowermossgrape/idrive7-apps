'use strict';
// node kit/tools/test_redline_mirror.js
// Redline's blind spot bars on a car that sends no blind spot message (#331, iDrive 8): the lamps in the door mirrors read
// from the body controller (apps/redline/mirrorlamps.js), with a stub link.
const path = require('path');
const APP = path.join(__dirname, '..', '..', 'apps', 'redline');
const Module = require('module'), resolve = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { const m = /^\.\/kit\/(.*)$/.exec(r); return resolve.call(this, m ? path.join(__dirname, '..', 'runtime', m[1]) : r, ...a); };
const HS = require(path.join(APP, 'hud-signals'));
let failed = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; };

(async () => {
    const Lamps = require(path.join(APP, 'mirrorlamps.js')), rv = {}, rl = [], asked = [];
    let T = 1e6, kmh = 60, reply = [0x62, 0xD3, 0x47, 0, 0], poll = null, live = 0;
    const ri = HS.start({ log: { info: () => {} }, now: () => T, settings: { get: (k) => rv[k], set: (k, x) => { rv[k] = x; } } });
    const link = { physical: (at, sid, d) => { asked.push([at, sid].concat(d).join()); return Promise.resolve(reply); }, wake: () => {} };
    const si = global.setInterval, ci = global.clearInterval;
    const ml = new Lamps({ log: { info: (l) => rl.push(l) } }, () => link, { speed: () => kmh, needed: () => !ri.blindSent(), on: ri.readLamps, now: () => T });
    const want = () => { global.setInterval = (f) => { poll = f; live++; return {}; }; try { ml.want(); } finally { global.setInterval = si; } };
    const step = async (r, ms) => { reply = r; T += ms || 400; want(); global.clearInterval = () => { live--; }; try { await poll(); } finally { global.clearInterval = ci; } const x = ri.value(); return [x.blindL, x.blindR].join(); };
    const D = (l, r) => [0x62, 0xD3, 0x47, l, r];
    ok(await step(D(0, 0)) === ',' && asked.join(' ') === [0x40, 0x22, 0xD3, 0x47].join() && rv.hudBlindSeen === undefined && !ri.blindSent(), 'mirror lamps read: 22 D347 from the body controller, both off: nothing');
    ok(await step(D(0, 1)) === ',warn' && rv.hudBlindSeen === true && await step(D(3, 0)) === 'acute,' && await step(D(0x0D, 1)) === ',warn' && await step(D(0, 0)) === ',', 'read: on a warning, blinking the urgent one, a fault nothing');
    await step(D(1, 0)); kmh = 0; const n = asked.length;
    ok(await step(D(1, 0)) === ',' && asked.length === n, 'standing: not asked, no bar left');
    kmh = 60; await step(D(1, 0)); let m = asked.length;
    ok(await step(null) === 'warn,' && await step(null) === 'warn,' && await step(null, 2500) === ',' && asked.length === m + 3, 'no answer: the last one held a moment, then no bar');
    ok(await step(D(1, 0)) === ',' && asked.length === m + 3 && await step(D(1, 0), 60000) === 'warn,', 'three misses: asked again after a minute');
    T += 5000; global.clearInterval = () => { live--; }; await poll(); global.clearInterval = ci;
    ok(live === 0 && ri.value().blindL === null, 'the HUD no longer shows the indicators: stopped, no bar left');
    await step([0x7F, 0x22, 0x31]); m = asked.length; const was = live; T += 1e6; want();
    ok(live === was && live === 0 && asked.length === m && rl.some((l) => /refuses 22 D347/.test(l)), 'refused: not asked again');
})().then(() => { if (failed) { console.log(failed + ' failed'); process.exit(1); } console.log('all ok'); }, (e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
