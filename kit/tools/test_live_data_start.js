'use strict';
// Live Data started with the car (apps/live_data/main.js lazyStart, app.json "autostart"): the trip computer counts
// without the app opened, a trip through the app's own main.js; idle with the trip computer off, until opened.
//   node kit/tools/test_live_data_start.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime'), APP = path.join(ROOT, 'apps', 'live_data');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let app = null;
const load = Module._load;
Module._load = function (req, parent, isMain) {
    if (req === './kit/mgu') return { run(a) { app = a; } };
    if (req.startsWith('./kit/')) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};
require(path.join(APP, 'main.js'));
const SPEC = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
const themes = require(path.join(KIT, 'themes')), { Recorder } = require(path.join(KIT, 'record'));

async function start(set, reason) {
    const S = {}, watches = [], visible = [], changed = [], errors = [];
    let loops = 0;
    SPEC.settings.forEach((s) => { S[s.key] = s.default; });
    Object.assign(S, set);
    const any = (o) => new Proxy(o, { get: (t, k) => (k in t ? t[k] : k === 'then' ? undefined : () => null) });
    const ctx = any({
        app: { startReason: reason }, spec: SPEC, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ld-start-')),
        ui: any({ image: async () => {}, onVisible: (fn) => visible.push(fn), isVisible: () => false }),
        settings: { get: (k) => S[k], set: (k, v) => { S[k] = v; changed.forEach((fn) => fn(k, v)); }, onChange: (fn) => changed.push(fn) },
        log: { info() {}, warn() {}, error: (...a) => errors.push(a.join(' ')) },
        theme: () => themes.theme('m_tricolour'), loop: () => { loops++; return { kick() {}, stop() {} }; }, canvas: (w, h) => new Recorder(w, h),
        signals: any({ hasNative: () => true, watch: async (iface, inst, hd) => { watches.push(hd); return { iface, available: true, proxy: {}, shutdown: async () => {} }; }, call: async () => null, proxy: async () => ({}) }),
        display: any({}), widget: any({}),
    });
    await app.start(ctx);
    await wait(100);
    return { ctx, watches, errors, loops: () => loops, show: () => visible.slice().forEach((fn) => fn('MAIN', true)),
        send: (f, v) => watches.filter((h) => h[f]).forEach((h) => h[f](v)) };
}

(async () => {
    let n = 0;
    const ok = (c, m) => { assert(c, m); n++; console.log('ok   ' + m); };
    ok(SPEC.autostart === true, 'the platform starts it with the car');
    let a = await start({ trips: false }, 'AUTOSTART');
    ok(!a.watches.length && !a.loops(), 'the trip computer off: nothing watched');
    a.show(); await wait(100);
    ok(a.loops() === 1, 'opened: it runs');
    a.show(); await wait(50);
    ok(a.loops() === 1, 'shown again: not started twice');
    a = await start({ trips: false }, 'AUTOSTART');
    a.ctx.settings.set('trips', true); await wait(100);
    ok(a.loops() === 1, 'the trip computer switched on: it runs');
    a = await start({}, 'ENTRY_POINT');
    ok(a.loops() === 1, 'opened from its tile: at once');
    a = await start({}, 'AUTOSTART');
    await wait(700);
    ok(a.loops() === 1 && a.watches.length > 0, 'started with the car: the trip computer\'s signals watched, never shown');
    for (let i = 0; i < 8; i++) { a.send('statusCarSpeed2', { speedVehicleCentreOfGravity: 72 / 0.015625 }); await wait(250); }
    const f = path.join(a.ctx.dataDir, 'trips.json'), tr = fs.existsSync(f) && JSON.parse(fs.readFileSync(f, 'utf8')).cur;
    ok(tr && tr.start > 0, 'a drive starts a trip by itself');
    ok(!a.errors.length, 'no errors ' + a.errors.join());
    console.log('Live Data start: ' + n + ' checks pass');
    process.exit(0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
