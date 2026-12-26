'use strict';
/* apps/ambient_config/lever.js: three quick flasher pulls count once; one or two do not, nor the high beam held, a set
 * that starts too soon after the beam was on, pulls too far apart, or a set in the pause after one. */
const assert = require('assert');
const path = require('path');
const { Lever, beamOf, ARM_MS, PULSE_MS, GAP_MS, COOL_MS, HOLD_MS } = require(path.join(__dirname, '..', '..', 'apps', 'ambient_config', 'lever.js'));

let n = 0;
const ok = (c, m) => { assert(c, m); n++; console.log('ok   ' + m); };
const pull = (lv, t, ms) => { lv.beam(true, t); return lv.beam(false, t + ms); };
/* three pulls of 0.3 s, 0.4 s apart, from t: whether the last one made the set */
const three = (lv, t) => [pull(lv, t, 300), pull(lv, t + 700, 300), pull(lv, t + 1400, 300)];
const lv = new Lever();
lv.beam(false, 0);
ok(three(lv, ARM_MS + 100).join() === 'false,false,true', 'off 1 s, then three quick pulls: the third makes the set, the first two not');
lv.beam(false, 5000);
ok(!pull(lv, 6200, 300) && !pull(lv, 6900, 300), 'one or two pulls: nothing');
ok(!pull(lv, 6900 + 300 + GAP_MS + 200, 300), 'a third pull too long after the second: no set (a new one starts)');
lv.beam(false, 30000);
ok(!pull(lv, 31100, PULSE_MS + 500), 'the high beam held 2 s: not a pull');
ok(!three(lv, 31100 + PULSE_MS + 500 + 200)[2], 'a set starting 0.2 s after the high beam: not off for 1 s, does not count');
lv.beam(false, 40000);
lv.cool(41000);
ok(!three(lv, 41100)[2], 'within the pause after a set: does not count');
lv.beam(false, 45000);
ok(three(lv, 46100)[2], 'after the pause: counts again');
ok(beamOf('EIN') === true && beamOf('AUS') === false && beamOf(1) === true && beamOf(0) === false && beamOf('UNGUELTIG') === null, 'the signal by name or number');
const l2 = new Lever();
l2.beam(false, 0); l2.beam(null, 500); l2.beam(false, 600);
ok(!three(l2, 1200)[2], 'unknown in between: armed again only after 1 s off');
// while the strobe flashes: its own flashes (on 0.1 s, off 0.1 s, read every 0.1 s) never stop it, the lever held does
const l3 = new Lever();
const flashFor = (lv, t0, ms) => { let hit = false; for (let t = t0; t < t0 + ms; t += 100) hit = lv.flashing(Math.floor((t - t0) / 100) % 2 === 0, t) || hit; return hit; };
ok(!flashFor(l3, 0, 10000), 'the strobe\'s flashes alone: no stop');
let stopAt = null;
for (let t = 10000; t < 10000 + HOLD_MS + 500 && stopAt === null; t += 100) if (l3.flashing(true, t)) stopAt = t;
ok(stopAt !== null && stopAt - 10000 >= HOLD_MS, 'the lever held while it flashes: stops it after ' + HOLD_MS / 1000 + ' s');
const l4 = new Lever();
ok(!flashFor(l4, 0, 600) && !l4.flashing(true, 600) && !l4.flashing(true, 600 + HOLD_MS - 100), 'held a little less: not yet');
// holds the strobe broke off (#317): each is the lever, not a flash, so the next clean hold still takes HOLD_MS
const lb = new Lever();
const hold = (lv, t0, ms) => { let at = null; for (let t = t0; t < t0 + ms; t += 100) if (lv.flashing(true, t) && at === null) at = t; lv.flashing(false, t0 + ms); return at; };
flashFor(lb, 0, 3000);
ok(hold(lb, 3000, 1500) === null && hold(lb, 5000, 1900) === null && hold(lb, 8000, 1200) === null, 'broken holds shorter than ' + HOLD_MS / 1000 + ' s: no stop');
ok(lb.holdMs() === HOLD_MS, 'broken holds do not raise the hold needed (' + lb.holdMs() / 1000 + ' s)');
flashFor(lb, 10000, 2000);
const clean = hold(lb, 12000, HOLD_MS + 300);
ok(clean !== null && clean - 12000 === HOLD_MS, 'then a clean hold of ' + HOLD_MS / 1000 + ' s stops it');
const seen = lb.flashSeen();
ok(seen && seen.reads > 0 && seen.on > 0.5 && seen.on < 1 && seen.onMax >= HOLD_MS && seen.hold === HOLD_MS, 'what the reads showed, for the log');
ok(new Lever().flashSeen() === null, 'nothing read: nothing to log');
// a flash that kept the signal on longer (0.5 s) still raises it, to three times that
const lf = new Lever();
lf.flashing(true, 0); lf.flashing(true, 500); lf.flashing(false, 600);
ok(lf.holdMs() === Math.max(HOLD_MS, 3 * 500), 'a longer flash of its own: the hold needed follows it');
// the strobe's last flashes, then it ends: no new start from them
const l5 = new Lever();
l5.beam(false, 0);
l5.beam(true, 1500); l5.beam(false, 1600); l5.beam(true, 1800); l5.beam(false, 1900);
l5.flashEnd(2000);
ok(!l5.beam(true, 2100) && !l5.beam(false, 2200) && !three(l5, 2300)[2], 'just after the strobe ends: its flashes and pulls start nothing');
l5.beam(false, 6000);
ok(three(l5, 7100)[2], 'a while later: three pulls start it again');
// the number of pulls (issue #304): 2 to 5 from the Strobe page's setting, else 3; changed while running
const { pullsOf } = require(path.join(__dirname, '..', '..', 'apps', 'ambient_config', 'lever.js'));
ok(pullsOf('2') === 2 && pullsOf(5) === 5 && pullsOf('1') === 3 && pullsOf('6') === 3 && pullsOf(undefined) === 3 && pullsOf('x') === 3 && pullsOf(2.5) === 3, 'the count: 2 to 5, else 3');
const pulls = (lv, t, k) => { const r = []; for (let i = 0; i < k; i++) r.push(pull(lv, t + i * 700, 300)); return r; };
const l6 = new Lever({ pulls: '2' });
l6.beam(false, 0);
ok(pulls(l6, 1100, 2).join() === 'false,true', 'set to 2: the second pull makes the set');
const l7 = new Lever({ pulls: 5 });
l7.beam(false, 0);
ok(pulls(l7, 1100, 5).join() === 'false,false,false,false,true', 'set to 5: three or four do nothing, the fifth makes the set');
l7.pulls = 4; l7.beam(false, 10000);
ok(pulls(l7, 11100, 4)[3] === true, 'changed to 4 while running: the fourth');
const fs = require('fs'), main = fs.readFileSync(path.join(__dirname, '..', '..', 'apps', 'ambient_config', 'main.js'), 'utf8');
ok(/new Lever\(\{ pulls: settings\.get\('strobeLeverPulls'\), hold: settings\.get\('strobeLeverHold'\) \}\)/.test(main) && /key === 'strobeLeverPulls'\) lever\.pulls = pullsOf/.test(main), 'main.js: the setting at the start and on each change');
ok(/'Lever start: flash the high beam ' \+ pulls \+ ' times quickly while parked to start it\. Hold the stalk on ' \+ holdS \+ ' to stop it\.'/.test(main), 'the Strobe page says how Lever start works');
ok(/settings\.set\('strobeLeverHold'/.test(main) && /lever\.hold = holdOf\(settings\.get\('strobeLeverHold'\)\)/.test(main), 'the Strobe page sets the hold, and the lever follows it');
const spec = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'apps', 'ambient_config', 'app.json'), 'utf8'));
const st = spec.settings.find((x) => x.key === 'strobeLeverPulls');
ok(st && st.default === '3' && st.options.map((o) => o[0]).join() === '2,3,4,5', 'the setting: 2 to 5, 3 by default');
const sh = spec.settings.find((x) => x.key === 'strobeLeverHold');
ok(sh && sh.default === '2000' && sh.options.map((o) => o[0]).join() === '500,1000,2000', 'the hold setting: 0.5, 1 or 2 s, 2 s by default');
// a shorter hold (#317, second comment): the strobe's own flashes still never stop it, a hold of that length does
[500, 1000].forEach((ms) => {
    const lv = new Lever({ hold: String(ms) });
    ok(lv.hold === ms && !flashFor(lv, 0, 10000), ms / 1000 + ' s hold: the strobe\'s flashes alone never stop it');
    const at = hold(lv, 10000, ms + 300);
    ok(at !== null && at - 10000 === ms, ms / 1000 + ' s hold: a hold that long stops it (' + (at - 10000) + ' ms)');
    const lv2 = new Lever({ hold: ms });
    flashFor(lv2, 0, 2000); hold(lv2, 2000, ms - 200); hold(lv2, 4000, ms - 100);
    ok(lv2.holdMs() === ms, ms / 1000 + ' s hold: holds broken off just short of it do not raise it (' + lv2.holdMs() + ' ms)');
    const lv3 = new Lever({ hold: ms });
    lv3.flashing(true, 0); lv3.flashing(false, 200);
    ok(lv3.holdMs() === Math.max(ms, 600), ms / 1000 + ' s hold: a long flash of its own (0.2 s) still raises it to three times that (' + lv3.holdMs() + ' ms)');
});
ok(new Lever({ hold: '7' }).hold === HOLD_MS && new Lever().hold === HOLD_MS, 'no or a wrong hold: ' + HOLD_MS / 1000 + ' s');
// the main beam for a car whose flasher status stays off (#347)
{
    const { Beams, mainOf } = require(path.join(__dirname, '..', '..', 'apps', 'ambient_config', 'lever.js'));
    ok(mainOf('OFF_MAB') === false && mainOf(1) === false && mainOf('ON_MAB_MODE_3') === true && mainOf(6) === true && mainOf('SIGNAL_UNGUELTIG') === null && mainOf(undefined) === null, 'the main beam by name or number');
    /* pulls of 0.3 s, 0.7 s apart, the flasher read every 100 ms; f / m: when each signal is on for a pull (ms from its start) */
    const drive = (f, m, n) => {
        const b = new Beams(), l = new Lever(), hits = [];
        const at = (r, t) => { for (let i = 0; i < n; i++) { const d = t - 2000 - i * 700; if (r && d >= r[0] && d < r[1]) return true; } return false; };
        let lastM = null;
        for (let t = 0; t < 2000 + n * 700 + 1000; t += 10) {
            const mm = m === undefined ? null : at(m, t);
            if (mm !== null && mm !== lastM) { lastM = mm; const on = b.main(mm ? 'ON_MAB_MODE_3' : 'OFF_MAB'); if (l.beam(on, t)) hits.push(t); }
            if (t % 100 === 0) { const on = b.flasher(at(f, t) ? 'EIN' : 'AUS'); if (b.took) l.count = 0; if (l.beam(on, t)) hits.push(t); }
        }
        return hits.length;
    };
    ok(drive(null, [0, 300], 3) === 1 && drive(null, [0, 300], 2) === 0, 'main beam only (an XM): three pulls make a set, two do not');
    ok(drive([0, 300], undefined, 3) === 1, 'flasher only: as before');
    ok(drive([0, 300], [20, 320], 3) === 1 && drive([0, 300], [20, 320], 2) === 0 && drive([100, 400], [0, 300], 3) === 1 && drive([100, 400], [0, 300], 2) === 0, 'both, either first: each pull counts once');
    ok(drive([350, 550], [0, 300], 2) === 0, 'the flasher after the main beam went off: the same pull is not counted twice');
}
// the log of what the lever did (#347)
{
    const said = [], say = require(path.join(__dirname, '..', '..', 'apps', 'ambient_config', 'lever.js')).leverLog({ info: (m) => said.push(m) });
    ['AUS', 'AUS', 'EIN', 'AUS', undefined].forEach((v) => say.value('flasher', v));
    ok(said.length === 3 && /flasher "AUS"/.test(said[0]) && /flasher "EIN"/.test(said[1]) && /flasher null/.test(said[2]), 'each new lever value logged once: ' + said);
    say.pull(300, 1, 3); say.pull(2500, 0, 3); say.refused('driving');
    ok(/300 ms, pull 1 of 3/.test(said[3]) && /2500 ms, not a quick pull/.test(said[4]) && /not started: driving/.test(said[5]), 'pulls and why not: ' + said.slice(3));
    for (let i = 0; i < 100; i++) { say.pull(100, 1, 3); say.value('x', i); }
    ok(said.length < 45, 'the log stays short: ' + said.length);
}
console.log('ambient lever: ' + n + ' checks pass');
