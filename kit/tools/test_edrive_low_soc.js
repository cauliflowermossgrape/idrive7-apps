'use strict';
// eDrive's Sport at a low charge (apps/edrive/lowsoc.js, issue #178): off by default; once per drive, from the modes
// chosen, to the Sport mode chosen when the charge falls to the level set; confirmed from the car's mode; at most 3
// requests; a driver who changes mode afterwards is left alone. Fake mode switch (batterycontrol.js's part) and clock.
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..', '..');
const { LowSoc, TRY_MS } = require(path.join(ROOT, 'apps', 'edrive', 'lowsoc.js'));

let checks = 0;
const ok = (c, m) => { checks++; assert.ok(c, m); };

function make(set, opts) {
    opts = opts || {};
    let t = 1000;
    const logs = [], sent = [];
    const S = Object.assign({ lowSocMode: 'sport', lowSocAt: 20, lowSocFrom: 'both' }, set || {});
    const bc = {
        phev: true, mode: opts.mode || 'PHEV_HYBRID_STANDARD', fns: [],
        onMode(fn) { this.fns.push(fn); return this; },
        write(m) { sent.push(m); return opts.reject ? Promise.reject(new Error('refused')) : Promise.resolve(); },
        set(m) { this.mode = m; this.fns.forEach((fn) => fn(m)); },
    };
    const low = new LowSoc({ bc, settings: { get: (k) => S[k] }, log: { info: (m) => logs.push(m), warn: (m) => logs.push('W ' + m) }, now: () => t, fresh: () => false });
    return { low, bc, logs, sent, S, at: (dt) => { t += dt; low.kick(); }, now: () => t, drive: () => { low.state(5); low.state(10); } };
}

(async () => {
    // 1. Hybrid, the charge falls past 20 %: Sport once, confirmed; nothing more that drive
    let x = make();
    x.drive();
    x.low.soc(35, x.now()); x.low.soc(21, x.now());
    ok(x.sent.length === 0, 'above the level: nothing');
    ok(x.low.wantsSoc(), 'asks for the charge while the switch is to come');
    x.low.soc(19.6, x.now());
    ok(x.sent.length === 1 && x.sent[0] === 'PHEV_SPORT_STANDARD', 'at the level: Sport (' + x.sent + ')');
    x.bc.set('PHEV_SPORT_STANDARD');
    ok(x.logs.some((l) => /low charge: PHEV_SPORT_STANDARD \(the car reports it after 1 request\)/.test(l)), 'confirmed (' + x.logs + ')');
    ok(!x.low.wantsSoc(), 'done: no more charge reads for it');
    x.bc.set('PHEV_HYBRID_STANDARD'); x.low.soc(15, x.now()); x.at(TRY_MS + 1);
    ok(x.sent.length === 1, 'the driver back in Hybrid: left there for the drive');
    // the next drive: again
    x.low.state(12); x.low.state(3); x.low.state(5); x.low.state(8); x.low.state(10); x.low.soc(15, x.now());
    ok(x.sent.length === 2, 'the next drive, still low: once more');

    // 2. off by default (app.json) and off here: never
    x = make({ lowSocMode: 'off' });
    x.drive(); x.low.soc(5, x.now()); x.at(TRY_MS + 1);
    ok(x.sent.length === 0 && !x.low.wantsSoc(), 'off: nothing sent, nothing read');

    // 3. modes: Electric too; never from Battery Control or Sport; "Hybrid only" leaves Electric alone
    x = make({}, { mode: 'PHEV_ELECTRIC_STANDARD' }); x.drive(); x.low.soc(18, x.now());
    ok(x.sent.length === 1, 'from Electric: switched');
    for (const m of ['PHEV_BATTERYCONTROL', 'PHEV_SPORT_STANDARD', 'PHEV_SPORT_PLUS']) {
        x = make({}, { mode: m }); x.drive(); x.low.soc(10, x.now());
        ok(x.sent.length === 0 && !x.low.wantsSoc(), 'from ' + m + ': nothing');
    }
    x = make({ lowSocFrom: 'hybrid' }, { mode: 'PHEV_ELECTRIC_STANDARD' }); x.drive(); x.low.soc(10, x.now());
    ok(x.sent.length === 0, 'Hybrid only: Electric left alone');
    x = make({ lowSocFrom: 'electric' }, { mode: 'PHEV_HYBRID_ECO' }); x.drive(); x.low.soc(10, x.now());
    ok(x.sent.length === 0, 'Electric only: Hybrid left alone');
    x = make({ lowSocMode: 'sportPlus', lowSocAt: 30 }); x.drive(); x.low.soc(29, x.now());
    ok(x.sent[0] === 'PHEV_SPORT_PLUS', 'Sport Plus at 30 %');
    x = make({}, {}); x.bc.phev = false; x.drive(); x.low.soc(5, x.now());
    ok(x.sent.length === 0, 'not a plug-in hybrid: nothing');

    // 4. a stale charge (over a minute old) doesn't count; a drive not started (no state 10) neither
    x = make(); x.drive(); x.low.soc(10, x.now() - 70000);
    ok(x.sent.length === 0, 'a charge read over a minute ago: nothing');
    x = make(); x.low.state(5); x.low.soc(10, x.now());
    ok(x.sent.length === 0, 'someone in, not drive-ready: nothing');

    // 5. not taken: 3 requests 5 s apart, then given up; the driver choosing another mode after a request stops it
    x = make(); x.drive(); x.low.soc(10, x.now());
    x.at(1000); ok(x.sent.length === 1, 'not again within 5 s');
    x.low.soc(10, x.now() + 5000); x.at(TRY_MS); x.low.soc(10, x.now()); x.at(TRY_MS); x.low.soc(10, x.now()); x.at(TRY_MS);
    ok(x.sent.length === 3 && x.logs.some((l) => /^W low charge: the car didn't take PHEV_SPORT_STANDARD after 3 requests/.test(l)), 'at most 3, then given up (' + x.sent.length + ')');
    x = make(); x.drive(); x.low.soc(10, x.now());
    x.bc.set('PHEV_ELECTRIC_STANDARD'); x.at(TRY_MS + 1); x.low.soc(10, x.now());
    ok(x.sent.length === 1 && x.logs.some((l) => /the driver chose PHEV_ELECTRIC_STANDARD, left as it is/.test(l)), 'the driver picks Electric after the request: left alone');

    // 6. a refused request is logged
    x = make({}, { reject: true }); x.drive(); x.low.soc(10, x.now()); await new Promise((r) => setImmediate(r));
    ok(x.logs.some((l) => /^W low charge: refused/.test(l)), 'a refused request: logged');

    // 7. wiring and settings
    const main = fs.readFileSync(path.join(ROOT, 'apps', 'edrive', 'main.js'), 'utf8');
    ok(/const low = new LowSoc\(\{ bc, settings, log \}\);/.test(main) && /low\.state\(n\)/.test(main), 'background(): made with the mode switch, fed the car\'s state');
    ok(/!\(wanted\(\) \|\| forLow\)/.test(main) && /low\.soc\(soc, Date\.now\(\)\)/.test(main), 'background(): reads the charge while it asks');
    ok(/lowSoc\.soc\(live\.soc, live\.socT\)/.test(main), 'opened: the app\'s own charge goes to it');
    const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'edrive', 'app.json'), 'utf8'));
    const g = (k) => spec.settings.find((s) => s.key === k);
    ok(g('lowSocMode') && g('lowSocMode').default === 'off' && g('lowSocAt').default === 20 && g('lowSocFrom').default === 'both', 'settings: off by default, 20 %, Electric and Hybrid');

    console.log('edrive low charge: ' + checks + ' checks passed');
})().catch((e) => { console.log('FAIL ' + (e.stack || e)); process.exit(1); });
