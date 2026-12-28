'use strict';
// Engine Config started with the car (#364, apps/live_adjustments/main.js lazyStart, app.json "autostart"): idle with
// "Open after every start" off, the flap opened with it on, through the app's own main.js against a fake engine unit.
//   node kit/tools/test_live_adjustments_start.js
const assert = require('assert');
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime');
const APP = path.join(ROOT, 'apps', 'live_adjustments');
const realDiag = require(path.join(KIT, 'diag'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let app = null, sent = [];
class FakeDiag extends EventEmitter {
    async init() { this.available = true; return this; }
    async physical(target, sid, data) {
        sent.push([target, sid].concat(data));
        if (sid === 0x22 && data[0] === 0xF1 && data[1] === 0x50) return [0x62, 0xF1, 0x50, 0x0F, 0x23, 0x00];
        if (sid === 0x22 && (data[0] === 0x62 || data[0] === 0x64)) return [0x62, data[0], data[1], 0, 0];
        return sid === 0x2F ? [0x6F].concat(data) : [0x7F, sid, 0x31];
    }
}
const stubs = { './kit/mgu': { run(a) { app = a; } }, './kit/diag': Object.assign({}, realDiag, { Diag: FakeDiag }) };
const load = Module._load;
Module._load = function (req, parent, isMain) {
    if (stubs[req]) return stubs[req];
    if (req.startsWith('./kit/')) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};
require(path.join(APP, 'main.js'));
const SPEC = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
const themes = require(path.join(KIT, 'themes')), { Recorder } = require(path.join(KIT, 'record'));

async function start(set, reason, shown) {
    sent = [];
    const S = {}, watches = [], visible = [], changed = [];
    let loops = 0;
    SPEC.settings.forEach((s) => { S[s.key] = s.default; });
    Object.assign(S, set);
    const ctx = {
        app: { startReason: reason }, spec: SPEC, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ec-start-')),
        ui: { image: async () => {}, onClick() {}, onVisible: (fn) => visible.push(fn), onFocus() {}, isVisible: () => !!shown },
        settings: { get: (k) => S[k], set: (k, v) => { S[k] = v; changed.forEach((fn) => fn(k, v)); }, onChange: (fn) => changed.push(fn) },
        log: { info() {}, warn() {}, error(...a) { console.log('error', ...a); } },
        theme: () => themes.theme('m_tricolour'), loop: () => { loops++; return { kick() {}, stop() {} }; }, canvas: (w, h) => new Recorder(w, h),
        signals: { watch: async (iface, inst, hd) => { watches.push(hd); return { iface, available: true, proxy: {}, shutdown: async () => {} }; }, call: async () => null },
        display: {}, sheet: () => false, hideButton() {}, onLayout() {}, onTab() {}, onPanic() {},
    };
    await app.start(ctx);
    await wait(50);
    return { ctx, watches, loops: () => loops, show: () => visible.slice().forEach((fn) => fn('MAIN', true)),
        state: (n) => watches.filter((h) => h.VehicleCondition).forEach((h) => h.VehicleCondition({ statusConditionVehicle: n })) };
}
const flap = () => sent.filter((r) => r[1] === 0x2F);
const open = (r) => r[2] === 0x60 && r[3] === 0xFD && r[4] === 0x03 && (r[5] || r[6]);

(async () => {
    let n = 0;
    const ok = (c, m) => { assert(c, m); n++; console.log('ok   ' + m); };
    let a = await start({ arm: 'on' }, 'AUTOSTART');
    await wait(300);
    ok(!a.watches.length && !sent.length && !a.loops(), 'started with the car, the option off: nothing watched, asked or sent');
    a.show(); await wait(400);
    ok(a.watches.length > 0 && a.loops() === 1 && sent.length > 0 && !flap().length, 'opened: it runs, and sends no flap command by itself');
    a.show(); await wait(50);
    ok(a.loops() === 1, 'shown again: not started twice');

    a = await start({ openAtStart: 'on' }, 'AUTOSTART');
    ok(!a.watches.length, 'the option on, the flap disarmed: idle');

    a = await start({ arm: 'on', openAtStart: 'on' }, 'AUTOSTART');
    a.state(5); await wait(600);
    ok(!flap().length, 'the option on, ignition off: no flap command');
    a.state(10); await wait(700);
    ok(flap().length === 1 && open(flap()[0]), 'ignition on: the flap opened, once (' + JSON.stringify(flap()) + ')');

    a = await start({ arm: 'on' }, 'AUTOSTART');
    a.ctx.settings.set('openAtStart', 'on'); await wait(200);
    ok(a.loops() === 1, 'the option switched on: it runs');
    a = await start({}, 'ENTRY_POINT');
    ok(a.loops() === 1, 'opened from its tile: at once, as before');
    console.log('Engine Config start: ' + n + ' checks pass');
    process.exit(0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
