'use strict';
// eDrive's Battery Control at every start (apps/edrive/batterycontrol.js, issue #178): sent once per drive cycle at drive
// readiness, only with the setting on, on a plug-in hybrid, from the start default (Hybrid); never over a mode the driver
// chose; at most 3 requests until the car reports it; nothing again until the next start. Fake signals and clock. Node 8.
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { BatteryControl, TRY_MS, WINDOW_MS } = require(path.join(ROOT, 'apps', 'edrive', 'batterycontrol.js'));

let checks = 0;
const ok = (c, m) => { checks++; assert.ok(c, m); };

function make(opts) {
    opts = opts || {};
    let t = 1000;
    const logs = [], sent = [];
    const S = { bcAtStart: opts.off ? false : true };
    const sig = {
        watch: async (iface, inst, h) => { sig.h = h; sig.iface = iface; return { proxy: { name: 'fes' }, shutdown() {} }; },
        set: async (p, field, v) => { sent.push({ p, field, v }); if (opts.reject) throw new Error('refused'); },
    };
    const bc = new BatteryControl({ signals: sig, log: { info: (m) => logs.push(m), warn: (m) => logs.push('W ' + m) }, settings: { get: (k) => S[k] }, now: () => t, fresh: () => !!opts.fresh });
    bc.start();
    return { bc, sig, logs, sent, S, mode: (m) => sig.h.statusFESVehicleDynamicSwitchHMI({ actualValueModeDrivingExperience: m }), at: (dt) => { t += dt; bc.kick(); } };
}
const flush = () => new Promise((r) => setImmediate(r));

(async () => {
    // 1. a plug-in hybrid starting in Hybrid: one request at drive readiness, the car reports it on, nothing more
    let x = make(); await flush();
    ok(x.sig.iface === 'de.bmw.infotainment.drivingexcitement.FES', 'watches FES');
    x.mode('PHEV_HYBRID_STANDARD');
    x.bc.state(5); x.bc.state(8);
    ok(x.sent.length === 0, 'nothing before drive readiness (someone in, starting)');
    x.bc.state(10); await flush();
    ok(x.sent.length === 1 && x.sent[0].field === 'fesVehicleDynamicSwitchHMI' && x.sent[0].p.name === 'fes', 'one request at drive readiness');
    ok(x.sent[0].v.operationTargetModeDrivingExperience === 'PHEV_BATTERYCONTROL' && x.sent[0].v.operationSetupStartUpModusDrivingExperience === 'SIGNAL_UNBEFUELLT'
        && x.sent[0].v.operationUpdateTargetModusDrivingExperience === 3, 'the tested payload');
    x.mode('PHEV_BATTERYCONTROL');
    ok(x.logs.some((m) => /battery control: on \(the car reports it after 1 request\)/.test(m)), 'confirmed from the status (' + x.logs + ')');
    x.at(TRY_MS + 1); x.mode('PHEV_HYBRID_STANDARD'); x.at(TRY_MS + 1); await flush();
    ok(x.sent.length === 1, 'the driver back to Hybrid later in the drive: not forced again');
    // the next start: again
    x.bc.state(12); x.bc.state(5); x.bc.state(1); x.bc.state(5); x.bc.state(8); x.bc.state(10); await flush();
    ok(x.sent.length === 2, 'the next start (locked, slept, started): once more');
    // a state flicker within the cycle (10 -> 12 -> 10 without going below 8) is not a new start
    x.mode('PHEV_BATTERYCONTROL'); x.mode('PHEV_HYBRID_STANDARD'); x.bc.state(12); x.bc.state(10); await flush();
    ok(x.sent.length === 2, 'ending readiness and back (no restart): no new cycle');

    // 2. the setting off: never
    x = make({ off: true }); await flush();
    x.mode('PHEV_HYBRID_STANDARD'); x.bc.state(5); x.bc.state(10); x.at(TRY_MS + 1); await flush();
    ok(x.sent.length === 0, 'setting off: nothing sent');

    // 3. not a plug-in hybrid: never
    x = make(); await flush();
    x.mode('COMFORT'); x.bc.state(5); x.bc.state(10); x.at(TRY_MS + 1); await flush();
    ok(x.sent.length === 0, 'a car with COMFORT / SPORT modes: nothing sent');

    // 4. the driver's own mode at the start (Electric, Sport, Battery Control already): left as it is
    for (const m of ['PHEV_ELECTRIC_STANDARD', 'PHEV_SPORT_STANDARD', 'PHEV_HYBRID_ECO']) {
        x = make(); await flush();
        x.mode(m); x.bc.state(5); x.bc.state(10); x.at(TRY_MS + 1); await flush();
        ok(x.sent.length === 0 && x.logs.some((l) => /left as it is/.test(l)), m + ' at the start: left as it is');
    }
    x = make(); await flush();
    x.mode('PHEV_BATTERYCONTROL'); x.bc.state(5); x.bc.state(10); await flush();
    ok(x.sent.length === 0 && x.logs.some((l) => /already on/.test(l)), 'already on: nothing sent');

    // 5. the mode arrives after drive readiness: sent then (numbers as the binding may give them)
    x = make(); await flush();
    x.bc.state(5); x.bc.state(10); await flush();
    ok(x.sent.length === 0, 'no mode yet: waits');
    x.mode(17); await flush();
    ok(x.sent.length === 1, 'the mode (17 = Hybrid) comes: sent');

    // 6. not taken: 3 requests 5 s apart, then given up; the driver switching meanwhile stops it
    x = make(); await flush();
    x.mode('PHEV_HYBRID_STANDARD'); x.bc.state(5); x.bc.state(10); await flush();
    x.at(1000); await flush();
    ok(x.sent.length === 1, 'not again within 5 s');
    x.at(TRY_MS); await flush(); x.at(TRY_MS); await flush(); x.at(TRY_MS); await flush(); x.at(TRY_MS); await flush();
    ok(x.sent.length === 3 && x.logs.some((l) => /^W battery control: the car didn't take it after 3 requests/.test(l)), 'at most 3 requests, then given up (' + x.sent.length + ')');
    x = make(); await flush();
    x.mode('PHEV_HYBRID_STANDARD'); x.bc.state(5); x.bc.state(10); await flush();
    x.mode('PHEV_SPORT_STANDARD'); x.at(TRY_MS + 1); await flush();
    ok(x.sent.length === 1 && x.logs.some((l) => /the driver chose PHEV_SPORT_STANDARD, left as it is/.test(l)), 'the driver picks Sport after the first request: no more');

    // 7. the window: a car that reports its mode only a minute after readiness gets nothing
    x = make(); await flush();
    x.bc.state(5); x.bc.state(10); x.at(WINDOW_MS + 1000); x.mode('PHEV_HYBRID_STANDARD'); await flush();
    ok(x.sent.length === 0, 'more than a minute after drive readiness: nothing');

    // 7b. eDrive started with the car already drive-ready: this drive's start only just after the head unit booted
    x = make({ fresh: true }); await flush();
    x.mode('PHEV_HYBRID_STANDARD'); x.bc.state(10); await flush();
    ok(x.sent.length === 1, 'started with the head unit, the car already ready (Start pressed during boot): sent');
    x = make({ fresh: false }); await flush();
    x.mode('PHEV_HYBRID_STANDARD'); x.bc.state(10); x.at(TRY_MS + 1); await flush();
    ok(x.sent.length === 0, 'the app restarted mid-drive (not fresh): the driver\'s Hybrid left alone');

    // 8. a refused write is logged, not thrown
    x = make({ reject: true }); await flush();
    x.mode('PHEV_HYBRID_STANDARD'); x.bc.state(5); x.bc.state(10); await flush(); await flush();
    ok(x.logs.some((l) => /^W battery control: refused/.test(l)), 'a refused write: logged');

    // 8b. the write's reply late (timeout) while the car already reports it on: no warning
    x = make(); await flush();
    x.sig.set = (p, f, v) => { x.sent.push(v); return new Promise((res, rej) => { x.failLate = () => rej(new Error('timed out')); }); };
    x.mode('PHEV_HYBRID_STANDARD'); x.bc.state(5); x.bc.state(10); await flush();
    x.mode('PHEV_BATTERYCONTROL'); x.failLate(); await flush(); await flush();
    ok(x.sent.length === 1 && !x.logs.some((l) => /^W /.test(l)), 'no reply but the car reports it on: no warning (' + x.logs + ')');

    // 9. wiring: eDrive's background starts it with the car's state; app.json: the setting off by default, FES with "w"
    const fs = require('fs');
    const main = fs.readFileSync(path.join(ROOT, 'apps', 'edrive', 'main.js'), 'utf8');
    ok(/const bc = new BatteryControl\(\{ signals: bg\.signals, log, settings \}\)\.start\(\);[\s\S]{0,200}watchCondition\(bg\.signals, log, \(n\) => \{ bc\.state\(n\); low\.state\(n\); \}\);/.test(main), 'background(): started first, fed the car\'s state');
    ok(main.indexOf('new BatteryControl') < main.indexOf("if (hy === 'no'"), 'before the background\'s early return');
    const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'edrive', 'app.json'), 'utf8'));
    const st = spec.settings.find((s) => s.key === 'bcAtStart');
    const fes = spec.signals['de.bmw.infotainment.drivingexcitement.FES'];
    ok(st && st.default === false && st.type === 'bool', 'setting bcAtStart, off by default');
    ok(fes && fes._optional && fes.fesVehicleDynamicSwitchHMI === 'w' && /s/.test(fes.statusFESVehicleDynamicSwitchHMI), 'FES: the switch writable, the status subscribed, optional');

    console.log('edrive battery control: ' + checks + ' checks passed');
})().catch((e) => { console.log('FAIL ' + (e.stack || e)); process.exit(1); });
