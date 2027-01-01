'use strict';
process.env.MGU_APP_THEME = 'modern';
// Redline's intake air temperature for the Tach page (apps/redline/iat.js, issue #292): F40F first, OBD 0F when it
// is refused, the one that answered asked first after, the value kept 20 s and why a read missed, the back-off when the engine unit
// gives none, and the Tach page asking only while it shows. A stand-in link with crafted replies. Node 8 compatible.
const fs = require('fs'), path = require('path');
const TH = require('./redline_test_harness');
TH.hookKit();
const IatWatch = require(path.join(TH.ROOT, 'apps', 'redline', 'iat'));
const tally = TH.counter(), ok = tally.ok, sleep = TH.sleep;

/** A fake ReadOnlyDiag: answers(key) -> reply bytes or null, key 'F40F' / 'OBD F'. */
function fakeLink(answers) {
    const l = { asked: [] };
    l.wake = () => {};
    l.physical = (target, sid, data, timeoutMs, accept) => {
        const key = sid === 0x01 ? 'OBD ' + data[0].toString(16).toUpperCase() : data.map((b) => (b < 16 ? '0' : '') + b.toString(16).toUpperCase()).join('');
        l.asked.push(key);
        const r = target === 0x12 ? answers(key) : null;
        return Promise.resolve(r && accept(r) ? r : r || null);
    };
    return l;
}
const REFUSE = (sid) => [0x7F, sid, 0x31];
async function make(answers) {
    const logs = [], link = fakeLink(answers);
    const w = new IatWatch({ log: { info: (m) => logs.push('I ' + m), warn: (m) => logs.push('W ' + m) } }, () => link);
    w.start(); w.stop();
    await sleep(15);
    return { w, link, logs };
}
async function poll(w) { w.busy = false; w._poll(); await sleep(15); }

(async () => {
    // 1. F40F: 0x47 - 40 = 31 °C
    let s = await make((k) => (k === 'F40F' ? [0x62, 0xF4, 0x0F, 0x47] : null));
    ok(s.w.value() === 31, 'F40F: 71 - 40 = 31 °C (' + s.w.value() + ')');
    ok(s.link.asked.join() === 'F40F', 'only F40F asked (' + s.link.asked + ')');
    ok(s.logs.filter((m) => /intake air: read from the engine unit, 31/.test(m)).length === 1, 'logged once (' + s.logs + ')');
    s.w.t = Date.now() - 15000;
    ok(s.w.value() === 31, 'kept through a few missed reads (15 s)');
    s.w.t = Date.now() - 21000;
    ok(s.w.value() === null, 'stale after 20 s');

    // 1b. a read missing after a good one: logged with the reason, once a minute; the value kept
    let answer = true;
    s = await make((k) => (answer && k === 'F40F' ? [0x62, 0xF4, 0x0F, 0x47] : null));
    answer = false;
    await poll(s.w); await poll(s.w);
    const missed = s.logs.filter((m) => /intake air: a read missed \(F40F: no reply, OBD 0F: no reply\)/.test(m));
    ok(missed.length === 1 && s.w.value() === 31, 'a miss logged once with its reasons, the value kept (' + s.logs + ')');

    // 2. F40F refused: OBD 01 0F, then that one first
    s = await make((k) => (k === 'F40F' ? REFUSE(0x22) : k === 'OBD F' ? [0x41, 0x0F, 0x28] : null));
    ok(s.w.value() === 0, 'OBD 0F: 40 - 40 = 0 °C (' + s.w.value() + ')');
    ok(s.link.asked.join() === 'F40F,OBD F', 'F40F then OBD 0F (' + s.link.asked + ')');
    s.link.asked.length = 0;
    await poll(s.w);
    ok(s.link.asked[0] === 'OBD F', 'the one that answered first next time (' + s.link.asked + ')');

    // 3. nothing: 3 tries, logged once, then left alone for a minute
    s = await make(() => REFUSE(0x22));
    await poll(s.w); await poll(s.w);
    ok(s.w.value() === null && s.w.fails === 3, 'no value, 3 fails (' + s.w.fails + ')');
    ok(s.logs.filter((m) => /gives no intake air temperature/.test(m)).length === 1, 'the missing value logged once');
    s.link.asked.length = 0;
    await poll(s.w);
    ok(s.link.asked.length === 0, 'not asked again within a minute (' + s.link.asked + ')');
    s.w.triedT = Date.now() - 61000;
    await poll(s.w);
    ok(s.link.asked.length > 0, 'asked again after a minute');

    // 4. the Tach page asks only while it shows with More data on, never in the demo (main.js)
    const main = fs.readFileSync(path.join(TH.ROOT, 'apps', 'redline', 'main.js'), 'utf8');
    ok(main.includes("((page === 'tach' && showsIntake() && ui.isVisible('MAIN')) || (hud && hud.wantsIntake())) && !car.data().demo") && main.includes('const showsIntake = () => !modern() || moreData();'),
        'intake air is read only for the Tach page or an active M readout outside demo mode');
    ok(/low1\('Coolant', deg\(d\.coolant/.test(main) && /if \(more\) low1\('Intake'/.test(main) && !/'Water'/.test(main), 'Tach: Oil, Coolant, and the intake air with More data on (no "Water")');

    // 5. the warm shift band: a setting, off by default, its steps labelled
    const spec = JSON.parse(fs.readFileSync(path.join(TH.ROOT, 'apps', 'redline', 'app.json'), 'utf8'));
    const band = spec.settings.find((x) => x.key === 'shiftBand');
    ok(band && band.default === -1 && band.steps.every((v) => band.labels[String(v)]), 'shiftBand: off by default, every step labelled');

    console.log('redline intake air: ' + tally.checks + ' checks, ' + tally.fails + ' failed');
    process.exit(tally.fails ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + (e.stack || e)); process.exit(1); });
