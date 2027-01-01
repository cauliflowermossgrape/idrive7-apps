'use strict';

// Redline HUD: the parts that run without a head unit or cluster-render.
//   node kit/tools/test_redline_hud.js
// - every layout, palette and switch combination draws both layers without throwing, and the Rev bar
//   switch really removes the bar;
// - the readouts row: units, the four-item cap (a cold / hot warning keeps its place), missing data;
// - the shift cue: counts in, flashes before the point by the lead, holds, ends on the upshift, a
//   lift or the drop after a shift without a gear signal, and flags the limiter;
// - the scripted demo drive stays in range; settings in the code exist in app.json and vice versa;
// - 2.0.1's tyres: Redline's own reading, the readout and its 2x2 block, the tyre widget with every part, unit and label size;
// - 2.0's electrical readouts: a petrol / diesel car never shows the hybrid ones; electrical.js reads what eDrive reads.

const fs = require('fs');
const path = require('path');
const TH = require('./redline_test_harness');
const ROOT = TH.ROOT;
const APP = path.join(ROOT, 'apps', 'redline');

// the app requires the kit as './kit/...' (where the build puts it)
TH.hookKit();
const Hud = require(path.join(APP, 'hud'));
const Draw = require(path.join(APP, 'hud-draw'));
const { Canvas } = require(path.join(ROOT, 'kit', 'runtime', 'canvas'));

const tally = TH.counter(), ok = tally.ok;

/* ---------- settings: every key the HUD code reads is declared, with the default it expects ---------- */
const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
const declared = {};
spec.settings.forEach((s) => { if (s.key) declared[s.key] = s; });
const src = ['hud.js', 'hud-draw.js', 'main.js', 'hud-tyres.js', 'tyres.js', 'hud-signals.js', 'm-layout.js', 'm-studio.js'].map((f) => fs.readFileSync(path.join(APP, f), 'utf8')).join('\n');
const used = {};
src.replace(/settings\.(?:get|set)\('(hud[A-Za-z]*)'/g, (m, k) => { used[k] = true; return m; });
src.replace(/on\('(hud[A-Za-z]*)'\)/g, (m, k) => { used[k] = true; return m; });
Object.keys(used).forEach((k) => ok(declared[k], 'setting ' + k + ' is used but not in app.json'));
Object.keys(declared).filter((k) => /^hud/.test(k)).forEach((k) => ok(used[k] || k === 'hudAll' || /hudLead|hudFps|hudSize|hudX|hudY|hudUnlit|hudStyle|hudPalette|hudChip|hudPeak|hudShake|hudLightStyle|hudTempsMode|hudTempUnit|hudBoostUnit|hudTorqueUnit|hudPowerUnit|hudHybridMode|hudHybridSetup|hudInd[A-Z]|hudIndicators|hudRo[A-Z]/.test(k) && src.indexOf("'" + k + "'") >= 0,
    'setting ' + k + ' is in app.json but never read'));

const settingsOf = (over) => ({
    get: (k) => (over && k in over ? over[k] : declared[k] ? declared[k].default : undefined),
});
const optsDefault = Hud.optsFrom(settingsOf());
ok(optsDefault.bar === true && optsDefault.rpm === true && optsDefault.lights === true, 'defaults: rev bar, rpm readout and lights on');
ok(optsDefault.torque === false && optsDefault.power === false && optsDefault.g === false && optsDefault.throttle === false && optsDefault.outside === false, 'defaults: the extra readouts are off');

/* ---------- drawing: every layout, palette and switch, both layers ---------- */
const LAYOUTS = ['standard', 'minimal', 'wings', 'digital', 'vfd', 'vector', 'arc', 'ramp', 'dial', 'pill'];
const lit = (cv) => { let n = 0; for (let i = 3; i < cv.d.length; i += 4) if (cv.d[i]) n++; return n; };
function frame(o, extra) {
    return Object.assign({
        d: { rpm: 5200, gear: 3, stage: 'D' }, shift: 5550, redline: 6550, max: 8000, blink: true, down: 2, peak: 6100,
        chip: { verdict: 'LATE', age: 300, burst: true }, cue: { from: 4050, at: 5550, shift: false, limiter: false },
        readouts: [{ label: 'BOOST', value: '1.2', tone: 'text' }, { label: 'OIL', value: '41°', tone: 'cold' }], mode: 'M', opts: o,
    }, extra || {});
}
LAYOUTS.forEach((style) => ['colour', 'amber', 'ice'].forEach((palette) => [true, false].forEach((on) => {
    const o = Object.assign({}, optsDefault, { style: style, palette: palette, bar: on, lights: on, gt3: on, rpm: on, gear: on, mode: on, peak: on });
    ['bg', 'fg', 'both'].forEach((layer) => {
        const cv = new Canvas(Draw.IW, Draw.IH);
        try { Draw.drawLayer(cv, frame(o, { cue: { from: 4050, at: 5550, shift: on, limiter: !on } }), layer); }
        catch (e) { ok(false, style + '/' + palette + '/' + layer + ' threw: ' + e.message); }
    });
})));
// the Rev bar switch removes the bar (minimal has none to remove; on dial the band is the shift lights too, so it
// stays while they are on; ramp's lights are their own row since 2.0.21, so its gauge goes)
// (pill: its panel is most of the picture, so only its ring goes: fewer lit pixels, the panel kept)
LAYOUTS.filter((s) => ['minimal', 'dial'].indexOf(s) < 0).forEach((style) => {
    const px = (bar) => { const cv = new Canvas(Draw.IW, Draw.IH); Draw.drawLayer(cv, frame(Object.assign({}, optsDefault, { style: style, bar: bar }), { readouts: [], chip: null }), 'both'); return lit(cv); };
    if (style === 'pill') {
        const pic = (bar) => { const cv = new Canvas(Draw.IW, Draw.IH); Draw.drawLayer(cv, frame(Object.assign({}, optsDefault, { style: style, bar: bar }), { readouts: [], chip: null }), 'both'); return cv; };
        const a = pic(true), b = pic(false), i = (Math.round(70 - 37) * Draw.IW + 54) * 4;   // the ring's top
        ok(px(false) === px(true) && (a.d[i] !== b.d[i] || a.d[i + 1] !== b.d[i + 1]), 'pill: Rev bar off removes the ring round the gear, the panel stays');
    } else ok(px(false) < px(true) * 0.6, style + ': Rev bar off still draws most of the bar');
});
// pill: the panel reddens through the count-in; from the shift point and on the limiter it flashes (solid red, then
// grey), grey below the count-in and with the shift lights off
{
    const panel = (rpm, cue, extra) => { const cv = new Canvas(Draw.IW, Draw.IH);
        Draw.drawLayer(cv, frame(Object.assign({}, optsDefault, { style: 'pill', lights: !(extra && extra.off) }),
            { d: { rpm: rpm, gear: 3, stage: 'D' }, readouts: [], chip: null, peak: 0, blink: !(extra && extra.dark), cue: Object.assign({ from: 4400, at: 5550, shift: false, limiter: false }, cue) }), 'both');
        const i = (112 * Draw.IW + 250) * 4; return cv.d[i] - cv.d[i + 1]; };
    const low = panel(3000), half = panel(4975), at = panel(5600, { shift: true }), dark = panel(5600, { shift: true }, { dark: true });
    ok(low < 20 && half > low + 40 && at > half + 40 && dark < 20 && panel(6560, { limiter: true }) > half + 40 && panel(5600, { shift: true }, { off: true }) < 20,
        'pill: grey (' + low + '), redder through the count-in (' + half + '), flashing solid red (' + at + ') and grey (' + dark + ') from the shift point; grey with the shift lights off');
}
// only the shift lights (everything else off) still draws something
{
    const o = Object.assign({}, optsDefault, { style: 'vfd', bar: false, rpm: false, gear: false, mode: false });
    const cv = new Canvas(Draw.IW, Draw.IH);
    Draw.drawLayer(cv, frame(o, { readouts: [], chip: null, down: 0 }), 'both');
    ok(lit(cv) > 200, 'VFD with only the shift lights draws them');
}

/* ---------- readouts ---------- */
const o = Object.assign({}, optsDefault, { rpm: true, boost: true, torque: true, power: true, throttle: true, g: true, outside: true,
    boostUnit: 'psi', torqueUnit: 'lbft', powerUnit: 'hp', smartTemps: true });
const x = { torque: 420, pedal: 97, gLat: 0.6, gLong: -0.8, outside: 2 };
let r = Hud.readoutsFor({ rpm: 5500, oil: 40, coolant: 90 }, 70, 1.2, { rpm: 4500, cold: true }, o, x);
ok(r.length === Hud.MAX_READOUTS, 'at most ' + Hud.MAX_READOUTS + ' readouts: ' + r.length);
ok(r.some((it) => it.label === 'OIL' && it.tone === 'cold'), 'a cold oil temperature keeps its place');
ok(r.some((it) => it.label === 'LIMIT'), 'the cold limit keeps its place');
ok(!r.some((it) => it.label === 'WATER'), 'water at operating temperature is hidden (smart temps)');
r = Hud.readoutsFor({ rpm: 5500 }, null, null, null, Object.assign({}, o, { rpm: false, boost: false, oil: false, coolant: false, gearbox: false, outside: false, throttle: false, g: false, powerUnit: 'kw', torqueUnit: 'nm' }), { torque: 400 });
ok(JSON.stringify(r) === JSON.stringify([{ label: 'TORQUE', value: '400', tone: 'text' }, { label: 'KW', value: '230', tone: 'text' }]), 'torque Nm and power kW: ' + JSON.stringify(r));
// kgm: 420 Nm = 42.8 kgm, rounded to 1 (not to 5 as Nm and lb-ft); lb-ft: 420 Nm = 309.8, to 5
{
    // the intake air (#354): the engine's, in the unit chosen; boost labelled with its unit alone
    const only = { rpm: false, boost: false, torque: false, power: false, throttle: false, g: false, oil: false, coolant: false, gearbox: false, outside: false, iat: true };
    const one = (more, xx) => Hud.readoutsFor({ rpm: 3000 }, null, 1, null, Object.assign({}, o, only, more), xx).map((i) => i.label + ' ' + i.value).join();
    ok(one({}, { iat: 34 }) === 'IAT 34°' && one({ fahrenheit: true }, { iat: 34 }) === 'IAT 93°' && one({}, { iat: null }) === '' && one({}, { iat: 34, engineOff: true }) === '', 'IAT readout: ' + one({}, { iat: 34 }));
    ok(one({ iat: false, boost: true, boostUnit: 'psi' }, {}) === 'PSI 15' && one({ iat: false, boost: true, boostUnit: 'bar' }, {}) === 'BOOST 1.0', 'boost: PSI, BOOST in bar');
    ok(optsDefault.iat === false, 'IAT: off by default');
}
const tqOnly = Object.assign({}, o, { rpm: false, boost: false, power: false, throttle: false, g: false, oil: false, coolant: false, gearbox: false, outside: false });
r = Hud.readoutsFor({ rpm: 5500 }, null, null, null, Object.assign({}, tqOnly, { torqueUnit: 'kgm' }), { torque: 420 });
ok(JSON.stringify(r) === JSON.stringify([{ label: 'KGM', value: '43', tone: 'text' }]), 'torque in kgm: ' + JSON.stringify(r));
r = Hud.readoutsFor({ rpm: 5500 }, null, null, null, Object.assign({}, tqOnly, { torqueUnit: 'lbft' }), { torque: 420 });
ok(JSON.stringify(r) === JSON.stringify([{ label: 'LB-FT', value: '310', tone: 'text' }]), 'torque in lb-ft: ' + JSON.stringify(r));
ok(Hud.optsFrom(settingsOf({ hudTorqueUnit: 'kgm' })).torqueUnit === 'kgm' && Hud.optsFrom(settingsOf({ hudTorqueUnit: 'x' })).torqueUnit === 'nm',
    'the Torque unit setting reaches the HUD (kgm kept, an unknown value is Nm)');
r = Hud.readoutsFor({ rpm: 3000 }, null, null, null, Object.assign({}, o, { rpm: false, boost: false, torque: false, power: false, oil: false, coolant: false, gearbox: false, outside: false }), { pedal: 101.7, gLat: 0.31, gLong: 0.4 });
ok(r[0] && r[0].value === '100%' && r[1] && r[1].label === 'G' && r[1].value === '0.50', 'throttle clamps to 100 %, g combined: ' + JSON.stringify(r));
r = Hud.readoutsFor({ rpm: 5500, oil: 100, coolant: 90 }, 80, 1.0, { rpm: 5500, cold: false }, o, null);
ok(r.every((it) => typeof it.value === 'string'), 'no extras (null): no crash, no NaN');
ok(!r.some((it) => /NaN|undefined/.test(it.value)), 'no NaN or undefined in a value');
r = Hud.readoutsFor({ rpm: 5500 }, null, null, null, Object.assign({}, o, { rpm: false, boost: false, torque: false, power: false, throttle: false, g: false, oil: false, coolant: false, gearbox: false, fahrenheit: true }), { outside: -5 });
ok(r[0] && r[0].value === '23°' && r[0].tone === 'cold', 'outside in °F, blue near freezing: ' + JSON.stringify(r));
r = Hud.readoutsFor({ rpm: 5500, oil: 96, coolant: 97 }, null, null, null, Object.assign({}, o, { rpm: false, boost: false, torque: false, power: false, throttle: false, g: false, outside: false, gearbox: false, smartTemps: false, fahrenheit: true }), null);
ok(r.some((it) => it.label === 'OIL' && it.value === '205°') && r.some((it) => it.label === 'WATER' && it.value === '207°'), 'oil and water in °F: ' + JSON.stringify(r));
ok(/o\.fahrenheit \? c \* 9 \/ 5 \+ 32/.test(fs.readFileSync(path.join(APP, 'hud.js'), 'utf8')) && !/value: '96°'/.test(fs.readFileSync(path.join(APP, 'hud.js'), 'utf8')), 'test pattern sample: temps follow hudTempUnit');
r = Hud.readoutsFor({ rpm: 5500 }, null, null, null, Object.assign({}, o, { style: 'vfd', boost: false, torque: false, power: false, throttle: false, g: false, outside: false }), {});
ok(!r.some((it) => it.label === 'RPM'), 'the VFD layout has its own rpm digits, no RPM readout');

/* ---------- shift cue ---------- */
function drive(samples, shift, lead) {
    const st = {}, out = [];
    samples.forEach((s) => out.push(Hud.shiftCue(st, s[1], s[0], shift, 6550, lead, s[2])));
    return out;
}
// a steady 1000 rpm/s climb in 3rd from 3800, 20 samples a second
const climb = [];
for (let t = 0; t <= 2500; t += 50) climb.push([t, 3800 + t, 3]);
let c = drive(climb, 5550, 200);
const first = c.findIndex((q) => q.shift);
ok(first > 0 && climb[first][1] >= 5550 - 260 && climb[first][1] <= 5550, 'flashes before the point by about the lead: at ' + (first >= 0 ? climb[first][1] : 'never'));
ok(c.slice(first).every((q) => q.shift), 'the flash holds while the revs keep climbing');
// the upshift ends it
const up = climb.slice(0, first + 5).concat([[climb[first + 5][0] + 50, 4300, 4], [climb[first + 5][0] + 100, 4350, 4]]);
c = drive(up, 5550, 200);
ok(!c[c.length - 1].shift, 'the gear change ends the flash');
// a lift ends it after 300 ms of falling
const lift = climb.slice(0, first + 3), t0 = lift[lift.length - 1][0], r0 = lift[lift.length - 1][1];
for (let i = 1; i <= 10; i++) lift.push([t0 + i * 50, r0 - i * 40, 3]);
c = drive(lift, 5550, 200);
ok(c[first + 4].shift && !c[c.length - 1].shift, 'a short dip keeps it, a lift ends it');
// an upshift with no gear signal: the drop ends it
const nogear = climb.slice(0, first + 3).map((s) => [s[0], s[1], undefined]);
nogear.push([nogear[nogear.length - 1][0] + 50, 4200, undefined]);
c = drive(nogear, 5550, 200);
ok(!c[c.length - 1].shift, 'a 12 % drop ends it without a gear signal');
// the limiter, and no data
c = drive([[0, 6000, 3], [50, 6200, 3], [100, 6400, 3], [150, 6515, 3]], 5550, 200);
ok(c[c.length - 1].limiter && !c[1].limiter, 'limiter within 40 of the redline only');
// the drawn rpm runs ahead of the samples on a climb: it must not light the limiter on its own
{ const st = {}; let q; [[0, 6000], [50, 6200], [100, 6400], [150, 6400]].forEach((s) => { q = Hud.shiftCue(st, s[1], s[0], 6400, 6550, 0, 3, s[1] + 250); });
    ok(!q.limiter, 'a drawn rpm ahead of the real one does not flash the limiter'); }
c = drive([[0, null, 3], [50, undefined, 3]], 5550, 200);
ok(c.every((q) => !q.shift && !q.limiter), 'no rpm: nothing lit');

/* ---------- shift lights as a plain rev bar (setting lightMode "rev", issue #133) ---------- */
{
    // redline 7000, from 4000: an even count, the same whatever the climb rate, the flash only at the redline
    const st = {}, q = [[0, 4000], [50, 5500], [100, 6900], [150, 7000]].map((s) => Hud.shiftCue(st, s[1], s[0], 6000, 7000, 200, 3, s[1], 4000));
    ok(q.every((x) => x.from === 4000 && x.at === 7000), 'rev bar: counts from the start rpm to the redline');
    ok(!q[1].shift && !q[2].shift && q[3].shift, 'rev bar: the flash only at the redline, not at the shift point or early by the lead');
    ok((5500 - q[1].from) / (q[1].at - q[1].from) === 0.5, 'rev bar: half way at 5500 of 4000-7000');
    const slow = Hud.shiftCue({}, 5500, 0, 6000, 7000, 200, 3, 5500, 4000);
    ok(slow.from === q[1].from && slow.at === q[1].at, 'rev bar: no climb rate or lead in the count');
    ok(Hud.shiftCue({}, 5000, 0, 6000, 6000, 0, 3, 5000, 6000).from === 5500, 'rev bar: a start above the redline is kept 500 under it');
    ok(Hud.shiftCue({}, null, 0, 6000, 7000, 0, 3, null, 4000).shift === false, 'rev bar: no rpm, nothing lit');
    const S = (v) => ({ get: (k) => v[k] });
    ok(Hud.revOf(S({ lightMode: 'rev', lightStart: 4500 })) === 4500 && Hud.revOf(S({ lightMode: 'rev' })) === 4000, 'rev bar: the start from lightStart (4000 by default)');
    ok(Hud.revOf(S({})) === null && Hud.revOf(S({ lightMode: 'shift', lightStart: 4500 })) === null, 'shift mode (the default): the count into the shift point as before');
    const defs = {}; spec.settings.forEach((x) => { defs[x.key] = x.default; });
    ok(Hud.optsFrom(S(Object.assign({}, defs, { lightMode: 'rev', lightStart: 3500 }))).rev === 3500 && Hud.optsFrom(S(defs)).rev === null, 'rev bar: the setting reaches the HUD');
}

/* ---------- driving mode (Comfort / Eco Pro) ---------- */
[[1, 'sport'], [2, 'sport'], [3, 'sport'], [4, 'comfort'], [5, 'comfort'], [6, 'comfort'], [7, 'eco'], [9, 'eco'], [10, 'comfort'], [0, null], [63, null],
    [15, 'sport'], [23, 'sport'], [28, 'sport'], [17, 'hybrid'], [18, 'hybrid'], [20, 'hybrid'], [21, 'hybrid'], [22, 'hybrid'],
    ['SPORT_DYNAMIC', 'sport'], ['SPORT_EXPERT', 'sport'], ['ECO_PRO_EFFICIENT', 'eco'], ['COMFORT', 'comfort'], ['ADAPTIVE', 'comfort'],
    ['PHEV_SPORT_STANDARD', 'sport'], ['BOOST', 'sport'], ['PHEV_HYBRID_STANDARD', 'hybrid'], ['PHEV_HYBRID_ECO', 'hybrid'],
    ['PHEV_ELECTRIC_STANDARD', 'hybrid'], [null, null], [undefined, null], ['', null]]
    .forEach((c) => ok(Hud.driveModeOf(c[0]) === c[1], 'driving mode ' + JSON.stringify(c[0]) + ' -> ' + Hud.driveModeOf(c[0]) + ', not ' + c[1]));
// Legacy M Setup engine mode uses 1 for Comfort and 4 for the dark display.
[[1, 'comfort'], ['KOMFORT', 'comfort'], [{ name: 'SPORT' }, 'sport'], [2, 'sport'],
    [{ value: 3 }, 'sport'], ['SPORT_PLUS', 'sport'], [4, null], [0, null], [undefined, null]]
    .forEach(([raw, expected]) => ok(Hud.mSetupEngineModeOf(raw) === expected,
        'M Setup engine mode ' + JSON.stringify(raw) + ' -> ' + expected));
// M Setup's engine mode and the driving mode: whichever changed last
ok(Hud.latestMode('comfort', 200, 'sport', 100) === 'comfort', 'M Setup changed last: its mode');
ok(Hud.latestMode('comfort', 100, 'sport', 200) === 'sport', 'the driving mode changed last (M1 / M2, the mode button): its mode');
ok(Hud.latestMode(null, 0, 'eco', 100) === 'eco' && Hud.latestMode('sport', 100, null, 0) === 'sport' && Hud.latestMode(null, 0, null, 0) === null, 'either alone');

/* ---------- a plug-in hybrid's Hybrid / Electric modes: their own setup, once the car is known to be a hybrid ---------- */
{
    const mk = (over) => { const v = Object.assign({ hudComfortMode: 'hide', hudHybridMode: 'same', hudStyle: 'arc', hudComfortSetup: {}, hudHybridSetup: {} }, over || {});
        return { v: v, get: (k) => v[k], set: (k, x) => { v[k] = x; } }; };
    const pet = mk(), phev = mk({ hudHybridSeen: true });
    ok(Hud.profileOf('hybrid', pet) === 'comfort' && Hud.profileOf('hybrid', phev) === 'hybrid' && Hud.profileOf('hybrid') === 'comfort',
        'hybrid modes: Comfort\'s setup until the car is known to be a hybrid, then their own');
    ok(Hud.profileOf('comfort', phev) === 'comfort' && Hud.profileOf('sport', phev) === 'sport' && Hud.profileOf('eco', phev) === 'comfort', 'the other modes keep their setups on a hybrid');
    // defaults: Comfort hidden (main), Hybrid follows Sport
    ok(Hud.calmFor('hybrid', Hud.setupMode(phev, Hud.profileOf('hybrid', phev))) === 'all' && Hud.calmFor('hybrid', Hud.setupMode(pet, Hud.profileOf('hybrid', pet))) === 'hide',
        'by default a hybrid shows Redline in its Hybrid mode (Same as Sport); before it is known, hidden as Comfort');
    ok(Hud.optsFrom(phev, 'hybrid').style === 'arc', 'Hybrid, same as Sport: Sport\'s layout');
    // its own setup: starts as Sport's, changed apart from Sport and Comfort
    Hud.profileView(phev, 'hybrid').set('hudStyle', 'ramp');
    ok(phev.v.hudHybridMode === 'own' && phev.v.hudHybridSetup.hudStyle === 'ramp' && phev.v.hudStyle === 'arc' && Object.keys(phev.v.hudComfortSetup).length === 0,
        'a change on the Hybrid tab gives Hybrid its own setup, Sport and Comfort untouched');
    ok(Hud.optsFrom(phev, 'hybrid').style === 'ramp' && Hud.optsFrom(phev, 'sport').style === 'arc' && Hud.optsFrom(phev, 'comfort').style === 'arc', 'each mode draws its own setup');
    Hud.setSetupMode(phev, 'hybrid', 'hide');
    ok(Hud.calmFor('hybrid', Hud.setupMode(phev, 'hybrid')) === 'hide' && Hud.profileView(phev, 'hybrid').get('hudStyle') === 'ramp', "Hybrid on Don't show: hidden, its setup kept");
    const fresh = mk({ hudHybridSeen: true });
    Hud.setSetupMode(fresh, 'hybrid', 'own');
    ok(fresh.v.hudHybridSetup.hudStyle === 'arc', 'Hybrid made its own: starts as a copy of Sport');
}
ok(Hud.calmFor('sport', 'hide') === 'all' && Hud.calmFor(null, 'hide') === 'all', 'Sport and an unknown mode show everything');
ok(Hud.calmFor('comfort', 'hide') === 'hide' && Hud.calmFor('eco', 'hide') === 'hide' && Hud.calmFor('comfort', 'own') === 'all' && Hud.calmFor('comfort', undefined) === 'all', 'Comfort / Eco Pro: hidden only when set so');

/* ---------- the Sport / Comfort profiles ---------- */
{
    // this fork's In Comfort / Eco Pro is Don't show by default (Cluster functions' HUD outside Sport): the profile
    // checks below start from Same as Sport, the OG default
    ok(declared.hudComfortMode.default === 'hide' && declared.hudHandBack.default === true, 'this fork: Redline only in Sport, hand-back on');
    const store = (over) => { const v = Object.assign({}, over); return { values: v, get: (k) => (k in v ? v[k] : k === 'hudComfortMode' ? 'same' : declared[k] ? declared[k].default : undefined), set: (k, x) => { v[k] = x; } }; };
    // Sport is the settings themselves; Comfort follows it until it is changed
    let st = store({ hudStyle: 'arc', hudShowTorque: true });
    let sp = Hud.profileView(st, 'sport'), cf = Hud.profileView(st, 'comfort');
    ok(Hud.optsFrom(cf).style === 'arc' && Hud.optsFrom(st, 'comfort').style === 'arc' && Hud.comfortMode(st) === 'same', 'profiles: Comfort follows Sport by default');
    // a Comfort edit gives it its own copy (Sport's values), and changes only Comfort
    cf.set('hudStyle', 'dial');
    ok(Hud.comfortMode(st) === 'own' && Hud.optsFrom(cf).style === 'dial' && Hud.optsFrom(sp).style === 'arc', 'profiles: a Comfort edit makes it its own; Sport keeps its layout');
    ok(Hud.optsFrom(cf).torque === true, 'profiles: Comfort own starts as a copy of Sport (torque readout kept)');
    sp.set('hudShowTorque', false);
    ok(Hud.optsFrom(cf).torque === true && Hud.optsFrom(sp).torque === false, 'profiles: after that, Sport changes stay in Sport');
    // shared keys (units, light colours) are one for both, whichever profile changes them
    cf.set('hudTempUnit', 'f');
    ok(st.get('hudTempUnit') === 'f' && !('hudTempUnit' in st.get('hudComfortSetup')), 'profiles: units are shared');
    // size and place are each setup's own (2026-11-10: a small HUD in a corner for Comfort)
    cf.set('hudSize', 70); cf.set('hudX', 120); cf.set('hudY', 40);
    const pc = Hud.placeOf(cf), ps = Hud.placeOf(sp);
    ok(st.get('hudComfortSetup').hudSize === 70 && pc.w === 280 && pc.x > ps.x && pc.y > ps.y && ps.w === 400, 'profiles: Comfort\'s own size and place (' + JSON.stringify(pc) + '), Sport\'s kept (' + JSON.stringify(ps) + ')');
    // the driving mode picks the profile; Sport+ and an unknown mode use Sport
    ok(Hud.optsFrom(st, 'comfort').style === 'dial' && Hud.optsFrom(st, 'eco').style === 'dial' && Hud.optsFrom(st, 'sport').style === 'arc' && Hud.profileOf(null) === 'sport', 'profiles: the mode picks one');
    // Same as Sport again: Comfort's setup is kept (back with Its own), Sport shows
    Hud.setComfortMode(st, 'same');
    ok(Hud.optsFrom(st, 'comfort').style === 'arc', 'profiles: Same as Sport');
    Hud.setComfortMode(st, 'own');
    ok(Hud.optsFrom(st, 'comfort').style === 'dial', 'profiles: Its own again: its setup kept');
    // Its own from Settings with no setup yet: a copy of Sport's
    st = store({ hudStyle: 'ramp' }); Hud.setComfortMode(st, 'own');
    ok(Hud.optsFrom(st, 'comfort').style === 'ramp' && st.get('hudComfortSetup').hudStyle === 'ramp', 'profiles: Its own starts as Sport');
    // 1.14 / 1.15's "In Comfort": hide stays hidden; lights + gear becomes its own setup with no readouts; once
    st = store({ hudComfort: 'hide' });
    ok(Hud.migrateProfiles(st) === 'hide' && Hud.comfortMode(st) === 'hide' && Hud.migrateProfiles(st) === null, 'migration: hide, once');
    st = store({ hudComfort: 'lights', hudStyle: 'wings', hudShowOil: true, hudChip: 'burst' });
    const m = Hud.migrateProfiles(st), co = Hud.optsFrom(st, 'comfort');
    ok(m === 'lights' && Hud.comfortMode(st) === 'own' && co.style === 'wings' && !co.oil && !co.rpm && co.chip === 'off' && co.lights && co.gear, 'migration: lights + gear becomes Comfort without readouts');
    ok(Hud.optsFrom(st, 'sport').oil === true, 'migration: Sport untouched');
    st = store({});
    ok(Hud.migrateProfiles(st) === 'none' && Hud.comfortMode(st) === 'same', 'migration: nothing set, nothing changes');
}
{
    const c = Hud.calmOpts(Object.assign({}, optsDefault, { torque: true, g: true }));
    ok(c.lights && c.bar && c.gear && !c.rpm && !c.oil && !c.torque && !c.g && c.chip === 'off' && !c.peak, 'lights + gear only: readouts, grade and peak off');
    ok(Hud.readoutsFor({ rpm: 5000, oil: 30, coolant: 30 }, 30, 1.2, { rpm: 4000, cold: true }, c, { torque: 300 }).length === 0, 'lights + gear only: no readouts, not even cold temps');
}

/* ---------- RPM readout format, refresh, clearer labels ---------- */
ok(Hud.rpmItem(4537, '10').value === '4540' && Hud.rpmItem(4537, '50').value === '4550' && Hud.rpmItem(4537, 'k').value === '4.5', 'rpm to 10, to 50, in thousands');
ok(Hud.rpmItem(-20, 'k').value === '0.0' && Hud.rpmItem(6960, 'k').value === '7.0', 'thousands: clamped, rounded');
ok(optsDefault.rpmFormat === '10' && optsDefault.readoutMs === 250 && !optsDefault.clearLabels, 'defaults: to 10, 4 a second, normal labels');
{ const o = Hud.optsFrom(settingsOf({ hudRpmFormat: 'k', hudReadoutRate: 10, hudLabels: 'clear' }));
    ok(o.rpmFormat === 'k' && o.readoutMs === 100 && o.clearLabels, 'thousands, 10 a second, clearer labels');
    ok(Hud.readoutsFor({ rpm: 3260 }, null, null, null, Object.assign({}, optsDefault, o, { boost: false, oil: false, coolant: false, gearbox: false }), {})[0].value === '3.3', 'readouts row uses the format'); }

/* ---------- shift light colours follow the app's "Shift light style" ---------- */
{
    const P = Draw.PALETTES.colour, at = (st, n) => Array.from({ length: n }, (_, i) => Draw.lightCol(st, P, i / (n - 1)));
    const m = at('m', 12), f1 = at('f1', 12);
    ok(m[0] === P.low && m.indexOf(P.mid) > 0 && m[11] === P.high, 'M: green, yellow, red');
    ok(f1[0] === P.low && f1.indexOf(P.mid) < 0 && f1[6] === P.high && f1[11] !== P.high && f1[11] !== P.low, 'Race: green, red, blue (no yellow)');
    ok(at('f1', 6).slice(0, 5).indexOf(P.high) > 0, 'Race on 6 GT3 steps: red before the flash');
    ok(at('mono', 12).every((c) => c === P.text), 'Theme colour: one colour');
}

/* ---------- the demo drive ---------- */
for (let t = 0; t < Hud.DEMO_MS * 3; t += 37) {
    const d = Hud.demoAt(t);
    if (!(d.rpm >= 0 && d.rpm <= 8000 && d.gear >= 1 && d.gear <= 8 && d.pedal >= 0 && d.pedal <= 100)) { ok(false, 'demo out of range at ' + t + ': ' + JSON.stringify(d)); break; }
}

/* ---------- one helper writes the learned files whole (files.js writeAtomic), no copies of it ---------- */
{
    const { writeAtomic } = require(path.join(APP, 'files'));
    const os = require('os'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-files-')), f = path.join(dir, 'x.json');
    writeAtomic(f, '{"a":1}');
    ok(fs.readFileSync(f, 'utf8') === '{"a":1}' && !fs.existsSync(f + '.tmp'), 'writeAtomic: the file written, no temp file left');
    const said = [];
    writeAtomic(path.join(dir, 'no', 'y.json'), 'x', { warn: (m) => said.push(m) }, 'limiter save');
    ok(said.length === 1 && /^limiter save: /.test(said[0]), 'writeAtomic: a failure logged, not thrown (' + said[0] + ')');
    fs.unlinkSync(f); fs.rmdirSync(dir);
    fs.readdirSync(APP).filter((n) => /\.js$/.test(n) && n !== 'files.js').forEach((n) => {
        const s = fs.readFileSync(path.join(APP, n), 'utf8');
        ok(!/writeFileSync\([^;]*\.tmp/.test(s) && !/function writeAtomic/.test(s), n + ': its own temp-file write (use files.js writeAtomic)');
    });
}

/* ---------- a plug-in hybrid with the engine off (issue #321) and the map on the HUD (issue #322) ---------- */
{
    // the reporter's Hybrid / Electric setup: Sport's engine readouts still on (oil and water cold, the cold limit,
    // gearbox) and the electrical ones added; four fit, and the engine's used to take them all
    const hy = Object.assign({}, optsDefault, { profile: 'hybrid', smartTemps: true, limit: true, oil: true, coolant: true, gearbox: true, hvSoc: true, hvPower: true, hvBar: false, hvTemp: true, hvVolt: true });
    const xs = { hvSoc: 64, hvKw: -12.4, hvTemp: 21, hvVolt: 352 };
    const cold = { rpm: 1200, oil: 18, coolant: 20 }, sp = { rpm: 4500, cold: true };
    let rr = Hud.readoutsFor({ rpm: 1800, oil: 100, coolant: 90 }, 80, null, { rpm: 6500, cold: false }, hy, xs);
    ok(rr.map((i) => i.label).join() === 'HV CHARGE,HV KW,HV TEMP,HV VOLTS', 'Hybrid / Electric, the engine warm and running: its electrical readouts first (' + rr.map((i) => i.label).join() + ')');
    rr = Hud.readoutsFor(cold, 41, null, sp, hy, xs);
    ok(rr.some((i) => i.label === 'LIMIT'), 'the engine running cold: its warnings keep their place (' + rr.map((i) => i.label).join() + ')');
    rr = Hud.readoutsFor(cold, 41, 0, sp, Object.assign({}, hy, { profile: 'sport', boost: true }), Object.assign({ engineOff: true }, xs));
    ok(!rr.some((i) => /BOOST|OIL|WATER|LIMIT|RPM/.test(i.label)) && rr[0].label === 'HV CHARGE', 'engine off: nothing of the engine\'s, the electrical first (' + rr.map((i) => i.label).join() + ')');
    rr = Hud.readoutsFor(cold, 41, null, sp, Object.assign({}, hy, { profile: 'sport' }), xs);
    ok(rr.some((i) => i.label === 'LIMIT') && rr[0].label !== 'HV CHARGE', 'engine running in Sport: as before');
    // the setup followed
    const st = (o2) => settingsOf(Object.assign({ hudHybridSeen: true }, o2));
    ok(Hud.layoutDrive('sport', st(), true) === 'hybrid' && Hud.layoutDrive('sport', st(), false) === 'sport' && Hud.layoutDrive('comfort', st(), false) === 'comfort', 'Auto: Hybrid / Electric\'s while the engine is off, else the mode\'s');
    ok(Hud.layoutDrive('hybrid', st({ hudLayoutPick: 'engine' }), true) === 'sport' && Hud.layoutDrive('comfort', st({ hudLayoutPick: 'engine' }), true) === 'comfort', 'Engine: never Hybrid / Electric\'s');
    ok(Hud.layoutDrive('sport', st({ hudLayoutPick: 'electric' }), false) === 'hybrid', 'Electric: always Hybrid / Electric\'s');
    ok(Hud.layoutDrive('sport', settingsOf(), true) === 'sport', 'a car not known to be a hybrid: its mode');
    ok(Hud.profileOf(Hud.layoutDrive('sport', st(), true), st()) === 'hybrid', 'and that is the Hybrid / Electric profile');
    // held: a stop at the lights doesn't swap it
    const eo = Hud.engineOffTracker(null);
    ok(eo(true, 1500, 0) === false && eo(true, 0, 100) === false && eo(true, 0, 100 + Hud.ELEC_ON_MS - 1) === false && eo(true, 0, 100 + Hud.ELEC_ON_MS) === true, 'engine off: the electric setup after ' + Hud.ELEC_ON_MS / 1000 + ' s');
    ok(eo(true, 900, 10000) === true && eo(true, 900, 10000 + Hud.ELEC_OFF_MS) === false, 'running again: the engine setup after ' + Hud.ELEC_OFF_MS / 1000 + ' s');
    ok(eo(true, 0, 20000) === false && eo(true, 1000, 21000) === false && eo(true, 0, 22000) === false, 'off for less than that: no swap');
    ok(eo(false, 0, 99999) === false, 'not a hybrid (or the demo): never');
    // the map on the HUD (Cluster functions): Redline's HUD shows (default), the map on a route, or the map
    const wm = (v) => settingsOf({ hudWithMap: v });
    ok(!Hud.yieldsToMap(settingsOf(), true, true), 'default: Redline\'s HUD shows');
    ok(Hud.yieldsToMap(wm('route'), true, true) && !Hud.yieldsToMap(wm('route'), true, false), 'map on a route: only while one runs');
    ok(Hud.yieldsToMap(wm('map'), true, false) && !Hud.yieldsToMap(wm('map'), false, true), 'map: whenever the map app is on the HUD, never without it');
}

/* ---------- the indicators strip under the tach (issue #323) ---------- */
{
    const HS = require(path.join(APP, 'hud-signals'));
    ok(HS.turnOf({ activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' }) === 'left' && HS.turnOf({ activeFunctionIndicateDirection: 8 }) === 'right'
        && HS.turnOf({ activeFunctionIndicateDirection: 'WARNBLINKEN_MANUELL' }) === 'both' && HS.turnOf({ activeFunctionIndicateDirection: 'KEINE_FUNKTION' }) === null, 'turn signals by name and number');
    ok(HS.autoHoldOf({ statusAutoH: 'AUTOH_AKTIVIERT_UND_HAELT_FAHRZEUG' }) === 'holding' && HS.autoHoldOf({ statusAutoH: 1 }) === 'on'
        && HS.autoHoldOf({ statusAutoH: 'AUTOH_NICHT_AKTIVIERT' }) === null && HS.autoHoldOf({ statusAutoH: 3 }) === null, 'Auto Hold: holding, on, off, no value');
    ok(HS.turnOf({ activeFunctionIndicateDirection: 'RECHTS' }) === 'right' && HS.turnOf({ activeFunctionIndicateDirection: 'DAUERBLINKEN', controlIndicateDirection: 'DAUER_BLINKEN_LINKS_EIN' }) === 'left'
        && HS.turnOf({ activeFunctionIndicateDirection: 'WARNBLINKEN' }) === 'both' && HS.turnOf({ activeFunctionIndicateDirection: 'BLINKEN', controlIndicateDirection: 4 }) === null
        && HS.turnOf({ activeFunctionIndicateDirection: 'ANKUENDIGUNGSBLINKEN' }) === null, 'turn signals by shortened names (#330, #331: iDrive 8): the side from the name or the stalk');
    let t = 1000;
    const lines = [], ind = HS.start({ log: { info: (l) => lines.push(l) }, now: () => t }), h = ind.handlers();
    ok(Object.keys(h).sort().join() === 'de.bmw.body.Light,de.bmw.chassis.VehicleStabilizationManagement,de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance,de.bmw.infotainment.KombiIF,de.bmw.infotainment.vehicle.CDS2', 'its five interfaces, merged into the app\'s one watch each (main.js)');
    Object.keys(h).forEach((i) => ok(spec.signals[i] && Object.keys(h[i]).every((f) => spec.signals[i][f] || (spec.signals[i]._broadcasts || []).indexOf(f) >= 0), i + ': in app.json'));
    ok(HS.viewOf(ind.value(), t) === null, 'nothing on: nothing drawn');
    h['de.bmw.body.Light'].StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' });
    let w = HS.viewOf(ind.value(), t);
    ok(w.left && !w.right, 'left: its arrow lit at once');
    w = HS.viewOf(ind.value(), t + HS.BLINK_MS / 2);
    ok(w && !w.left && !w.right, 'and dark for the blink\'s other half, the strip still there');
    ok(HS.viewOf(ind.value(), t + HS.BLINK_MS).left, 'and lit again');
    // the car's lamp beat (Light.Indicators, the fifth comment on #323): the lit half restarts when the lamp comes on
    // or on the car's sync, so the arrows keep in step with the cluster; the failed-bulb beat blinks twice as fast
    const L = h['de.bmw.body.Light'];
    t += 200; L.Indicators({ statusIndicateDirection: 'BLINKER_LINKS_EIN', statusIndicateDirectionStop: 'BLINKTAKT_LAEUFT_WEITER', frequencyIndicateDirection: 'NORMAL_MINUS_BLINKTAKT' });
    ok(ind.value().turnAt === t && HS.viewOf(ind.value(), t + HS.BLINK_MS / 2 - 10).left, 'the lamp lit: the blink starts again from it');
    t += 300; L.Indicators({ statusIndicateDirection: 'BLINKER_LINKS_EIN', statusIndicateDirectionStop: 'BLINKTAKT_LAEUFT_WEITER', frequencyIndicateDirection: 'NORMAL_MINUS_BLINKTAKT' });
    ok(ind.value().turnAt === t - 300, 'the lamp still lit, no sync: the beat kept');
    t += 100; L.Indicators({ statusIndicateDirection: 1, statusIndicateDirectionStop: 1, frequencyIndicateDirection: 1 });
    ok(ind.value().turnAt === t, 'the car\'s sync (by number): restarted');
    t += 330; L.Indicators({ statusIndicateDirection: 'BEIDE_BLINKER_AUS', statusIndicateDirectionStop: 'BLINKTAKT_LAEUFT_WEITER' });
    ok(ind.value().turnAt === t - 330, 'the lamp off: nothing restarted');
    t += 330; L.Indicators({ statusIndicateDirection: 'BLINKER_LINKS_EIN', statusIndicateDirectionStop: 'BLINKTAKT_LAEUFT_WEITER', frequencyIndicateDirection: 'DEFEKT_MINUS_BLINKTAKT' });
    ok(ind.value().turnAt === t && ind.value().fast && HS.viewOf(ind.value(), t + HS.BLINK_MS / 4 + 10).left === false
        && HS.viewOf(ind.value(), t + HS.BLINK_MS / 2 + 10).left === false, 'lit again: restarted; no period measured yet: the next flash waits for its edge');
    ind.value().known = true;
    ok(HS.viewOf(ind.value(), t + HS.BLINK_MS / 2 + 10).left, 'a period known: the failed-bulb beat played twice as fast');
    ind.value().known = false;
    L.Indicators({ statusIndicateDirection: 'BLINKER_LINKS_EIN', statusIndicateDirectionStop: 'BLINKTAKT_LAEUFT_WEITER', frequencyIndicateDirection: 'NORMAL_MINUS_BLINKTAKT' });
    L.Indicators(null); L.Indicators('x'); L.Indicators({});
    ok(!ind.value().fast && lines.filter((l) => /indicators: lamp/.test(l)).length >= 4, 'odd values: no harm; each raw value logged once');
    t = 1000; ind.value().turnAt = t;
    h['de.bmw.chassis.VehicleStabilizationManagement'].StandStillFunction({ statusAutoH: 'AUTOH_AKTIVIERT_UND_HAELT_FAHRZEUG' });
    h['de.bmw.chassis.VehicleStabilizationManagement'].StandStillFunction({ statusAutoH: 'AUTOH_AKTIVIERT_UND_HAELT_FAHRZEUG' });
    ok(lines.filter((l) => /auto hold/.test(l)).length === 1, 'each Auto Hold value logged once');
    h['de.bmw.body.Light'].StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'KEINE_FUNKTION' });
    w = HS.viewOf(ind.value(), t);
    ok(w && !w.left && !w.right && w.hold === 'holding', 'Auto Hold alone');
    const cv = new Canvas(HS.SW, HS.SH);
    const litIn = (x0, x1) => { let n = 0; for (let y = 0; y < HS.SH; y++) for (let x = x0; x < x1; x++) if (cv.d[(y * HS.SW + x) * 4 + 3]) n++; return n; };
    HS.draw(cv, { left: true, right: false, hold: 'holding' });
    ok(litIn(0, 40) > 80 && litIn(HS.SW - 40, HS.SW) === 0 && litIn(45, 75) > 80, 'drawn: the left arrow and the A, not the right arrow');
    ok(HS.viewKey({ left: true, right: false, hold: null }) !== HS.viewKey({ left: false, right: false, hold: null }), 'the blink changes the key (sent), the same frame doesn\'t');
    // the blind spot (#331, LDpedro13): the lane change warning's bars outside the arrows, on a car that has it
    {
        ok(HS.blindOf({ qualifierLaneChangeWarning: 'FUNCTION_ACTIVE', statusLaneChangeWarning: { statusLaneChangeWarningLeft: 'WARNING_LEFT', statusLaneChangeWarningRight: 'NO_WARNING_RIGHT' } }).left === 'warn'
            && HS.blindOf({ statusLaneChangeWarning: { statusLaneChangeWarningLeft: 0, statusLaneChangeWarningRight: 3 } }).right === 'acute'
            && HS.blindOf({ statusLaneChangeWarning: { statusLaneChangeWarningRight: 'FUNCTION_ACTIVE_ACUTE_WARNING_RIGHT_AND_STEERING' } }).right === 'acute', 'blind spot: warning and urgent warning, by name and number');
        ok(HS.blindOf({ qualifierLaneChangeWarning: 'FUNCTION_NOT_AVAILABLE', statusLaneChangeWarning: { statusLaneChangeWarningLeft: 0, statusLaneChangeWarningRight: 0 } }).seen === false
            && HS.blindOf({ qualifierLaneChangeWarning: 9 }).seen === true && HS.blindOf(null).seen === false && HS.blindOf('x').left === null, 'blind spot: the function seen only when the car has it');
        const bv = {}, bs = { get: (k) => bv[k], set: (k, x) => { bv[k] = x; } }, bl = [];
        const bi = HS.start({ log: { info: (l) => bl.push(l) }, now: () => 1000, settings: bs }), B = bi.handlers()['de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance'];
        ok(HS.styleOf(bs).blind === false && HS.styleOf(bs).w === HS.SW, 'a car that has not sent it: the strip as before');
        B.lateralCollisionAvoidanceQualifiers({ qualifierLaneChangeWarning: 'FUNCTION_NOT_AVAILABLE', statusLaneChangeWarning: { statusLaneChangeWarningLeft: 0, statusLaneChangeWarningRight: 0 } });
        ok(bv.hudBlindSeen === undefined, 'not available: no room made');
        B.lateralCollisionAvoidanceQualifiers({ qualifierLaneChangeWarning: 'FUNCTION_ACTIVE', statusLaneChangeWarning: { statusLaneChangeWarningLeft: 'NO_WARNING_LEFT', statusLaneChangeWarningRight: 'WARNING_RIGHT' } });
        const st = HS.styleOf(bs);
        ok(bv.hudBlindSeen === true && st.blind && st.w === HS.SW + 2 * HS.BLIND_PAD && bl.some((l) => /blind spot warning: its bars/.test(l)), 'seen: remembered, the strip wider by the bars (' + st.w + ')');
        const bw = HS.viewOf(bi.value(), 1000, st);
        ok(bw && bw.blindR === 'warn' && !bw.blindL && !bw.left && !bw.right, 'a car in the right blind spot: the strip shows with no turn signal');
        ok(HS.viewOf(bi.value(), 1000, HS.styleOf({ get: (k) => (k === 'hudIndBlind' ? false : bv[k]) })) === null, 'switched off: nothing');
        const bc = new Canvas(st.w, HS.SH), lit2 = (x0, x1, hex) => { let n = 0; const r = parseInt(hex.slice(1, 3), 16); for (let y = 0; y < HS.SH; y++) for (let x = x0; x < x1; x++) { const i = (y * st.w + x) * 4; if (bc.d[i + 3] > 200 && Math.abs(bc.d[i] - r) < 8) n++; } return n; };
        HS.draw(bc, bw, st);
        ok(lit2(st.w - 10, st.w, HS.BLIND.warn) > 60 && lit2(0, 10, HS.BLIND.warn) === 0, 'drawn: an amber bar at the right edge only');
        HS.draw(bc, Object.assign({}, bw, { left: true, right: true, blindR: 'acute' }), st);
        let red = 0; for (let y = 0; y < HS.SH; y++) for (let x = st.w - 10; x < st.w; x++) { const i = (y * st.w + x) * 4; if (bc.d[i + 3] > 200 && bc.d[i] > 240 && bc.d[i + 1] < 80) red++; }
        let gap = 0; for (let y = 0; y < HS.SH; y++) { const i = (y * st.w + st.w - 9) * 4; if (bc.d[i + 3]) gap++; }
        ok(red > 60 && gap === 0, 'the urgent warning red, clear of the arrow (' + red + ' px)');
        ok(HS.viewKey(bw) !== HS.viewKey(Object.assign({}, bw, { blindR: 'acute' })), 'a change of warning is sent');
        // the mirror lamps' own request: a car that sends no status (#331, a G20 LCI)
        const mv = {}, mi = HS.start({ log: { info: () => {} }, now: () => 1000, settings: { get: (k) => mv[k], set: (k, x) => { mv[k] = x; } } }), MB = mi.handlers()['de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance'];
        const lamps = (l, r) => { MB.requestWarningSteeringWheelExteriorMirror({ requestExteriorMirrorDisplayWarningLeftHand: l, requestExteriorMirrorDisplayWarningRightHand: r }); const x = mi.value(); return [x.blindL, x.blindR].join(); };
        ok(lamps(15, 15) === ',' && lamps(1, 1) === ',' && mv.hudBlindSeen === undefined, 'mirror lamps: no value, or never seen off: no bars');
        ok(lamps(0, 0) === ',' && mv.hudBlindSeen === undefined && lamps(1, 0) === 'warn,' && mv.hudBlindSeen === true && lamps(0, 2) === ',acute' && lamps(0, 9) === ',' && lamps(15, 15) === ',', 'mirror lamps: each side by its number, an unknown one nothing');
        lamps(1, 0); MB.lateralCollisionAvoidanceQualifiers({ qualifierLaneChangeWarning: 9, statusLaneChangeWarning: { statusLaneChangeWarningLeft: 2, statusLaneChangeWarningRight: 0 } });
        ok(mi.value().blindL === 'acute' && lamps(0, 0) === 'acute,', 'both messages: the more urgent one, neither clears the other');
        ok(mi.blindSent() === true, 'a car that sends it: not read from the body controller');
        MB.requestWarningSteeringWheelExteriorMirror(null);
        ok((() => { const e = spec.signals['de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance']; return e.lateralCollisionAvoidanceQualifiers === 's' && e._broadcasts.indexOf('requestWarningSteeringWheelExteriorMirror') >= 0; })(), 'the app asks for both: a field and an event');
        ok(spec.settings.some((x) => x.key === 'hudIndBlind' && x.default === true && x.when.hudBlindSeen) && spec.settings.some((x) => x.key === 'hudBlindSeen' && x.hidden), 'Settings: on by default, only on a car that has it');
    }
    // where: under the tach, clear of BMW's speed and the directions' corner, at the default place and moved
    const over = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
    [{}, { hudY: -40 }, { hudY: 60 }, { hudX: 280 }, { hudX: -120 }, { hudSize: 70 }].forEach((pl) => {
        const st = settingsOf(pl), r = Hud.signalsPlaceOf(st), tach = Hud.placeOf(st);
        const win = Hud.scene().window, seen = r.x >= win.x && r.y >= win.y && r.x + r.w <= win.x + win.w && r.y + r.h <= win.y + win.h;
        ok(seen && !over(r, Hud.BMW_SPEED) && !over(r, tach) && !over(r, Hud.navPlaceOf(st)), 'indicators at ' + JSON.stringify(pl) + ': seen, clear of the tach, BMW\'s speed and the directions (' + JSON.stringify(r) + ')');
    });
    const r0 = Hud.signalsPlaceOf(settingsOf()), t0 = Hud.placeOf(settingsOf());
    ok(r0.y === t0.y + t0.h + 2 && Math.abs(r0.x + r0.w / 2 - (t0.x + t0.w / 2)) <= 1, 'default: just under the tach, centred on it');
    ok(declared.hudIndicators && declared.hudIndicators.default === false, 'off unless switched on');
    // its look (the second comment on #323): colour, the other arrow, the gap, size and a move
    const sd = HS.styleOf(settingsOf());
    ok(sd.colour === 'green' && sd.idle === 'off' && sd.gap === 'normal' && sd.w === HS.SW && sd.size === 100 && sd.x === 0 && sd.y === 0, 'the default look: as 2.1.21 had it');
    const pxAt = (c, x, y) => { const i = (y * c.w + x) * 4; return [c.d[i], c.d[i + 1], c.d[i + 2], c.d[i + 3]]; };
    const amber = HS.styleOf(settingsOf({ hudIndColour: 'amber', hudIndIdle: 'grey' }));
    let c2 = new Canvas(amber.w, HS.SH);
    HS.draw(c2, { left: true, right: false, turn: 'left', hold: 'holding' }, amber);
    const lp = pxAt(c2, 14, HS.SH / 2), rp = pxAt(c2, amber.w - 14, HS.SH / 2);
    ok(lp[3] === 255 && lp[0] > 200 && lp[1] > 140 && lp[2] < 80, 'amber: the blinking arrow amber (' + lp + ')');
    ok(rp[3] === 255 && rp[0] > 40 && rp[0] < 90 && Math.abs(rp[0] - rp[2]) < 30, 'the other arrow: dim grey (' + rp + ')');
    HS.draw(c2, { left: false, right: false, turn: 'left', hold: null }, amber);
    ok(pxAt(c2, 14, HS.SH / 2)[0] > 40, 'the blink\'s dark half: the blinking arrow dim under it, not gone');
    HS.draw(c2, { left: false, right: false, turn: null, hold: 'on' }, amber);
    ok(pxAt(c2, 14, HS.SH / 2)[3] === 0, 'no turn signal: no arrows, even with the other arrow on');
    [['grey', 1], ['off', 0]].forEach(([idle, seen]) => {
        const bs = HS.styleOf(settingsOf({ hudIndIdle: idle, hudBlindSeen: true })), cb = new Canvas(bs.w, bs.h), y = bs.mark.top + bs.coreH / 2;
        HS.draw(cb, { left: false, right: false, turn: null, hold: null, blindL: 'warn', blindR: null }, bs);
        const a = [14 + bs.mark.pad, bs.w - 14 - bs.mark.pad].map((x) => pxAt(cb, Math.round(x), Math.round(y))[3]);
        ok(a.every((v) => v === 255 * seen), 'a blind spot mark alone, other arrow ' + idle + ': both arrows ' + (seen ? 'shown dim' : 'not shown') + ' (' + a + ')');
    });
    ok(HS.viewKey({ left: false, right: false, hold: null, turn: 'left' }) !== HS.viewKey(null), 'a dark half with the other arrows shown is still sent');
    const wide = HS.styleOf(settingsOf({ hudIndGap: 'wide', hudIndSize: 150 })), rw = Hud.signalsPlaceOf(settingsOf({ hudIndGap: 'wide', hudIndSize: 150 }));
    ok(wide.w === 180 && rw.w === 270 && rw.h === 48, 'wide and 150 %: a wider picture, shown bigger (' + JSON.stringify(rw) + ')');
    ok(HS.styleOf(settingsOf({ hudIndColour: 'pink', hudIndGap: 'x', hudIndSize: 9999 })).colour === 'green' && HS.styleOf(settingsOf({ hudIndSize: 9999 })).size === 200, 'unknown values: the defaults, the size kept in range');
    // moved by hand: from under the tach, to the glass's top right corner
    const mv = settingsOf({ hudIndX: 200, hudIndY: -160 }), r1 = Hud.signalsPlaceOf(mv), base = Hud.signalsPlaceOf(settingsOf());
    ok(r1.x === base.x + 200 && r1.y === base.y - 160, 'moved: from where it goes by itself (' + JSON.stringify(r1) + ')');
    ok(Hud.signalsPlaceOf(settingsOf({ hudIndX: 400, hudIndY: 300, hudIndSize: 200 })).x + 240 <= 800, 'moved far: kept on the scene');
    // the middle (the third comment on #323): Auto Hold, the time, a snowflake when cold, or nothing
    const mid = (m, o) => HS.styleOf(settingsOf(Object.assign({ hudIndMiddle: m }, o)));
    const holding = { turn: null, hold: 'holding', turnAt: 0 };
    ok(HS.viewOf(holding, 0, mid('hold')).hold === 'holding' && HS.viewOf(holding, 0, HS.styleOf(settingsOf())).hold === 'holding', 'Auto Hold in the middle: as before, and by default');
    ok(HS.viewOf(holding, 0, mid('off')) === null && HS.viewOf({ turn: 'left', hold: 'holding', turnAt: 0 }, 0, mid('off')).hold === null, 'Nothing: only the arrows, Auto Hold never');
    const t1405 = new Date(2026, 11, 15, 14, 5).getTime();
    const ck = HS.viewOf(null, t1405, mid('clock'));
    ok(ck && ck.clock === '14:05' && !ck.left && !ck.hold, 'Time: shown with nothing else on (' + (ck && ck.clock) + ')');
    ok(HS.viewOf(null, t1405, mid('clock', { hudClockUnit: '12' })).clock === '2:05' && HS.clockOf(new Date(2026, 0, 1, 0, 7).getTime(), true) === '12:07' && HS.clockOf(new Date(2026, 0, 1, 9, 30).getTime(), false) === '09:30', '12 h and 24 h');
    ok(HS.viewKey(HS.viewOf(null, t1405, mid('clock'))) !== HS.viewKey(HS.viewOf(null, t1405 + 60000, mid('clock'))), 'the next minute: drawn again');
    ok(mid('clock').w === HS.SW + HS.CLOCK_W && mid('clock', { hudIndGap: 'close' }).w === 100 + HS.CLOCK_W, 'Time: the strip wider by its room');
    // the time and the outside temperature (#323, shakhid)
    {
        const ct = (o, out) => HS.viewOf(null, t1405, mid('clocktemp', o), { outside: out });
        ok(ct({}, 7.5).clock === '14:05' && ct({}, 8.5).temp === '+8.5\u00b0' && !ct({}, 7.5).cold && ct({}, -12).temp === '-12.0\u00b0' && ct({}, -12).cold && ct({ hudTempUnit: 'f' }, 10).temp === '50\u00b0' && ct({}, 0).temp === '0.0\u00b0', 'Time and temperature: as the cluster writes it, in the unit set, cold marked');
        ok(ct({}, null).temp === null && ct({}, null).clock === '14:05' && HS.viewKey(ct({}, 7)) !== HS.viewKey(ct({}, 8)), 'Time and temperature: not known, the time alone; a new one is drawn');
        ['close', 'normal', 'wide'].forEach((gp) => {
            const sx = mid('clocktemp', { hudIndGap: gp }), c = new Canvas(sx.w, sx.h); HS.draw(c, HS.viewOf(null, t1405, sx, { outside: -12.5 }), sx);
            let lo = sx.w, hi = 0; for (let y = 0; y < sx.h; y++) for (let x = 0; x < sx.w; x++) if (c.d[(y * sx.w + x) * 4 + 3]) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
            ok(lo > 32 && hi < sx.w - 33 && Math.abs(lo + hi - sx.w) <= 4, 'Time and temperature, gap ' + gp + ': centred, clear of the arrows (' + lo + '..' + hi + ' of ' + sx.w + ')');
        });
    }
    // the temperature below the time, and their size (#323, shakhid)
    {
        const box = (o, out) => {
            const m = o.m || 'clockunder', sx = mid(m, o), c = new Canvas(sx.w, sx.h); HS.draw(c, HS.viewOf(null, t1405, sx, { outside: out }), sx);
            const rows = []; let lo = sx.w, hi = 0;
            for (let y = 0; y < sx.h; y++) { let n = 0; for (let x = 0; x < sx.w; x++) if (c.d[(y * sx.w + x) * 4 + 3]) { n++; lo = Math.min(lo, x); hi = Math.max(hi, x); } rows.push(n); }
            const first = rows.findIndex((n) => n), last = sx.h - 1 - rows.slice().reverse().findIndex((n) => n);
            return { lo, hi, w: sx.w, h: sx.h, first, last, gaps: rows.slice(first, last).filter((n) => !n).length };
        };
        ['small', 'normal', 'large'].forEach((z) => ['close', 'wide'].forEach((gp) => {
            const b = box({ hudIndClockSize: z, hudIndGap: gp }, -12.5);
            ok(b.lo > 32 && b.hi < b.w - 33 && Math.abs(b.lo + b.hi - b.w) <= 4 && b.first >= 1 && b.last <= b.h - 1 && b.gaps >= 1, 'temperature below the time, ' + z + ', gap ' + gp + ': two lines, clear of the arrows (' + JSON.stringify(b) + ')');
            const one = box({ m: 'clocktemp', hudIndClockSize: z, hudIndGap: gp }, -12.5);
            ok(one.lo > 32 && one.hi < one.w - 33 && one.first >= 1 && one.last <= one.h - 2, 'beside it, ' + z + ', gap ' + gp + ': clear of the arrows (' + JSON.stringify(one) + ')');
        }));
        // each size plainly bigger than the one before, on both lines (2-3 px more wasn't seen on the glass)
        ['clockunder', 'clocktemp', 'clock'].forEach((m) => {
            const hs = ['small', 'normal', 'large'].map((z) => { const q = box({ m: m, hudIndClockSize: z }, 8.5); return q.last - q.first; });
            ok(hs[1] >= hs[0] * 1.2 && hs[2] >= hs[1] * 1.2, m + ': the sizes far enough apart (' + hs.join(', ') + ' px high)');
        });
        const tall = settingsOf({ hudIndMiddle: 'clockunder', hudIndClockSize: 'large' });
        ok(Hud.signalsPlaceOf(tall).h === HS.styleOf(tall).h && HS.styleOf(tall).h > HS.SH, 'large, two lines: the strip on the HUD as tall as its picture');
        ok(mid('clockunder').w === mid('clock').w && box({}, null).gaps === 0 && HS.needsOutside('clockunder'), 'no wider than the time alone; not known, the time alone');
        ok(box({ m: 'clock', hudIndClockSize: 'large' }, null).last - box({ m: 'clock', hudIndClockSize: 'large' }, null).first > box({ m: 'clock' }, null).last - box({ m: 'clock' }, null).first && declared.hudIndClockSize.default === 'normal', 'larger: taller; a setting, normal by default');
    }
    // the range (#323, shakhid): alone or below the time, km or miles, nothing without a value
    {
        const ri = HS.start({ log: { info: () => {} }, now: () => 1000 }), K = ri.handlers()['de.bmw.infotainment.KombiIF'];
        const at = (m, o) => HS.viewOf(ri.value(), t1405, mid(m, o));
        ok(at('range') === null && at('clockrange').range === null, 'range not known: nothing, or the time alone');
        [4095, 65535, -1, undefined, 'x'].forEach((r) => { K.statusRangeTankStatus({ range: 300 }); K.statusRangeTankStatus({ range: r }); ok(ri.value().range === null, 'range ' + r + ': no value'); });
        K.statusRangeTankStatus(null);
        K.statusRangeTankStatus({ range: 452 });
        ok(at('range').range === '452 km' && at('range', { speedUnit: 'mph' }).range === '281 mi' && at('clockrange').clock === '14:05' && at('clock').range === null, 'range: km, or miles as the speed');
        K.statusRangeTankStatus({ range: 0 }); ok(at('range').range === '0 km', 'an empty tank: 0, not nothing');
        K.statusRangeTankStatus({ range: 1250 });
        ok(HS.viewKey(at('range')) !== HS.viewKey(at('range', { speedUnit: 'mph' })), 'a new range is drawn');
        ['small', 'normal', 'large'].forEach((z) => ['close', 'normal', 'wide'].forEach((gp) => ['range', 'clockrange'].forEach((m) => {
            const o = { hudIndClockSize: z, hudIndGap: gp }, sx = mid(m, o), c = new Canvas(sx.w, sx.h); HS.draw(c, at(m, o), sx);
            let lo = sx.w, hi = 0, top = sx.h, bot = 0; for (let y = 0; y < sx.h; y++) for (let x = 0; x < sx.w; x++) if (c.d[(y * sx.w + x) * 4 + 3]) { lo = Math.min(lo, x); hi = Math.max(hi, x); top = Math.min(top, y); bot = Math.max(bot, y); }
            ok(lo > 32 && hi < sx.w - 33 && Math.abs(lo + hi - sx.w) <= 4 && top >= 1 && bot <= sx.h - 2, m + ', ' + z + ', gap ' + gp + ': clear of the arrows (' + [lo, hi, sx.w, top, bot, sx.h].join() + ')');
        })));
    }
    // the blind spot marks' own look, size and place (#323): the arrows stay where they were, everything on the scene
    {
        const seen = (o) => settingsOf(Object.assign({ hudBlindSeen: true }, o));
        // the lit left arrow's box on the scene, and the marks'
        const look = (o) => {
            const s = seen(o), st = HS.styleOf(s), r = Hud.signalsPlaceOf(s, st), c = new Canvas(st.w, st.h), k = r.w / st.w;
            HS.draw(c, { left: true, right: false, turn: 'left', blindL: 'warn', blindR: 'acute' }, st);
            const box = (test) => { let a = [1e9, 1e9, -1, -1]; for (let y = 0; y < st.h; y++) for (let x = 0; x < st.w; x++) { const i = (y * st.w + x) * 4; if (c.d[i + 3] > 200 && test(c.d[i], c.d[i + 1], c.d[i + 2])) a = [Math.min(a[0], x), Math.min(a[1], y), Math.max(a[2], x), Math.max(a[3], y)]; } return a.map((v, i) => (i % 2 ? r.y : r.x) + v * k); };
            return { st, r, arrow: box((R, G, B) => G > 200 && R < 100), left: box((R, G) => R > 240 && G > 150), right: box((R, G) => R > 240 && G < 80) };
        };
        const d = look({});
        ok(d.st.w === HS.SW + 24 && d.st.h === HS.SH, 'the marks by default: the strip as before');
        [{ hudIndBlindGap: 60 }, { hudIndBlindY: -60 }, { hudIndBlindY: 60 }, { hudIndBlindSize: 200 }, { hudIndBlindLook: 'triangle' }, { hudIndBlindLook: 'triangle', hudIndBlindSize: 150, hudIndBlindGap: 40, hudIndBlindY: -40 },
            { hudIndBlindGap: 50, hudIndSize: 150, ref: { hudIndSize: 150 } }].forEach((o) => {
            const ref = look(o.ref || {}), q = look(o), n = JSON.stringify(o);
            ok(q.arrow.every((v, i) => Math.abs(v - ref.arrow[i]) <= 2), n + ': the arrow stays (' + q.arrow.map(Math.round) + ' / ' + ref.arrow.map(Math.round) + ')');
            ok(q.left[2] > 0 && q.right[2] > 0 && q.left[2] < q.arrow[0], n + ': both marks drawn, clear of the arrow');
        });
        ok(look({ hudIndBlindGap: 60 }).left[0] < d.left[0] - 50 && look({ hudIndBlindGap: 60 }).right[2] > d.right[2] + 50, 'apart: both sides move out');
        ok(look({ hudIndBlindY: -40 }).left[1] < d.left[1] - 35 && look({ hudIndBlindY: 40 }).left[3] > d.left[3] + 35, 'up and down');
        let off = 0, n = 0;
        ['close', 'wide'].forEach((g) => ['hold', 'clocktemp', 'clockrange'].forEach((m) => ['bar', 'triangle'].forEach((l) => [50, 100, 200].forEach((z) => [50, 200].forEach((bz) => [0, 160].forEach((bg) => [-100, 0, 100].forEach((by) => [-400, 0, 400].forEach((x) => {
            const s = seen({ hudIndGap: g, hudIndMiddle: m, hudIndClockSize: 'large', hudIndBlindLook: l, hudIndSize: z, hudIndBlindSize: bz, hudIndBlindGap: bg, hudIndBlindY: by, hudIndX: x }), st = HS.styleOf(s), r = Hud.signalsPlaceOf(s, st);
            n++; if (!(r.x >= 0 && r.y >= 0 && r.x + r.w <= 800 && r.y + r.h <= 480 && r.w === Math.min(800, Math.round(st.w * z / 100)) && st.w === Math.round(st.w) && st.h === Math.round(st.h))) off++;
        }))))))));
        ok(off === 0, 'every size and place of the marks: the picture on the scene (' + n + ' cases, ' + off + ' off)');
        ok(['hudIndBlindLook', 'hudIndBlindSize', 'hudIndBlindGap', 'hudIndBlindY'].every((k) => Hud.PROFILE_KEYS.indexOf(k) >= 0 && declared[k]), 'the marks: each setup\'s own');
    }
    ok(HS.viewOf(null, 0, mid('frost'), { outside: 3 }).frost === true && HS.viewOf(null, 0, mid('frost'), { outside: 3.5 }) === null
        && HS.viewOf(null, 0, mid('frost'), { outside: null }) === null, 'Snowflake: at ' + HS.FROST_C + ' \u00b0C and colder, nothing warmer or unknown');
    [['clock', null, { hudIndMiddle: 'clock' }], ['frost', { outside: -1 }, { hudIndMiddle: 'frost' }]].forEach(([m, env, o]) => {
        const sm = HS.styleOf(settingsOf(o)), cm = new Canvas(sm.w, HS.SH);
        HS.draw(cm, HS.viewOf(null, t1405, sm, env), sm);
        let n = 0; for (let y = 0; y < HS.SH; y++) for (let x = 30; x < sm.w - 30; x++) if (cm.d[(y * sm.w + x) * 4 + 3]) n++;
        let edge = 0; for (let y = 0; y < HS.SH; y++) for (let x = 0; x < 8; x++) if (cm.d[(y * sm.w + x) * 4 + 3]) edge++;
        ok(n > 60 && edge === 0, m + ': drawn in the middle, nothing at the arrows\' place (' + n + ' px)');
    });
    // the fourth comment on #323: the gap applies with the time too (the same room either side as the ring has), and
    // the time's own colour, white by default
    const cvs = new Canvas(10, 10), tw = cvs.textWidth('14:05', 22, { font: 'bold', literal: true });
    ['close', 'normal', 'wide'].forEach((gp) => {
        const sc = mid('clock', { hudIndGap: gp }), sh = mid('hold', { hudIndGap: gp });
        const roomClock = (sc.w - 62 - tw) / 2, roomRing = (sh.w - 62 - 23) / 2;
        ok(Math.abs(roomClock - roomRing) < 2, 'Time, gap ' + gp + ': ' + roomClock.toFixed(1) + ' px either side, as the ring (' + roomRing.toFixed(1) + ')');
    });
    const colourAt = (o) => {
        const sc = mid('clock', o), cm = new Canvas(sc.w, HS.SH);
        HS.draw(cm, HS.viewOf(null, t1405, sc), sc);
        let best = null; for (let i = 0; i < cm.d.length; i += 4) if (cm.d[i + 3] === 255 && (!best || cm.d[i] + cm.d[i + 1] + cm.d[i + 2] > best[0] + best[1] + best[2])) best = [cm.d[i], cm.d[i + 1], cm.d[i + 2]];
        return best;
    };
    const cw = colourAt({}), cg = colourAt({ hudIndClockColour: 'arrows' }), cgr = colourAt({ hudIndClockColour: 'grey' });
    ok(mid('clock').clockColour === 'white' && cw && cw[0] > 230 && cw[1] > 230, 'Time: white by default (' + cw + ')');
    ok(cg && cg[1] > 200 && cg[0] < 100, 'Time: as the arrows, green (' + cg + ')');
    ok(cgr && cgr[0] < 170 && cgr[0] > 140, 'Time: grey (' + cgr + ')');
    ok(declared.hudIndClockColour && declared.hudIndClockColour.default === 'white' && declared.hudIndClockColour.when.hudIndMiddle[0] === 'clock', 'the time\'s colour: a setting, shown with the time in the middle');
    ok(/key === 'hudClockUnit'/.test(require('fs').readFileSync(require('path').join(__dirname, '../../apps/redline/hud.js'), 'utf8')), '12 / 24 h: the strip drawn again');
    // the sixth comment on #323: Comfort's own indicators (shown or not, and their look), Sport's kept
    {
        const store = { hudIndColour: 'green', hudIndicators: true, hudComfortMode: 'own' }, base = settingsOf(store);
        const ps = { get: base.get, set: (k, v) => { store[k] = v; } };
        const cv2 = Hud.profileView(ps, 'comfort');
        cv2.set('hudIndColour', 'blue'); cv2.set('hudIndGap', 'close'); cv2.set('hudIndicators', false);
        const sp = Hud.profileView(ps, 'sport');
        ok(HS.styleOf(cv2).colour === 'blue' && HS.styleOf(cv2).gap === 'close' && cv2.get('hudIndicators') === false
            && HS.styleOf(sp).colour === 'green' && HS.styleOf(sp).gap === 'normal' && sp.get('hudIndicators') === true, 'indicators: Comfort\'s own look and switch, Sport\'s kept');
        ok(['hudIndicators', 'hudIndMiddle', 'hudIndColour', 'hudIndClockColour', 'hudIndIdle', 'hudIndGap', 'hudIndSize', 'hudIndX', 'hudIndY'].every((k) => Hud.PROFILE_KEYS.indexOf(k) >= 0), 'indicators: every setting a setup\'s own');
    }
    // the blink measured, then played (#323, 2026-12-16): the car's period from its lamp edges, kept for the next drive
    {
        const os = require('os'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blink-'));
        let tt = 5000; const ll = [];
        const b = HS.start({ log: { info: (l) => ll.push(l) }, now: () => tt, dataDir: dir }), bh = b.handlers()['de.bmw.body.Light'];
        ok(b.value().periodMs === HS.BLINK_MS, 'nothing measured yet: ' + HS.BLINK_MS + ' ms');
        bh.StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_RECHTS' });
        const lamp = (on) => bh.Indicators({ statusIndicateDirection: on ? 'BLINKER_RECHTS_EIN' : 'BEIDE_BLINKER_AUS', statusIndicateDirectionStop: 'BLINKTAKT_LAEUFT_WEITER', frequencyIndicateDirection: 'NORMAL_MINUS_BLINKTAKT' });
        [0, 735, 745, 740, 738, 900].forEach((d, i) => { tt += d; lamp(true); tt += 300; lamp(false); tt -= 300; });
        ok(Math.abs(b.value().periodMs - 740) <= 5, 'the car\'s period: the line through its edges (' + b.value().periodMs + ' ms; one late edge doesn\'t move it)');
        const at = b.value().turnAt, w1 = HS.viewOf(b.value(), at + 360, HS.styleOf(settingsOf())), w2 = HS.viewOf(b.value(), at + 380, HS.styleOf(settingsOf()));
        ok(w1.right && !w2.right, 'played at its period: lit for half of it (' + b.value().periodMs / 2 + ' ms)');
        ok(HS.viewOf(b.value(), at + 360 - 40, HS.styleOf(settingsOf({ hudIndShift: 40 })) ).right === true && HS.viewOf(b.value(), at + 380 - 40, HS.styleOf(settingsOf({ hudIndShift: 40 }))).right === false, 'blink earlier by 40 ms: the edges come 40 ms sooner');
        const kept = JSON.parse(fs.readFileSync(path.join(dir, 'blink.json'), 'utf8')).ms;
        ok(Math.abs(kept - b.value().periodMs) < 10, 'kept for the next drive (' + kept + ' ms; saved again when it moves 10 ms or more)');
        const ll2 = [], b2 = HS.start({ log: { info: (l) => ll2.push(l) }, now: () => tt, dataDir: dir });
        ok(b2.value().periodMs === kept && ll2.some((l) => /measured before/.test(l)), 'the next drive starts with it');
        bh.StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'BLINKEN_AUS' });
        ok(ll.some((l) => /lamp beat seen/.test(l)), 'the log says the car sent its beat');
        // a car that sends no lamp edges: the turn signal's start and the period it has, said once in the log
        const ll3 = []; let t3 = 0;
        const b3 = HS.start({ log: { info: (l) => ll3.push(l) }, now: () => t3 }), bh3 = b3.handlers()['de.bmw.body.Light'];
        bh3.StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' });
        t3 = 3500; b3.value(); b3.value();
        ok(ll3.filter((l) => /no lamp beat/.test(l)).length === 1 && b3.value().periodMs === HS.BLINK_MS, 'no edges from the car: ' + HS.BLINK_MS + ' ms from the start, said once');
        // a car with no lamp message but CDS2's statusIndicate (#323): its beat measured the same way
        {
            const l4 = []; let t4 = 10000;
            const b4 = HS.start({ log: { info: (l) => l4.push(l) }, now: () => t4 }), h4 = b4.handlers();
            ok(!!(h4['de.bmw.infotainment.vehicle.CDS2'] && h4['de.bmw.infotainment.vehicle.CDS2'].statusIndicate), 'CDS2 statusIndicate watched (merged with the g-force fields in main.js)');
            h4['de.bmw.body.Light'].StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' });
            const cds = (n) => h4['de.bmw.infotainment.vehicle.CDS2'].statusIndicate({ statusIndicateDirection: n });
            [0, 690, 692, 688, 690, 691].forEach((d) => { t4 += d; cds(1); t4 += 345; cds(0); t4 -= 345; });
            ok(Math.abs(b4.value().periodMs - 690) <= 3 && b4.value().edges === 6, 'CDS2: the car\'s period from its on / off (' + b4.value().periodMs + ' ms, ' + b4.value().edges + ' edges)');
            const at4 = b4.value().turnAt;
            ok(HS.viewOf(b4.value(), at4 + 330, HS.styleOf(settingsOf())).left && !HS.viewOf(b4.value(), at4 + 360, HS.styleOf(settingsOf())).left, 'CDS2: played in step with it');
            t4 += 100; cds(255);
            ok(b4.value().edges === 6, 'CDS2 255 (no value): nothing');
            ok(l4.some((l) => /lamp \(CDS2\) 1/.test(l)) && l4.some((l) => /lamp beat seen/.test(l)), 'CDS2: its values and the beat in the log');
            // a car sending both: the first source of a signal is used, the other left alone (no mixed delays)
            const b5 = HS.start({ now: () => t4 }), h5 = b5.handlers();
            h5['de.bmw.body.Light'].StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_RECHTS' });
            const lamp5 = (on) => h5['de.bmw.body.Light'].Indicators({ statusIndicateDirection: on ? 'BLINKER_RECHTS_EIN' : 'BEIDE_BLINKER_AUS', statusIndicateDirectionStop: 'BLINKTAKT_LAEUFT_WEITER', frequencyIndicateDirection: 'NORMAL_MINUS_BLINKTAKT' });
            const cds5 = (n) => h5['de.bmw.infotainment.vehicle.CDS2'].statusIndicate({ statusIndicateDirection: n });
            [0, 740, 740, 740].forEach((d) => { t4 += d; lamp5(true); t4 += 120; cds5(2); t4 += 250; lamp5(false); cds5(0); t4 -= 370; });
            ok(b5.value().edges === 4 && Math.abs(b5.value().lastEdge - t4) < 1, 'both sent: the lamp message\'s edges only (' + b5.value().edges + ')');
        }
        // a car with neither (#323, a G20's log on 2.1.28): the turn signal sent again at each flash start and ~80 ms
        // later (StatusFunctionsIndicators2, as on a G06): its beat from those
        {
            const l6 = []; let t6 = 20000;
            const b6 = HS.start({ log: { info: (l) => l6.push(l) }, now: () => t6 }), h6 = b6.handlers()['de.bmw.body.Light'];
            const s2 = () => h6.StatusFunctionsIndicators2({ controlIndicateDirection: 'DAUER_BLINKEN_LINKS_EIN', activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' });
            h6.StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' }); s2();
            t6 += 80; s2();
            for (let i = 1; i <= 6; i++) { t6 += 560 + (i % 2 ? 2 : -2); if (i !== 4) s2(); t6 += 80; s2(); }   // the 4th flash's start lost: its repeat 80 ms late
            ok(Math.abs(b6.value().periodMs - 640) <= 4, 'repeats: the car\'s period (' + b6.value().periodMs + ' ms; the 80 ms repeats and one late repeat ignored)');
            ok(b6.value().edges === 7, 'repeats: one edge a flash (the first: the signal start) (' + b6.value().edges + ')');

            const at6 = b6.value().turnAt;
            ok(Math.abs(at6 - (t6 - 80)) <= 6, 'repeats: played from the last flash start (' + Math.round(at6 - (t6 - 80)) + ' ms off)');
            ok(HS.viewOf(b6.value(), at6 + 300, HS.styleOf(settingsOf())).left && !HS.viewOf(b6.value(), at6 + 340, HS.styleOf(settingsOf())).left, 'repeats: lit for half of it');
            ok(l6.some((l) => /lamp beat seen.*repeated turn signal/.test(l)) && l6.some((l) => /turn signal \(2\)/.test(l)), 'repeats: the source in the log');
            // the lamp message, when it comes, takes over from the repeats (its edges are the lamp's own)
            const b7 = HS.start({ now: () => t6 }), h7 = b7.handlers()['de.bmw.body.Light'];
            h7.StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_RECHTS' });
            t6 += 700; h7.StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_RECHTS' });
            ok(b7.value().edges === 1, 'a repeat: an edge');
            const lamp7 = (on) => h7.Indicators({ statusIndicateDirection: on ? 'BLINKER_RECHTS_EIN' : 'BEIDE_BLINKER_AUS', statusIndicateDirectionStop: 'BLINKTAKT_LAEUFT_WEITER', frequencyIndicateDirection: 'NORMAL_MINUS_BLINKTAKT' });
            [30, 740, 740, 740].forEach((d) => { t6 += d; lamp7(true); h7.StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_RECHTS' }); t6 += 370; lamp7(false); t6 -= 370; });
            ok(Math.abs(b7.value().periodMs - 740) <= 3 && b7.value().lastEdge === t6, 'the lamp takes over from the repeats (' + b7.value().periodMs + ' ms)');
            // a tap becoming a held signal mid-cycle (shakhid's log, #323): a changed message, not a flash; no fast beat
            {
                let t9 = 50000; const b9 = HS.start({ now: () => t9 }), h9 = b9.handlers()['de.bmw.body.Light'];
                const m9 = (c) => h9.StatusFunctionsIndicators2({ controlIndicateDirection: c, activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' });
                m9('TIPP_BLINKEN_LINKS_EIN');
                for (let i = 1; i <= 8; i++) { t9 += 645; m9(i < 3 ? 'TIPP_BLINKEN_LINKS_EIN' : 'DAUER_BLINKEN_LINKS_EIN'); if (i === 2) { t9 += 290; m9('DAUER_BLINKEN_LINKS_EIN'); t9 -= 290; } }
                ok(!b9.value().fast && Math.abs(b9.value().periodMs - 645) <= 3 && b9.value().edges === 9, 'tap to held mid-cycle: no extra flash, no fast beat (' + b9.value().edges + ' edges, ' + b9.value().periodMs + ' ms, fast ' + b9.value().fast + ')');
            }
            // 2.1.30's log (#323): each change with its own ~80 ms echo, inside the first cycle: "blink every 321 ms" then
            {
                let ta = 70000; const ba = HS.start({ now: () => ta }), ha = ba.handlers()['de.bmw.body.Light'];
                const ma = (c, a) => ha.StatusFunctionsIndicators2({ controlIndicateDirection: c, activeFunctionIndicateDirection: a });
                const at0 = ta; ma('TIPP_BLINKEN_LINKS_EIN', 'TIPPBLINKEN_LINKS'); ta += 80; ma('TIPP_BLINKEN_LINKS_EIN', 'TIPPBLINKEN_LINKS');
                ta = at0 + 260; ma('TIPP_BLINKEN_LINKS_EIN', 'DAUERBLINKEN_LINKS'); ta += 80; ma('TIPP_BLINKEN_LINKS_EIN', 'DAUERBLINKEN_LINKS');
                ta = at0 + 450; ma('DAUER_BLINKEN_LINKS_EIN', 'DAUERBLINKEN_LINKS'); ta += 80; ma('DAUER_BLINKEN_LINKS_EIN', 'DAUERBLINKEN_LINKS');
                for (let i = 1; i <= 10; i++) { ta = at0 + i * 645; ma('DAUER_BLINKEN_LINKS_EIN', 'DAUERBLINKEN_LINKS'); ta += 80; ma('DAUER_BLINKEN_LINKS_EIN', 'DAUERBLINKEN_LINKS'); }
                ok(!ba.value().fast && Math.abs(ba.value().periodMs - 645) <= 3 && ba.value().edges === 11, 'changes with their echoes: no half beat (' + ba.value().edges + ' edges, ' + ba.value().periodMs + ' ms, fast ' + ba.value().fast + ')');
            }
            // #346 (a G23): the signal and its ~80 ms echo once, then nothing: the arrow keeps blinking on its own
            {
                let tg = 90000; const bg = HS.start({ now: () => tg }), hg = bg.handlers()['de.bmw.body.Light'];
                const mg = () => hg.StatusFunctionsIndicators2({ controlIndicateDirection: 'DAUER_BLINKEN_RECHTS_EIN', activeFunctionIndicateDirection: 'DAUERBLINKEN_RECHTS' });
                hg.StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_RECHTS' }); mg(); const tg0 = tg; tg += 80; mg();
                const stg = HS.styleOf(settingsOf()), lit = [];
                for (let k = 1; k <= 6; k++) lit.push(HS.viewOf(bg.value(), tg0 + k * HS.BLINK_MS + 100, stg).right && !HS.viewOf(bg.value(), tg0 + k * HS.BLINK_MS + HS.BLINK_MS / 2 + 100, stg).right);
                ok(lit.every(Boolean), 'signal and echo once (#346): the arrow keeps blinking (' + lit.join(',') + ')');
                ok(bg.value().offs === 0, 'signal and echo once (#346): the echo is no lamp-off');
            }
            // a silent car: the log counts the repeats (none)
            const l8 = []; let t8 = 0; const b8 = HS.start({ log: { info: (l) => l8.push(l) }, now: () => t8 });
            b8.handlers()['de.bmw.body.Light'].StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' });
            t8 = 3500; b8.value();
            ok(l8.some((l) => /no lamp beat .*0 turn signal repeats/.test(l)), 'none: said, with the repeats counted');
        }
        // #323 (shakhid, 2.2.5, the first minutes after the start): repeats that don't come: the blink plays on, ends with
        // the signal, and by itself if even its end is lost; what came late or not is in the log
        {
            const lg = [], st = HS.styleOf(settingsOf());
            let t = 5000;
            const b = HS.start({ now: () => t, log: { info: (m) => lg.push(m), warn: () => {} } });
            const h = b.handlers()['de.bmw.body.Light'].StatusFunctionsIndicators2;
            const sig = (x) => h({ controlIndicateDirection: 'DAUER_BLINKEN_LINKS_EIN', activeFunctionIndicateDirection: x });
            const flash = () => { sig('DAUERBLINKEN_LINKS'); t += 80; sig('DAUERBLINKEN_LINKS'); t += 560; };
            for (let i = 0; i < 6; i++) flash();
            const t0 = t, litAt = (x) => { const w = HS.viewOf(b.value(), x, st); return !!(w && w.left); };
            ok([0, 1, 2, 3].every((i) => litAt(t0 + i * 640 + 100) && !litAt(t0 + i * 640 + 420)), 'repeats missing: four flashes more in step');
            ok(!litAt(t0 + 8 * 640 + 100) && HS.untilChange(b.value(), t0 + 12 * 640, st) === null, 'nothing at all from the car: it ends by itself');
            t = t0 + 3 * 640; flash();
            sig('BLINKEN_AUS');
            ok(!litAt(t + 10) && HS.viewOf(b.value(), t + 10, st) === null, 'the signal over: off at once');
            ok(lg.some((l) => /repeats of a \d+ ms turn signal: 7 came, 0 late .* 3 missing/.test(l)), 'the missing ones in the log: ' + lg.join(' | '));
        }
        // #323 (shakhid, 2.1.35, just after the car starts): the repeats late by a busy head unit, three of them fitting
        // 561 ms on a car known to blink every 650: the known period plays until 6 flashes say otherwise, nothing saved
        {
            const os = require('os'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blink-rough-'));
            fs.writeFileSync(path.join(dir, 'blink.json'), JSON.stringify({ ms: 650 }));
            let t7 = 50000;
            const b7 = HS.start({ dataDir: dir, now: () => t7 }), h7 = b7.handlers()['de.bmw.body.Light'];
            const s7 = () => h7.StatusFunctionsIndicators2({ controlIndicateDirection: 'DAUER_BLINKEN_RECHTS_EIN', activeFunctionIndicateDirection: 'DAUERBLINKEN_RECHTS' });
            h7.StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_RECHTS' }); s7();
            [560, 562].forEach((d) => { t7 += d; s7(); });
            ok(b7.value().edges === 3 && Math.abs((b7.value().beatMs || 0) - 650) < 1, 'rough repeats: 3 bunched flashes keep the period known (' + Math.round(b7.value().beatMs) + ' ms)');
            ok(Math.abs(b7.value().turnAt - 51300) <= 1 || Math.abs(b7.value().turnAt - 50650) <= 1, 'and its phase: no single message moves it (' + (b7.value().turnAt - 50000) + ' ms)');
            ok(JSON.parse(fs.readFileSync(path.join(dir, 'blink.json'), 'utf8')).ms === 650, 'nothing saved from them');
            // 2.2.1's log (#323): six flashes that agree on 560 in one busy start are still not the car's: nothing taken
            [560, 560, 560].forEach((d) => { t7 += d; s7(); });
            ok(b7.value().edges === 6 && Math.abs(b7.value().beatMs - 650) < 1 && b7.value().periodMs === 650, 'six bunched flashes of one signal: the period known kept (' + Math.round(b7.value().beatMs) + ' ms)');
            ok(JSON.parse(fs.readFileSync(path.join(dir, 'blink.json'), 'utf8')).ms === 650, 'and not saved');
            // the next signal blinks at the car's 650 again: still 650, nothing learned from the busy one
            const off7 = () => h7.StatusFunctionsIndicators2({ controlIndicateDirection: 'BLINKEN_AUS', activeFunctionIndicateDirection: 'BLINKEN_AUS' });
            const sig7 = (gaps) => { t7 += 3000; off7(); t7 += 3000; s7(); gaps.forEach((d) => { t7 += d; s7(); }); };
            sig7([650, 650, 650, 650, 650, 650]);
            ok(Math.abs(b7.value().beatMs - 650) < 2 && b7.value().periodMs === 650, 'a good signal after it: 650 (' + Math.round(b7.value().beatMs) + ' ms)');
            // a car that really blinks faster: taken once two whole signals in a row say so, and kept
            sig7([560, 560, 560, 560, 560, 560]);
            ok(Math.abs(b7.value().beatMs - 650) < 1, 'one signal at 560: not yet (' + Math.round(b7.value().beatMs) + ' ms)');
            sig7([560, 560, 560, 560, 560, 560]);
            ok(Math.abs(b7.value().beatMs - 560) < 3 && b7.value().periodMs === 560 && JSON.parse(fs.readFileSync(path.join(dir, 'blink.json'), 'utf8')).ms === 560,
                'two signals in a row at 560: taken and kept (' + Math.round(b7.value().beatMs) + ' ms)');
            // late repeats (never early): the blink from the least late, not the middle of them
            {
                let tl = 300000; const bl = HS.start({ now: () => tl }), hl = bl.handlers()['de.bmw.body.Light'];
                const sl = () => hl.StatusFunctionsIndicators2({ controlIndicateDirection: 'DAUER_BLINKEN_LINKS_EIN', activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' });
                const t0 = tl, late = [0, 90, 40, 120, 0, 70, 30];
                late.forEach((d, i) => { tl = t0 + i * 650 + d; sl(); });
                const ph = (bl.value().turnAt - t0) % 650;
                ok(Math.min(ph, 650 - ph) <= 5, 'late repeats: the blink from the least late (' + Math.round(ph) + ' ms off the car\'s)');
            }
            // 2.2.6's log and video (#323): 16 s of a busy start, near half the messages 150 to 460 ms late and some lost, on
            // a car that blinks every 640 ms: the arrow in step for most of it, the period kept (2.2.6: 38 % wrong, down to 520)
            {
                let bad = 0, n = 0, badCalm = 0, nCalm = 0, lo = 9999, hi = 0;
                for (let seed = 1; seed <= 40; seed++) {
                    let q = seed * 7919, tb = 0, prev = 0, e = 0; const r = () => (q = (q * 16807) % 2147483647) / 2147483647;
                    fs.writeFileSync(path.join(dir, 'blink.json'), JSON.stringify({ ms: 640 }));
                    const bb = HS.start({ dataDir: dir, now: () => tb }), hb = bb.handlers()['de.bmw.body.Light'], ev = [];
                    for (let i = 0; i < 50; i++) {
                        const busy = i < 25; if (busy && i && r() < 0.06) continue;
                        const a = Math.max(prev + 1, 1000 + i * 640 + (busy && r() < 0.5 ? 150 + r() * 310 : r() * 25)); prev = a + 80 + r() * (busy ? 60 : 10); ev.push(a, prev);
                    }
                    for (tb = 1000; tb < 33000; tb += 10) {
                        while (e < ev.length && ev[e] <= tb) { hb.StatusFunctionsIndicators2({ controlIndicateDirection: 'DAUER_BLINKEN_LINKS_EIN', activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' }); e++; }
                        const w = HS.viewOf(bb.value(), tb, HS.styleOf(settingsOf())), wrong = !!(w && w.left) !== (Math.floor((tb - 1000) / 320) % 2 === 0);
                        if (tb > 17000) { nCalm++; if (wrong) badCalm++; } else if (tb > 2300) { n++; if (wrong) bad++; }
                    }
                    lo = Math.min(lo, bb.value().periodMs); hi = Math.max(hi, bb.value().periodMs);
                }
                ok(bad / n < 0.25 && badCalm / nCalm < 0.06, 'a busy start: the arrow in step (' + Math.round(100 * bad / n) + ' % off while busy, ' + Math.round(100 * badCalm / nCalm) + ' % after)');
                ok(lo >= 632 && hi <= 648, 'a busy start: the car\'s period kept (' + lo + ' .. ' + hi + ' ms)');
            }
            // a lamp message (exact): taken at once, as before
            let t8 = 90000;
            const b8 = HS.start({ dataDir: dir, now: () => t8 }), L8 = b8.handlers()['de.bmw.body.Light'];
            L8.StatusFunctionsIndicators({ activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' });
            const lamp8 = () => { L8.Indicators({ statusIndicateDirection: 'BLINKER_LINKS_EIN', statusIndicateDirectionStop: 'BLINKTAKT_LAEUFT_WEITER', frequencyIndicateDirection: 'NORMAL_MINUS_BLINKTAKT' }); t8 += 300; L8.Indicators({ statusIndicateDirection: 'BEIDE_BLINKER_AUS' }); t8 -= 300; };
            lamp8(); [700, 700].forEach((d) => { t8 += d; lamp8(); });
            ok(Math.abs(b8.value().beatMs - 700) < 2, 'the lamp\'s edges: their beat at once (' + Math.round(b8.value().beatMs) + ' ms)');
        }
        // (Node 8, the car's: no fs.rmSync)
        fs.readdirSync(dir).forEach((f) => fs.unlinkSync(path.join(dir, f))); fs.rmdirSync(dir);
    }
    const sizes = declared.hudIndSize.steps;
    ok(sizes[0] === 50 && sizes[sizes.length - 1] === 200 && sizes.every((v, i) => !i || v - sizes[i - 1] === 10), 'size: 50 to 200 % in steps of 10');
    ok(declared.hudClockUnit && declared.hudClockUnit.group === 'Units' && declared.hudClockUnit.default === '24', 'the time: 24 h unless Units says 12 h');
    ['hudIndMiddle', 'hudIndColour', 'hudIndIdle', 'hudIndGap', 'hudIndSize', 'hudIndX', 'hudIndY'].forEach((k) => ok(declared[k] && declared[k].group === 'HUD: indicators' && declared[k].when.hudIndicators, k + ': on the Indicators tab, shown with Indicators on'));
}

/* ---------- the readouts in a place of their own (#325): their size and place apart from the gauge's ---------- */
{
    const D = Draw;
    Hud.useScene('');
    const S = (o) => settingsOf(Object.assign({ hudStyle: 'standard' }, o));
    ok(Hud.optsFrom(S({ hudRoApart: true })).roApart === true && Hud.optsFrom(S({ hudRoApart: true, hudStyle: 'ramp' })).roApart === true &&
        Hud.optsFrom(S({ hudRoApart: true, hudStyle: 'arc' })).roApart === false && Hud.optsFrom(S()).roApart === false,
        'own place: off by default, on the layouts with a readouts row and on Ramp (#325)');
    const t = Hud.placeOf(S()), r = Hud.readoutsPlaceOf(S(), 'standard'), k = t.w / D.IW;
    ok(Math.abs(r.x - (t.x + D.TEMP_X * k)) <= 1 && Math.abs(r.y - (t.y + 66 * k)) <= 1 && Math.abs(r.w - D.RW * k) <= 1, 'at 100 % and no move: where the row is in the gauge (turning it on moves nothing)');
    const big = Hud.readoutsPlaceOf(S({ hudRoSize: 150 }), 'standard');
    ok(Math.abs(big.w - r.w * 1.5) <= 1 && big.x === r.x && big.y === r.y, 'its size: from its top left corner (' + r.w + ' -> ' + big.w + ' px)');
    const moved = Hud.readoutsPlaceOf(S({ hudRoX: 40, hudRoY: -20 }), 'standard');
    ok(moved.x === r.x + 40 && moved.y === r.y - 20, 'left / right, up / down: from there');
    const g = Hud.readoutsPlaceOf(S({ hudSize: 160 }), 'standard');
    ok(g.w === r.w && g.x === r.x && g.y === r.y, 'the gauge\'s size neither scales nor moves them (#325: the boost no longer lands on the gear)');
    const f = (o) => ({ d: { rpm: 5000, gear: 3, stage: 'D' }, shift: 6000, redline: 7000, max: 8000, blink: true, down: 0, peak: 0, chip: null,
        cue: { from: 4000, at: 6000, shift: false, limiter: false }, readouts: [{ label: 'BOOST', value: '1.2', tone: 'text' }, { label: 'OIL', value: '96', tone: 'text' }], opts: Hud.optsFrom(S(o)) });
    const lit = (cv, x0, y0, x1, y1) => { let n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (cv.d[(y * cv.w + x) * 4 + 3] > 0) n++; return n; };
    const a = new Canvas(D.IW, D.IH), b = new Canvas(D.IW, D.IH);
    D.drawHud(a, f({})); D.drawHud(b, f({ hudRoApart: true }));
    ok(lit(a, D.TEMP_X, 66, D.IW, D.IH) > 200 && lit(b, D.TEMP_X, 66, D.IW, D.IH) === 0, 'own place: the gauge\'s picture leaves its readouts row empty');
    const box = new Canvas(D.RW, D.RH); D.drawReadoutsBox(box, f({ hudRoApart: true }));
    ok(lit(box, 0, 0, D.RW, D.RH) > 200, 'and their own picture has them');
    const chip = new Canvas(D.RW, D.RH); D.drawReadoutsBox(chip, Object.assign(f({ hudRoApart: true }), { chip: { verdict: 'GOOD', age: 0, burst: false } }));
    ok(lit(chip, 0, 0, D.RW, D.RH) > 50, 'the shift grade goes with them');
    // Ramp (#325, Combi: the ramp big over BMW's rev bar, the boost smaller and off the gear): its first readout under
    // the gear and its list on the right leave the gauge for the box; the gear stays, in Ramp's cream in the box too
    {
        const ra = new Canvas(D.IW, D.IH), rb = new Canvas(D.IW, D.IH);
        D.drawHud(ra, f({ hudStyle: 'ramp' })); D.drawHud(rb, f({ hudStyle: 'ramp', hudRoApart: true }));
        ok(lit(ra, 60, 100, D.IW, D.IH) > 150 && lit(rb, 60, 100, D.IW, D.IH) === 0 && lit(ra, 262, 66, D.IW, D.IH) > 50 && lit(rb, 262, 66, D.IW, D.IH) === 0,
            'Ramp, own place: no readouts under the gear or on the right (' + lit(ra, 60, 100, D.IW, D.IH) + ' -> ' + lit(rb, 60, 100, D.IW, D.IH) + ')');
        ok(lit(rb, 80, 40, 150, 98) > 100, 'Ramp, own place: the gear stays');
        const rbox = new Canvas(D.RW, D.RH); D.drawReadoutsBox(rbox, f({ hudStyle: 'ramp', hudRoApart: true }));
        let cream = 0; for (let i = 0; i < rbox.d.length; i += 4) if (rbox.d[i + 3] > 200 && rbox.d[i] > 230 && rbox.d[i + 2] < 235 && rbox.d[i + 2] > 200) cream++;
        ok(lit(rbox, 0, 0, D.RW, D.RH) > 200 && cream > 50, 'Ramp, own place: the box has them, in Ramp\'s cream (' + cream + ' px)');
        const rr = Hud.readoutsPlaceOf(S({ hudStyle: 'ramp' }), 'ramp'), small = Hud.readoutsPlaceOf(S({ hudStyle: 'ramp', hudRoSize: 60, hudRoX: 120 }), 'ramp');
        ok(small.w < rr.w && small.x === rr.x + 120, 'Ramp, own place: smaller and moved (' + rr.w + ' -> ' + small.w + ' px)');
    }
    // moved into the directions' corner: the directions and the indicators keep clear of them, as of the tach
    {
        const ov = (p, q) => p.x < q.x + q.w && p.x + p.w > q.x && p.y < q.y + q.h && p.y + p.h > q.y;
        const corner = Hud.navPlaceOf(S()), into = S({ hudRoApart: true, hudRoX: corner.x - r.x, hudRoY: Math.min(300, corner.y - r.y) });
        const ro = Hud.readoutsPlaceOf(into, 'standard');
        ok(ov(ro, corner) && !ov(Hud.navPlaceOf(into), ro), 'the directions move out of the readouts\' way');
        const sp0 = Hud.signalsPlaceOf(S()), under = S({ hudRoApart: true, hudRoX: Math.round((sp0.x - r.x) / 20) * 20, hudRoY: sp0.y - r.y });
        const ro2 = Hud.readoutsPlaceOf(under, 'standard'), sp1 = Hud.signalsPlaceOf(under);
        ok(ov(ro2, sp0) && !ov(sp1, ro2), 'the indicators leave the readouts\' spot under the tach (' + sp0.x + ',' + sp0.y + ' -> ' + sp1.x + ',' + sp1.y + ')');
    }
    // the directions' corner is each setup's own (#325): Comfort's own setup can put them elsewhere
    {
        const cs = S({ hudComfortMode: 'own', hudComfortSetup: { hudNavX: -100, hudNavY: -40 } });
        const sp = Hud.navPlaceOf(Hud.profileView(cs, Hud.profileOf('sport', cs))), cf = Hud.navPlaceOf(Hud.profileView(cs, Hud.profileOf('comfort', cs)));
        ok(Hud.PROFILE_KEYS.indexOf('hudNavX') >= 0 && cf.x === sp.x - 100 && cf.y === sp.y - 40, 'the directions: Comfort\'s own place, Sport\'s kept (' + sp.x + ',' + sp.y + ' / ' + cf.x + ',' + cf.y + ')');
    }
    // and their size, each setup's own too (#345): Comfort's bigger, Sport's as it was
    {
        const cs = S({ hudComfortMode: 'own', hudComfortSetup: { hudNavSize: 150 } });
        const sp = Hud.navPlaceOf(Hud.profileView(cs, Hud.profileOf('sport', cs))), cf = Hud.navPlaceOf(Hud.profileView(cs, Hud.profileOf('comfort', cs)));
        // (bigger, it may not fit the corner beside the gauge: the next clear place, as with the gauge moved there)
        ok(Hud.PROFILE_KEYS.indexOf('hudNavSize') >= 0 && sp.w === 200 && sp.h === 76 && cf.w === 300 && cf.h === 114, 'the directions: Comfort\'s own size, Sport\'s kept (' + JSON.stringify(sp) + ' / ' + JSON.stringify(cf) + ')');
        ok(Hud.navPlaceOf(S({ hudNavSize: 9999 })).w === 400 && Hud.navPlaceOf(S({ hudNavSize: 'x' })).w === 200, 'the directions\' size: kept 50 to 200 %');
    }
    ok(declared.hudRoApart.when.hudStyle.join() === D.RO_STYLES.join() && declared.hudRoSize.steps[0] === 50 && declared.hudRoSize.steps.slice(-1)[0] === 200, 'Settings: on those layouts, 50 to 200 %');
}

/* ---------- "Play on HUD" plays every readout and alert switched on (#325, Combi: knock retard, knock warning, ...) ---------- */
{
    const o = Hud.optsFrom(settingsOf({ hudShowKnock: true, hudShowFuel: true, hudKnockWarn: true, hudLaunch: true, hudShowBoost: false, hudShowOil: false, hudShowWater: false, hudShowGearbox: false }));
    const at = (ms) => Hud.demoFrame(ms, o, {}, 200, ms);
    const k = at(4200), l = at(Hud.DEMO_MS + 8200), g = at(2000);
    ok(k.chip && k.chip.verdict === 'KNOCK' && k.readouts.some((r) => r.label === 'KNOCK'), 'the demo: the knock warning and the knock retard readout in the first loop\'s high revs');
    ok(l.chip && l.chip.verdict === 'LAUNCH' && /4\.82/.test(l.chip.text), 'the demo: the launch time in the second loop (' + (l.chip && l.chip.text) + ')');
    ok(g.chip && g.chip.verdict === 'SPOT ON' && !g.readouts.some((r) => r.label === 'KNOCK'), 'the shift grade still in its place, no knock there');
    ok(at(4200).readouts.some((r) => r.label === 'L/100KM' && Number(r.value) > 0), 'fuel use has a value in the demo');
    const off = Hud.optsFrom(settingsOf({ hudKnockWarn: false, hudLaunch: false }));
    ok(!(Hud.demoFrame(4200, off, {}, 200, 4200).chip || {}).verdict && !Hud.demoFrame(Hud.DEMO_MS + 8200, off, {}, 200, Hud.DEMO_MS + 8200).chip, 'switched off: neither plays');
}

/* ---------- the gearbox mode letter (M / S / D) beside a driving gear only, not P, R or N (#333) ---------- */
{
    ok(!Hud.driving({ stage: 'R', gear: -1 }) && !Hud.driving({ stage: 'N', gear: 0 }) && !Hud.driving({ stage: 'P', gear: 0 }) && !Hud.driving({ gear: -1 }),
        'no mode letter beside P, R or N');
    ok(Hud.driving({ stage: 'D', gear: 3 }) && Hud.driving({ gear: 5 }) && Hud.driving({ stage: 'D' }), 'beside a gear or D');
}

/* ---------- the HUD looks page has every HUD setting (Settings shows them only with "All HUD options here") ---------- */
{
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    const page = main.slice(main.indexOf('function drawLooks('), main.indexOf('function cycleRow('));
    const onPage = {};
    page.replace(/'([a-zA-Z]+)'/g, (m, k) => { onPage[k] = true; return m; });
    spec.settings.filter((s) => /^HUD: /.test(s.group || '') || s.key === 'hudStyle').forEach((s) => ok(onPage[s.key], 'setting ' + s.key + ' (' + s.group + ') is not on the HUD looks page'));
    // and Settings' top level is short: the HUD's details are behind "All HUD options here"
    // (a row only some cars get, as In Hybrid / Electric on a plug-in hybrid, isn't counted)
    const top = spec.settings.filter((s) => !s.group && !s.hidden && !(s.when && (s.when.hudHybridSeen || s.when.hudTyresSeen)));
    ok(spec.settings.some((s) => s.key === 'hudMEnabled' && s.default === false && !(s.when && s.when.hudAll)), 'M Mode opt-in is available without advanced settings');
    ok(top.filter((s) => s.key !== 'hudMEnabled').length <= 6, 'Settings top level has ' + top.length + ' rows besides the groups: ' + top.map((s) => s.key).join(', '));
    spec.settings.filter((s) => /^HUD: /.test(s.group || '')).forEach((s) => ok(s.when && s.when.hudAll && s.when.hudAll[0] === true, s.key + ' shows in Settings without "All HUD options here"'));
}

/* ---------- 1.16: M layouts, gear font, placement, the reaction time, the test pattern ---------- */
{
    // the M layouts: every chip moment, the flash and the limiter, 0 to 4 readouts, clearer labels, both layers
    const items = [{ label: 'BOOST', value: '1.4', tone: 'text' }, { label: 'OIL', value: '104°', tone: 'hot' }, { label: 'WATER', value: '62°', tone: 'cold' }, { label: 'HP', value: '312', tone: 'text' }];
    Hud.M_STYLES.forEach((style) => [0, 150, 400, 1000, 1400].forEach((age) => [0, 1, 4].forEach((n) => [false, true].forEach((cl) => ['m', 'f1', 'mono'].forEach((ls) => {
        const o = Object.assign({}, optsDefault, { style: style, clearLabels: cl, lightStyle: ls, gearFont: 'gear_barlow' });
        ['bg', 'fg', 'both'].forEach((layer) => {
            const cv = new Canvas(Draw.IW, Draw.IH);
            try { Draw.drawLayer(cv, frame(o, { readouts: items.slice(0, n), chip: age ? { verdict: 'SPOT ON', age: age, burst: true } : null, cue: { from: 4050, at: 5550, shift: age === 400, limiter: age === 1000 } }), layer); }
            catch (e) { ok(false, style + ' age ' + age + ' readouts ' + n + ' ' + layer + ' threw: ' + e.message); }
        });
    })))));
    // the static layer of an M layout doesn't change with the rpm (it is cached by bgKey, which has no rpm)
    Hud.M_STYLES.forEach((style) => {
        const o = Object.assign({}, optsDefault, { style: style }), a = new Canvas(Draw.IW, Draw.IH), b = new Canvas(Draw.IW, Draw.IH);
        Draw.drawLayer(a, frame(o, { d: { rpm: 2000, gear: 2 }, cue: { from: 3000, at: 4000, shift: false, limiter: false } }), 'bg');
        Draw.drawLayer(b, frame(o, { d: { rpm: 6000, gear: 4 }, cue: { from: 5000, at: 6000, shift: false, limiter: false } }), 'bg');
        ok(Buffer.compare(Buffer.from(a.d), Buffer.from(b.d)) === 0, style + ': the static layer depends on something bgKey lacks');
    });
    // the Arc's right column: no label runs into its value, at either label size (the longest ones). The row is
    // drawn whole and with the value alone: the label is what the whole has and the value alone hasn't, and its
    // last column must be left of the value's first
    {
        const pairs = [['GEARBOX', '120°'], ['THROTTLE', '100%'], ['OUTSIDE', '-10°']];
        const draw = (cl, it) => {
            const o = Object.assign({}, optsDefault, { style: 'arc', clearLabels: cl }), cv = new Canvas(Draw.IW, Draw.IH);
            Draw.drawLayer(cv, frame(o, { chip: null, down: 0, mode: null, readouts: [{ label: '', value: '', tone: 'text' }, it] }), 'fg');
            return (x, y) => cv.d[(y * Draw.IW + x) * 4 + 3] > 40;
        };
        [false, true].forEach((cl) => pairs.forEach((p) => {
            const whole = draw(cl, { label: p[0], value: p[1], tone: 'text' }), alone = draw(cl, { label: '', value: p[1], tone: 'text' });
            let labEnd = -1, valStart = -1;
            for (let x = 300; x < Draw.IW; x++) for (let y = 88; y <= 107; y++) {
                if (alone(x, y) && valStart < 0) valStart = x;
                if (whole(x, y) && !alone(x, y)) labEnd = x;
            }
            ok(labEnd >= 0 && valStart >= 0 && labEnd < valStart, 'arc: ' + p[0] + ' ' + p[1] + (cl ? ' (clearer)' : '') + ' label reaches x ' + labEnd + ', value starts at ' + valStart);
        }));
    }
    // downshift arrows, "Best gear": the fewest drops into the power band (90 % of peak power on the curve)
    {
        const SM = require(path.join(APP, 'shiftmap'));
        const curve = [[2000, 300], [3000, 400], [4000, 400], [5000, 380], [6000, 330], [6500, 300]];   // power peaks ~6000
        const band = SM.prototype.bandStart.call({ curve: () => curve }, 0.9);
        ok(band === 5000, 'power band starts at 5000 on a curve peaking near 6000 (' + band + ')');
        ok(SM.prototype.bandStart.call({ curve: () => curve.slice(0, 3) }, 0.9) === null, 'no band from a short curve');
        const k = { 3: 35, 4: 27, 5: 22, 6: 18.5 }, rin = (g) => 150 * (k[g] || 0);      // 150 km/h: 6th 2775, 5th 3300, 4th 4050, 3rd 5250
        ok(SM.bestDrop(6, 3, rin, band) === 3 && SM.bestDrop(6, 2, rin, band) === 2, 'best: down to 3rd (5250, in the band); never past what is allowed');
        ok(SM.bestDrop(6, 3, rin, 2500) === 0 && SM.bestDrop(6, 3, rin, null) === 3 && SM.bestDrop(6, 0, rin, band) === 0, 'best: none when already in the band; all allowed without a band; none allowed');
    }
    // the knock warning shows on every layout (Minimal and Split wings, which show no grades: the gear goes red)
    LAYOUTS.forEach((style) => {
        const o = Object.assign({}, optsDefault, { style: style }), pic = (chip) => { const cv = new Canvas(Draw.IW, Draw.IH); Draw.drawLayer(cv, frame(o, { chip: chip, readouts: [] }), 'fg'); return Buffer.from(cv.d); };
        ok(Buffer.compare(pic(null), pic({ verdict: 'KNOCK', age: 800, burst: true })) !== 0, style + ': KNOCK changes nothing');
    });
    // the launch score: standing starts timed by the kit's run timer, against the best (kept in a file)
    {
        const LaunchScore = require(path.join(APP, 'launch'));
        const os = require('os'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-launch-'));
        const quiet = { info() {}, warn() {} };
        let clock = 1e6;
        const realNow = Date.now; Date.now = () => clock;
        // stand 2 s, then a constant pull reaching 100 km/h in `secs`, on to 130, then slow down
        const run = (ls, secs) => {
            for (let t = 0; t <= 2000; t += 100) { clock += 100; ls.feed(clock, 0); ls.idle(clock); }
            const a = 100 / secs;
            for (let t = 50; t <= (130 / a) * 1000; t += 50) { clock += 50; ls.feed(clock, a * t / 1000); }
            for (let v = 130; v >= 90; v -= 5) { clock += 100; ls.feed(clock, v); }
        };
        let ls = new LaunchScore({ dataDir: dir, log: quiet });
        run(ls, 5.0);
        let l = ls.last(clock, false);
        ok(l && Math.abs(l.secs - 5.0) < 0.06 && l.delta === null && l.best && l.label === '0-100', 'launch: first run 0-100 in ~5.0 s, a best (' + JSON.stringify(l) + ')');
        run(ls, 4.8);
        l = ls.last(clock, false);
        ok(l && l.best && l.delta < -0.1 && l.delta > -0.3, 'launch: quicker run, a new best, its difference negative (' + (l && l.delta) + ')');
        run(ls, 5.4);
        l = ls.last(clock, false);
        ok(l && !l.best && l.delta > 0.4, 'launch: slower run, not a best (' + (l && l.delta) + ')');
        const m = ls.last(clock, true);
        ok(m && m.label === '0-60' && m.secs < l.secs, 'launch: the 0-60 mph time too');
        clock += 3100;
        ok(ls.last(clock, false) === null, 'launch: shown for 3 s');
        // the best is kept across a restart, and forgotten on reset
        ls = new LaunchScore({ dataDir: dir, log: quiet });
        ok(Math.abs(ls.bestOf(false) - 4.8) < 0.06, 'launch: best kept in the file (' + ls.bestOf(false) + ')');
        ls.forget();
        ok(ls.bestOf(false) === null && new LaunchScore({ dataDir: dir, log: quiet }).bestOf(false) === null, 'launch: Reset forgets it');
        Date.now = realNow;
    }
    // gear font: Auto is Barlow on Arc and Dial, the squared digits on Ramp (2.0.21); a missing atlas falls back to Ubuntu
    ok(Hud.gearFontOf('auto', 'arc') === 'gear_barlow' && Hud.gearFontOf('auto', 'standard') === 'gear' && Hud.gearFontOf(undefined, 'dial') === 'gear_barlow' && Hud.gearFontOf('auto', 'ramp') === 'square', 'gear font: Auto');
    ok(Hud.gearFontOf('ubuntu', 'ramp') === 'gear' && Hud.gearFontOf('barlow', 'wings') === 'gear_barlow', 'gear font: chosen');
    ok(Hud.optsFrom(settingsOf({ hudStyle: 'ramp' })).gearFont === 'square' && Hud.optsFrom(settingsOf({ hudStyle: 'arc' })).gearFont === 'gear_barlow' && Hud.optsFrom(settingsOf({ hudStyle: 'bogus' })).style === 'standard', 'optsFrom: M styles kept, unknown ones standard');
    ok(Draw.gearFont({ gearFont: 'gear_barlow' }) === 'gear_barlow' && Draw.gearFont({ gearFont: 'no_such_font' }) === 'gear' && Draw.gearFont({}) === 'gear', 'gear font falls back to Ubuntu');
    // Ramp (2.0.21, after a video of the G80's HUD): 8 slanted bars over the flat part, hidden below the count-in,
    // lit left to right (6 yellow, then red), all red at the shift
    {
        const ro = Hud.optsFrom(settingsOf({ hudStyle: 'ramp' }));
        const bar = (rpm, shift, blink) => {
            const cv = new Canvas(Draw.IW, Draw.IH);
            Draw.drawLayer(cv, { d: { rpm: rpm, gear: 3, stage: 'M' }, shift: 6400, redline: 6800, max: 8000, blink: blink !== false,
                cue: { from: 4800, at: 6400, shift: !!shift, limiter: false }, down: 0, peak: 0, chip: null, readouts: [], mode: null, opts: ro }, 'fg');
            // each bar's middle: x from 121 to 372, the last twice as wide; y 11
            const unit = (372 - 121 - 10 - 7 * 3) / 9, out = [];
            for (let i = 0, x = 121; i < 8; i++) { const w = i === 7 ? 2 * unit : unit; const px = Math.round(x + w / 2 + 5), o = (11 * cv.w + px) * 4;
                out.push(cv.d[o + 3] < 128 ? '.' : cv.d[o] > 200 && cv.d[o + 1] < 120 ? 'R' : cv.d[o] > 200 && cv.d[o + 1] > 180 && cv.d[o + 2] < 140 ? 'Y' : '?'); x += w + 3; }
            return out.join('');
        };
        ok(bar(3000) === '........', 'ramp: no bars below the count-in (' + bar(3000) + ')');
        const steps = [4900, 5300, 5700, 6000, 6200, 6400].map((r) => bar(r));
        ok(steps.every((b, i) => i === 0 || b.replace(/./g, '').length >= steps[i - 1].replace(/./g, '').length) && /^Y+.+$/.test(steps[0]),
            'ramp: the bars count in left to right (' + steps.join(' ') + ')');
        ok(bar(6400) === 'YYYYYYRR', 'ramp: 6 yellow then 2 red at the shift point (' + bar(6400) + ')');
        ok(bar(6500, true, true) === 'RRRRRRRR' && bar(6500, true, false) === '........', 'ramp: all red at the shift, flashing (' + bar(6500, true, true) + ' / ' + bar(6500, true, false) + ')');
        const noLights = Object.assign({}, ro, { lights: false }), cv = new Canvas(Draw.IW, Draw.IH);
        Draw.drawLayer(cv, { d: { rpm: 6400, gear: 3, stage: 'M' }, shift: 6400, redline: 6800, max: 8000, blink: true, cue: { from: 4800, at: 6400, shift: false, limiter: false }, down: 0, peak: 0, chip: null, readouts: [], mode: null, opts: noLights }, 'fg');
        let any = 0; for (let y = 2; y < 20; y++) for (let x = 121; x < 372; x++) if (cv.d[(y * cv.w + x) * 4 + 3] > 128) any++;
        ok(any === 0, 'ramp: HUD lights Off hides the bars');
    }
    // Ramp's needle (2.0.35): the band's curve at every rpm, always one piece and visible (2x, round each mark)
    {
        const ro = Object.assign({}, Hud.optsFrom(settingsOf({ hudStyle: 'ramp' })), { lights: false });
        const K = 2, W = Draw.IW * K, H = Draw.IH * K, bad = [];
        const isRed = (d, i) => d[i + 3] > 200 && d[i] > 200 && d[i + 1] < 110 && d[i + 2] < 110;
        for (let mark = 1000; mark <= 6000; mark += 1000) for (let rpm = mark - 120; rpm <= mark + 120; rpm += 8) {
            const cv = new Canvas(W, H);
            // (the redline at the scale's end: no red zone line in the live layer to count)
            Draw.drawLayer(Draw.scaled(cv, K, 0, 0), { d: { rpm: rpm, gear: 3, stage: 'M' }, shift: 6400, redline: 8000, max: 8000, blink: true,
                cue: { from: 9000, at: 9500, shift: false, limiter: false }, down: 0, peak: 0, chip: null, readouts: [], mode: null, opts: ro }, 'fg');
            const red = new Uint8Array(W * H); let first = -1, count = 0;
            for (let i = 0; i < W * H; i++) if (isRed(cv.d, i * 4)) { red[i] = 1; count++; if (first < 0) first = i; }
            if (!count) { bad.push(rpm + ' none'); continue; }
            // pieces: 8-connected, a speck under 2 px (an anti-aliased corner pixel) not counted
            const seen = new Uint8Array(W * H); let blobs = 0;
            for (let i = 0; i < W * H; i++) if (red[i] && !seen[i]) {
                const st = [i]; seen[i] = 1; let got = 0;
                while (st.length) {
                    const p = st.pop(), x = p % W, y = (p / W) | 0; got++;
                    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy, k = ny * W + nx; if (nx >= 0 && nx < W && ny >= 0 && ny < H && red[k] && !seen[k]) { seen[k] = 1; st.push(k); } }
                }
                if (got >= 2) blobs++;
            }
            if (blobs !== 1) bad.push(rpm + (blobs ? ' ' + blobs + ' pieces' : ' none'));
        }
        ok(bad.length === 0, 'ramp: the needle is one visible piece either side of every mark (wrong at: ' + bad.slice(0, 8).join(', ') + ')');
    }
    // 2.0.39 (issue #91 feedback): the HUD looks page's preview is drawn on the screen's recorder, which had no fill(),
    // so Ramp's rail and band came out black. Recorded and played back (the PNG fallback) it matches the glass, and
    // the gear's foot is level with the 0's in every gear font, the line and the readout under it
    {
        const R = require(path.join(ROOT, 'kit', 'runtime', 'record'));
        const K = 2, W = Draw.IW * K, H = Draw.IH * K;
        const frame = (font) => ({ d: { rpm: 5200, gear: 1, stage: 'M' }, shift: 6400, redline: 6800, max: 8000, blink: true,
            cue: { from: 4800, at: 6400, shift: false, limiter: false }, down: 0, peak: 0, chip: null, readouts: [{ label: 'km/h', value: '42', tone: 'text' }], mode: 'M',
            opts: Hud.optsFrom(settingsOf({ hudStyle: 'ramp', hudGearFont: font })) });
        const rec = new R.Recorder(W, H), a = new Canvas(W, H), b = new Canvas(W, H);
        Draw.drawLayer(Draw.scaled(rec, K, 0, 0), frame('auto')); R.play(rec.words(), a);
        Draw.drawLayer(Draw.scaled(b, K, 0, 0), frame('auto'));
        let diff = 0, lit = 0;
        for (let i = 0; i < a.d.length; i++) diff = Math.max(diff, Math.abs(a.d[i] - b.d[i]));
        for (let y = 45 * K; y < 60 * K; y++) for (let x = 250 * K; x < 300 * K; x++) if (a.d[(y * W + x) * 4 + 3] > 128) lit++;
        ok(diff <= 2 && lit > 100, 'ramp preview: the recorder draws the rail and band as the glass does (max diff ' + diff + ', rail px ' + lit + ')');
        ok(R.stripTris && R.triangulate([[0, 0], [10, 0], [10, 10], [5, 3], [0, 10]]).length === 3, 'recorder: a concave polygon cut into 3 triangles');
        // the lowest lit row in a column range of one layer drawn at 1x
        const foot = (font, x0, x1, y0, y1) => {
            const cv = new Canvas(Draw.IW, Draw.IH); Draw.drawLayer(cv, frame(font));
            let low = -1; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (cv.d[(y * cv.w + x) * 4 + 3] > 128) low = y;
            return low;
        };
        // the line only parts the gear from a readout: Gear off, or nothing under the gear, leaves no line
        const lineAt = (gear, ro) => {
            const fr = frame('auto'); fr.opts = Object.assign({}, fr.opts, { gear: gear }); fr.readouts = ro;
            const cv = new Canvas(Draw.IW, Draw.IH); Draw.drawLayer(cv, fr);
            let n = 0; for (let x = 66; x < 92; x++) if (cv.d[(95 * cv.w + x) * 4 + 3] > 128) n++;
            return n;
        };
        const kmh = [{ label: 'km/h', value: '42', tone: 'text' }];
        ok(lineAt(true, kmh) > 20 && lineAt(false, kmh) === 0 && lineAt(true, []) === 0,
            'ramp: the line under the gear only with a gear and a readout (' + [lineAt(true, kmh), lineAt(false, kmh), lineAt(true, [])].join(' / ') + ')');
        const zero = foot('auto', 30, 46, 70, 100);
        ['auto', 'ubuntu', 'barlow'].forEach((font) => {
            const g = foot(font, 100, 126, 50, 94), line = foot(font, 70, 90, 91, 100);
            ok(Math.abs(g - zero) <= 1 && line - g >= 3, 'ramp: gear in ' + font + ' ends level with the 0 (' + g + ' / ' + zero + '), clear of the line (' + line + ')');
        });
    }
    // placement and the windshield's window
    const at = (o) => Hud.placeOf(settingsOf(o));
    ok(JSON.stringify(at({})) === JSON.stringify({ x: 200, y: 140, w: 400, h: 130 }) && Object.keys(Hud.outsideGlass(at({}))).length === 0, 'place: default fully on the glass');
    ok(Hud.outsideGlass(at({ hudSize: 140 })).right === 75 && Hud.outsideGlass(at({ hudY: -60 })).top === 20, 'place: off the glass, per side');
    // 2.0.27: smaller, further right and further down (a small tach in the glass's bottom right corner)
    ok(JSON.stringify(at({ hudSize: 40, hudX: 280, hudY: 220 })) === JSON.stringify({ x: 600, y: 360, w: 160, h: 52 }) && at({ hudSize: 30, hudX: 400, hudY: 400 }).w === 160 && at({ hudSize: 30, hudX: 400, hudY: 400 }).x === 600,
        'place: down to 40 %, right to +280, down to +220 (and no further)');
    // Minimal's dots can go up over BMW's own ramp (2026-11-10, an X3 M40i): Up reaches -120, and the empty top of its
    // picture isn't counted as off the glass
    // #325: bigger (up to 200 %: the scene's whole width) and higher (-140: the scene's top)
    ok(at({ hudSize: 200 }).w === 800 && at({ hudSize: 200 }).x === 0 && at({ hudSize: 250 }).w === 800 && at({ hudY: -140 }).y === 0 && at({ hudY: -200 }).y === 0
        && declared.hudSize.steps.slice(-1)[0] === 200 && declared.hudY.steps[0] === -140, 'place: up to 200 % and -140 (' + JSON.stringify(at({ hudSize: 200, hudY: -140 })) + ')');
    ok(at({ hudY: -120 }).y === 20 && Hud.outsideGlass(at({ hudY: -60 }), 'minimal').top === 11 && Hud.outsideGlass(at({ hudY: -40 }), 'minimal').top === undefined, 'place: Minimal up to -120, only its empty top (above the D / S / M letter) not counted off the glass');
    // reaction time: a slow climb takes the lead as asked; a fast one only the 800 rpm it really had
    ok(Hud.reactionMs({ rate: 1000, target: 6000, lead: 300 }, 6000) === 300, 'reaction: on time at 1000 rpm/s');
    ok(Hud.reactionMs({ rate: 4000, target: 6000, lead: 300 }, 6000) === 200 && Hud.reactionMs({ rate: 4000, target: 6000, lead: 300 }, 6200) === 250, 'reaction: capped lead on a fast climb');
    ok(Hud.reactionMs({ rate: 4000, target: 6000, lead: 300 }, 5000) === 0 && Hud.reactionMs({ rate: 500, target: 6000, lead: 300 }, 6500) === 600, 'reaction: clamped 0..600');
    // the test pattern at another size: the tach is blended over it (dim parts stay dim, empty stays empty)
    const cv = new Canvas(600, 300), bgc = [40, 40, 40, 255];
    cv.clear(bgc);
    Draw.drawLayer(Draw.scaled(cv, 1.2, 10, 10), frame(Object.assign({}, optsDefault, { dim: true }), { d: { rpm: 3000, gear: 3 }, chip: null, readouts: [], peak: 0, down: 0, cue: { from: 4400, at: 6200, shift: false, limiter: false } }));
    const px = (x, y) => Array.from(cv.d.slice((y * 600 + x) * 4, (y * 600 + x) * 4 + 4));
    const dim = px(10 + Math.round(390 * 1.2), 10 + Math.round(9 * 1.2)), empty = px(10 + Math.round(120 * 1.2), 10 + Math.round(110 * 1.2));
    ok(JSON.stringify(empty) === JSON.stringify(bgc) && dim[0] < 120 && dim[1] < 120 && dim[3] === 255 && (dim[0] !== 40 || dim[1] !== 40), 'test pattern: scaled tach blends (dim ' + dim + ', empty ' + empty + ')');
    // the gearbox: a temperature the gearbox stopped giving is not served as fresh
    const GearboxTemp = require(path.join(APP, 'gearbox'));
    const g = new GearboxTemp({ log: { info() {}, warn() {} } }), replies = [70, null, null];
    g.rd = { value: () => Promise.resolve(replies.length ? replies.shift() : null), raws: {}, key: () => '', pick: {} };
    const realNow = Date.now; let now = 1e6; Date.now = () => now;
    const poll = () => { g.busy = false; g._poll(); return new Promise((res) => setImmediate(res)); };
    poll().then(() => { ok(g.value() === 70, 'gearbox: a fresh reading is served');
        now += 15000; return poll(); }).then(() => { now += 6000; return poll(); }).then(() => {
        ok(g.value() !== 70, 'gearbox: 21 s after its last reading (two failed polls since) the old 70 is not served');
        Date.now = realNow;
        return electricalChecks();
    }).then(() => {
        console.log(tally.fails ? tally.fails + ' of ' + tally.checks + ' Redline HUD checks failed' : 'Redline HUD checks passed (' + tally.checks + ').');
        process.exit(tally.fails ? 1 : 0);
    }).catch((e) => { console.log('FAIL electrical checks threw: ' + (e && e.stack || e)); process.exit(1); });
}

/* ---------- 2.0: the electrical readouts (12 V on every car, the hybrid battery only on a hybrid) ---------- */
// x as electrical.js gives it on a plug-in hybrid
const EX = { soc12: 82, v12: 14.23, hvSoc: 64.4, hvKw: -18.4, hvTemp: 27, hvVolt: 352.4 };
const ALL_ON = { hudShowRpm: false, hudBoost: false, hudShowOil: false, hudShowWater: false, hudShowGearbox: false, hudShowLimit: false,
    hudShowBattSoc: true, hudShowBattVolt: true, hudShowHvSoc: true, hudShowHvPower: true, hudShowHvTemp: true, hudShowHvVolt: true };
const labels = (items) => items.map((r) => r.label).join(',');
{
    // off by default, on every car
    ['soc12', 'volt12', 'hvSoc', 'hvPower', 'hvTemp', 'hvVolt'].forEach((k) => ok(optsDefault[k] === false, 'defaults: ' + k + ' readout is off'));
    // a petrol / diesel car: every switch on, hybrid values even arriving - only the 12 V shows
    const petrol = Hud.optsFrom(settingsOf(ALL_ON));
    ok(!petrol.hvSoc && !petrol.hvPower && !petrol.hvTemp && !petrol.hvVolt && petrol.soc12 && petrol.volt12, 'petrol car: hybrid switches stay off without hudHybridSeen');
    const it = Hud.electricalItems(petrol, EX);
    ok(labels(it) === '12V CHARGE,12V', 'petrol car: only the 12 V readouts (' + labels(it) + ')');
    ok(labels(Hud.readoutsFor({ rpm: 3000 }, null, null, { rpm: 6000, cold: false }, petrol, EX)) === '12V CHARGE,12V', 'petrol car: readouts row has no hybrid item');
    ok(Hud.electricalWants(petrol).hv === false && Hud.electricalWants(petrol).v12 === true, 'petrol car: no hybrid battery reads asked for');
    // a hybrid: every one, in order, formatted
    const hy = Hud.optsFrom(settingsOf(Object.assign({ hudHybridSeen: true }, ALL_ON)));
    const all = Hud.electricalItems(hy, EX);
    ok(labels(all) === '12V CHARGE,12V,HV CHARGE,HV KW,HV TEMP,HV VOLTS', 'hybrid: every electrical readout in order (' + labels(all) + ')');
    ok(all.map((r) => r.value).join(' ') === '82% 14.2 64% -18 27° 352', 'hybrid: values (' + all.map((r) => r.value).join(' ') + ')');
    ok(Hud.electricalItems(hy, Object.assign({}, EX, { hvKw: 41.6 }))[3].value === '+42', 'hybrid: power while driving shows +');
    ok(Hud.electricalItems(Object.assign({}, hy, { fahrenheit: true }), EX)[4].value === '81°', 'hybrid: battery temperature in °F');
    ok(Hud.readoutsFor({ rpm: 3000 }, null, null, { rpm: 6000, cold: false }, hy, EX).length === Hud.MAX_READOUTS, 'hybrid: the row still holds four');
    ok(Hud.electricalWants(hy).hv === true, 'hybrid: power / charge readouts ask for the battery unit');
    // no data, no readout (a hybrid that doesn't send them, or a stale value)
    ok(Hud.electricalItems(hy, {}).length === 0, 'no data: no electrical readout');
    // tones: a weak 12 V battery is yellow, then red; overcharging red; a cold pack blue
    const tone = (x, i) => Hud.electricalItems(hy, Object.assign({}, EX, x))[i].tone;
    ok(tone({ soc12: 55 }, 0) === 'warm' && tone({ soc12: 30 }, 0) === 'hot' && tone({}, 0) === 'text', '12 V charge tones');
    ok(tone({ v12: 11.9 }, 1) === 'warm' && tone({ v12: 11.2 }, 1) === 'hot' && tone({ v12: 15.4 }, 1) === 'hot' && tone({ v12: 12.5 }, 1) === 'text', '12 V voltage tones');
    ok(tone({ hvTemp: 2 }, 4) === 'cold' && tone({ hvTemp: 50 }, 4) === 'hot', 'HV temperature tones');
    // Comfort's "lights only" clears them; they are profile keys like the other readouts
    ok(Hud.electricalItems(Hud.calmOpts(hy), EX).length === 0, 'calmOpts: no electrical readouts');
    ['hudShowBattSoc', 'hudShowBattVolt', 'hudShowHvSoc', 'hudShowHvPower', 'hudShowHvTemp', 'hudShowHvVolt'].forEach((k) => ok(Hud.PROFILE_KEYS.indexOf(k) >= 0, k + ' is a profile key'));
    // Settings: the hybrid rows only once the car has a hybrid battery; hudHybridSeen itself never shows
    spec.settings.filter((s) => /^hudShowHv/.test(s.key)).forEach((s) => ok(s.when && s.when.hudHybridSeen && s.when.hudHybridSeen[0] === true && s.default === false, s.key + ' shows only on a hybrid, off by default'));
    ok(declared.hudHybridSeen && declared.hudHybridSeen.hidden === true && declared.hudHybridSeen.default === false, 'hudHybridSeen is hidden and false by default');
    // every new signal interface is optional (a unit without it still installs Redline)
    ['de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'de.bmw.infotainment.lsc.LSCDataSink'].forEach((i) => ok(spec.signals[i] && spec.signals[i]._optional, i + ' is _optional'));
    // the electric share isn't shown until its scale is known (eDrive doesn't show it either): only logged raw
    // (powerlog.js) so a drive can settle it, on an optional interface
    const kombi = spec.signals['de.bmw.infotainment.KombiIF'];
    ok(kombi && kombi._optional && Object.keys(kombi).filter((k) => k[0] !== '_').join() === 'statusDisplayElectricalPowerDistribution,statusRangeTankStatus', 'KombiIF: the power distribution and the range only, optional');
    ok(!declared.hudShowEShare && !/eShare|ELECTRIC'|PowerDistribution/.test(fs.readFileSync(path.join(APP, 'hud.js'), 'utf8')), 'no electric-share readout');
    // the recovery / power bar: hybrids only; fuel use on any car (2026-11-10)
    {
        const st = (o) => settingsOf(o);
        const pet = Hud.optsFrom(st({ hudShowHvBar: true })), hyb = Hud.optsFrom(st({ hudShowHvBar: true, hudHybridSeen: true }));
        ok(!pet.hvBar && hyb.hvBar, 'power bar: never on a petrol / diesel car, on a hybrid when switched on');
        ok(Hud.electricalWants(hyb).hvKw && Hud.electricalWants(hyb).hv && !Hud.electricalWants(pet).hvKw, 'power bar: the HV kW read only when it shows');
        const bar = Hud.electricalItems(hyb, { hvKw: -18.4 }).filter((i) => i.bar)[0];
        ok(bar && bar.label === 'POWER' && bar.value === '-18' && bar.bar.v === -18.4 && bar.bar.lo < 0 && bar.bar.hi > 0 && bar.wide, 'power bar item: signed kW, regen below zero');
        ok(Hud.electricalItems(Hud.calmOpts(hyb), { hvKw: 10 }).length === 0, 'calmOpts: no power bar');
        const fo = Object.assign({}, Hud.optsFrom(st({ hudShowFuel: true, hudFuelUnit: 'mpguk' })));
        const fr = Hud.readoutsFor({}, null, null, null, fo, { fuelLph: 9.6, kmh: 80 }).filter((i) => i.label === 'MPG')[0];
        ok(fr && fr.value === String(Math.round(282.481 / 12)), 'fuel readout: 9.6 l/h at 80 km/h = 12 l/100 km = 24 mpg (' + (fr && fr.value) + ')');
        ok(Hud.readoutsFor({}, null, null, null, fo, { fuelLph: null, kmh: 80 }).every((i) => !/MPG|L\//.test(i.label)), 'fuel readout: none without a fuel rate');
        ok(!Hud.calmOpts(fo).fuel, 'calmOpts: no fuel readout');
        // the ramp draws the power bar under its band: it takes no place in the list of four
        const four = Object.assign({}, Hud.optsFrom(st({ hudShowHvBar: true, hudHybridSeen: true, hudShowTorque: true, hudTempsMode: 'always' })));
        const row = (style) => Hud.readoutsFor({ rpm: 3000, oil: 95, coolant: 90 }, 80, 1.1, null, Object.assign({}, four, { style: style }), { torque: 200, hvKw: -9 });
        ok(['ramp', 'arc', 'dial', 'standard', 'vector', 'digital', 'vfd'].every((st) => row(st).length === 5 && row(st).some((i) => i.bar)) && row('wings').length === 4, 'the power bar along the gauge, on top of four readouts (Split wings: no meter, it counts as one)');
        ['hudShowFuel', 'hudShowHvBar'].forEach((k) => ok(Hud.PROFILE_KEYS.indexOf(k) >= 0, k + ' is a profile key'));
    }
    ok(spec.signals['de.bmw.infotainment.vehicle.CDS'].statusBattery2 === 'rs', 'CDS.statusBattery2 subscribed');
    // the HUD looks page: hybrid switches only behind electrical.hybrid()
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    const el = main.slice(main.indexOf("studio.readouts === 'electric'"), main.indexOf("} else if (studio.panel === 'readouts') {"));
    ok(/if \(electrical\.hybrid\(\)\)/.test(el) && el.indexOf('hudShowHvSoc') > el.indexOf('electrical.hybrid()'), 'HUD looks: hybrid switches only on a hybrid');
}

/* ---------- 2.0.1: tyres (Redline's own reading; the readout; the tyre widget in the directions' corner) ---------- */
{
    const Tyres = require(path.join(APP, 'tyres'));
    const HudTyres = require(path.join(APP, 'hud-tyres'));
    // our own code: nothing of Car Vitals is required or read
    ['tyres.js', 'hud-tyres.js', 'hud.js', 'hud-draw.js', 'main.js'].forEach((f) => {
        const src = fs.readFileSync(path.join(APP, f), 'utf8');
        ok(!/require\([^)]*car_vitals|readFileSync\([^)]*car_vitals|car_vitals\/data|\.\.\/car_vitals/.test(src), f + ': nothing loaded or read from Car Vitals');
    });
    ok(spec.signals['de.bmw.infotainment.vehicle.TPMS'] && spec.signals['de.bmw.infotainment.vehicle.TPMS']._optional && spec.signals['de.bmw.infotainment.vehicle.Vehicle']._optional, 'TPMS and Vehicle signals are _optional');
    ['statusTyrePressure', 'statusTargetTyrePressure', 'statusTyreTemperature'].forEach((k) => ok(spec.signals['de.bmw.infotainment.vehicle.TPMS'][k] === 'rs', 'TPMS.' + k + ' subscribed'));

    // decoding: 0.1 x raw in the car's unit; the unit told from the value until the car says
    const t = new Tyres();
    ok(Math.abs(t.pressure(23, [0.5, 6]) - 2.3) < 1e-9, 'pressure: raw 23 = 2.3 bar');
    ok(Math.abs(t.pressure(2500, [0.5, 6]) - 2.5) < 1e-9, 'pressure: raw 2500 = 250 kPa = 2.5 bar');
    ok(t.pressure(65532, [0.5, 6]) === null && t.pressure(65535, [0.5, 6]) === null && t.pressure(undefined, [0.5, 6]) === null, 'pressure: 65532 and up = none');
    ok(t.temperature(99) === 59 && t.temperature(65535) === null, 'temperature: degrees + 40, 65535 = none');
    const p = new Tyres();
    ok(Math.abs(p.pressure(360, [0.5, 6]) - 36 / 14.5038) < 1e-9 && p.units.psiSeen, 'pressure: raw 360 = 36 psi (and so Fahrenheit)');
    ok(Math.abs(p.temperature(140) - (100 - 32) * 5 / 9) < 1e-9, 'temperature: a psi car sends °F (100 °F = 37.8 °C)');
    const u = new Tyres();
    u.handlers()['de.bmw.infotainment.vehicle.Vehicle'].statusNewCurrentUnitsStatusExt({ unitOfMeasurementAirPressure: 2, unitOfMeasurementTemperature: 1 });
    ok(u.units.press === 'KPA' && u.units.temp === 'C', 'the car\'s units read (kPa, °C)');
    ok(u.pressure(25, [0.5, 6]) === null && Math.abs(u.pressure(2500, [0.5, 6]) - 2.5) < 1e-9, 'the car\'s unit wins over the guess: on a kPa car raw 25 (2.5 kPa) is no tyre pressure, 2500 is 2.5 bar');
    // the handlers fill value(); nothing sent: null; never throw
    const h = new Tyres(), H = h.handlers()['de.bmw.infotainment.vehicle.TPMS'];
    ok(h.value() === null, 'nothing sent: no tyres');
    H.statusTyrePressure({ actualValuePressureTyreFLH: 24, actualValuePressureTyreFRH: 24, actualValuePressureTyreRLH: 25, actualValuePressureTyreRRH: 21 });
    H.statusTargetTyrePressure({ targetPressureTyreFLH: 25, targetPressureTyreFRH: 25, targetPressureTyreRLH: 27, targetPressureTyreRRH: 27 });
    H.statusTyreTemperature({ actualValueTemperatureTyreFLH: 99, actualValueTemperatureTyreFRH: 101, actualValueTemperatureTyreRLH: 109, actualValueTemperatureTyreRRH: 65535 });
    const v = h.value();
    ok(v && Math.abs(v.p.RR - 2.1) < 1e-9 && Math.abs(v.tgt.RL - 2.7) < 1e-9 && v.t.FL === 59 && v.t.RR === null, 'handlers: pressures, targets, temperatures per corner (' + JSON.stringify(v) + ')');
    let threw = false;
    try { H.statusTyrePressure(null); H.statusTyrePressure({}); H.statusTyreTemperature('x'); h.handlers()['de.bmw.infotainment.vehicle.Vehicle'].statusNewCurrentUnitsStatusExt(undefined); } catch (e) { threw = true; }
    ok(!threw, 'tyres: handlers never throw');

    // colours against the target (Car Vitals' bands): red under 85 %, orange under 93 % or over 115 %, else green
    ok(Tyres.toneOf(2.1, 2.7) === 'hot' && Tyres.toneOf(2.5, 2.7) === 'warm' && Tyres.toneOf(2.4, 2.5) === 'low' && Tyres.toneOf(3.0, 2.5) === 'warm' && Tyres.toneOf(2.4, null) === 'text' && Tyres.toneOf(null, 2.5) === null, 'tyre colours');
    ok(Tyres.fmtP(2.48, 'bar') === '2.5' && Tyres.fmtP(2.48, 'psi') === '36' && Tyres.fmtP(2.48, 'kpa') === '248' && Tyres.fmtP(null, 'bar') === '--', 'pressure units: bar, psi, kPa');

    // the readout: the worst tyre for label-and-value layouts, the four for the 2x2 block
    const r = Tyres.readout(v, 'bar');
    ok(r.label === 'TYRE RR' && r.value === '2.1' && r.tone === 'hot' && r.block === 'TYRES', 'readout: the worst tyre, red (' + JSON.stringify(r) + ')');
    ok(r.tyres.map((c) => c.join(' ')).join(',') === '2.4 low,2.4 low,2.5 warm,2.1 hot', 'readout: four cells FL FR RL RR with their colours');
    const fine = Tyres.readout({ p: { FL: 2.5, FR: 2.5, RL: 2.7, RR: 2.7 }, tgt: { FL: 2.5, FR: 2.5, RL: 2.7, RR: 2.7 }, t: {} }, 'psi');
    ok(fine.tone === 'text' && fine.value === '36', 'readout: all fine is a plain readout (gives way like one), in psi');
    ok(Tyres.readout(null, 'bar') === null, 'readout: none without tyres');
    ok(Tyres.lowCorners(v).join() === 'RR' && Tyres.lowCorners(null).length === 0, 'low corners: the red ones');
    const oT = Hud.optsFrom(settingsOf({ hudShowTyres: true, hudShowRpm: false, hudBoost: false }));
    ok(oT.tyres === true && oT.tyreUnit === 'bar' && optsDefault.tyres === false, 'options: Tyres readout off by default, in bar');
    ok(Hud.readoutsFor({ rpm: 3000, oil: 95, coolant: 90 }, null, null, { rpm: 6000, cold: false }, oT, { tyres: v }).some((x) => x.block === 'TYRES'), 'readouts row: the Tyres readout');
    ok(!Hud.readoutsFor({ rpm: 3000 }, null, null, { rpm: 6000, cold: false }, Hud.calmOpts(oT), { tyres: v }).some((x) => x.block), 'calmOpts: no Tyres readout');
    ok(Hud.PROFILE_KEYS.indexOf('hudShowTyres') >= 0 && Hud.PROFILE_KEYS.indexOf('hudTyreWidget') < 0, 'the Tyres readout is per profile; the widget, like the directions, is not');
    ok(!spec.settings.find((s) => s.key === 'hudStyle').options.some((o2) => o2[0] === 'tyres'), 'tyres are no HUD layout (the widget is in the directions corner)');
    // a car that sends no tyres never sees them: every tyre setting listed only once tyres came, the flag hidden
    ['hudShowTyres', 'hudTyreWidget', 'hudTyreCar', 'hudTyreTarget', 'hudTyreTemp', 'hudTyreUnit'].forEach((k) => ok(declared[k] && declared[k].when && declared[k].when.hudTyresSeen && declared[k].when.hudTyresSeen[0] === true, k + ' listed only once the car has sent tyres'));
    ok(declared.hudTyresSeen && declared.hudTyresSeen.hidden === true && declared.hudTyresSeen.default === false && !declared.hudTyreAlert, 'hudTyresSeen hidden, false by default; no separate tyre alert');
    const sv = {}, st = new Tyres(null, { get: (k) => sv[k], set: (k, x) => { sv[k] = x; } });
    st.handlers()['de.bmw.infotainment.vehicle.TPMS'].statusTyreTemperature({ actualValueTemperatureTyreFLH: 99 });
    ok(!st.seen(), 'a temperature alone: tyres not taken as sent');
    st.handlers()['de.bmw.infotainment.vehicle.TPMS'].statusTyrePressure({ actualValuePressureTyreFLH: 65535, actualValuePressureTyreFRH: 24 });
    ok(st.seen() && sv.hudTyresSeen === true, 'the first real pressure: hudTyresSeen set');
    // the HUD looks page: the TYRES tab and the Tyres readout switch only with tyres
    const mainSrc = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    ok(/tyres\.seen\(\) \? \[\['tyres', 'Tyres'\]\]/.test(mainSrc) && /tyres\.seen\(\) \? \[\['Tyres', o\.tyres/.test(mainSrc), 'HUD looks: TYRES tab and Tyres switch only once tyres came');
    ok(/tyres\.seen\(\) \? 'Tyre sensors' : 'No tyre sensors'/.test(mainSrc) && /electrical\.hybrid\(\) \? ' hybrid' : ' car'/.test(mainSrc), 'Learned page: the car (Petrol car, Diesel hybrid ...) and whether it has tyre sensors');

    // the widget (200 x 76, the directions' size): every part on and off, every unit, Normal and Clearer, °C and °F
    const W0 = HudTyres.widgetOf(settingsOf({})), WW = HudTyres.TW, WH = HudTyres.TH;
    ok(WW === 200 && WH === 76, 'the widget is the size of the directions');
    ok(W0.show === 'low' && W0.car && !W0.target && W0.temp && W0.unit === 'bar', 'widget defaults: when a tyre is low, the car and temperatures, no target, bar');
    const widget = (w, ty, pal) => { const cv = new Canvas(WW, WH); HudTyres.drawWidget(cv, ty, w, pal || 'colour'); return cv; };
    const litW = (cv, x0, y0, x1, y1) => { let n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (cv.d[(y * WW + x) * 4 + 3]) n++; return n; };
    [false, true].forEach((car) => [false, true].forEach((tg) => [false, true].forEach((tp) => ['bar', 'psi', 'kpa'].forEach((un) => [false, true].forEach((cl) => {
        const w = Object.assign({}, W0, { car: car, target: tg, temp: tp, unit: un, clear: cl, fahrenheit: un === 'psi' });
        const tag = 'widget ' + [car ? 'car' : '', tg ? 'target' : '', tp ? 'temp' : '', un, cl ? 'clearer' : 'normal'].filter(Boolean).join('/');
        let cv;
        try { cv = widget(w, v); } catch (e) { ok(false, tag + ' threw: ' + e.message); return; }
        const m = HudTyres.layoutOf(cv, v, w).cx;
        ok(litW(cv, 0, 0, m - 10, 38) > 60 && litW(cv, m + 10, 0, 200, 38) > 60 && litW(cv, 0, 38, m - 10, 76) > 60 && litW(cv, m + 10, 38, 200, 76) > 60, tag + ': a pressure at each corner');
        // in the corner: right of the middle, lined up with the directions (their right edge RIGHT_IN in), never past it
        let lastX = -1; for (let x = WW - 1; x >= 0 && lastX < 0; x--) if (litW(cv, x, 0, x + 1, 76) > 0) lastX = x;
        // (too wide to move, as with targets or kPa: it stays in the middle and fills the box)
        ok(m >= 100 && lastX < WW && (m === 100 || lastX <= WW - HudTyres.RIGHT_IN + 1), tag + ': in the right part of the box (middle ' + m + ', right edge ' + lastX + ')');
        ok(litW(cv, 0, 0, 1, 76) === 0 && litW(cv, 199, 0, 200, 76) === 0, tag + ': nothing runs off the sides');
    })))));
    // each part shows: switching it off changes the picture
    const wb = (o) => Buffer.from(widget(Object.assign({}, W0, o), v).d), base0 = wb({});
    [['car', false], ['target', true], ['temp', false], ['unit', 'psi'], ['clear', true], ['fahrenheit', true]].forEach((c) => ok(Buffer.compare(wb({ [c[0]]: c[1] }), base0) !== 0, 'widget: ' + c[0] + ' changes it'));
    ok(Buffer.compare(Buffer.from(widget(W0, v, 'amber').d), base0) !== 0, 'widget: the HUD colours apply');
    ok(litW(widget(W0, null), 0, 0, WW, WH) === 0, 'widget: nothing drawn without tyres');
    // when it shows: low (default) only while a tyre is red, always, off never; never without data
    const fineT = { p: { FL: 2.5, FR: 2.5, RL: 2.7, RR: 2.7 }, tgt: { FL: 2.5, FR: 2.5, RL: 2.7, RR: 2.7 }, t: {} };
    ok(!HudTyres.widgetShows(W0, fineT) && HudTyres.widgetShows(W0, v), 'widget "when low": not with fine tyres, yes with a red one');
    ok(HudTyres.widgetShows(Object.assign({}, W0, { show: 'always' }), fineT) && !HudTyres.widgetShows(Object.assign({}, W0, { show: 'off' }), v) && !HudTyres.widgetShows(Object.assign({}, W0, { show: 'always' }), null), 'widget always / off / no data');
    ok(HudTyres.widgetKey(v, W0, 'colour') !== HudTyres.widgetKey(v, Object.assign({}, W0, { temp: false }), 'colour') && HudTyres.widgetKey(v, W0, 'colour') !== HudTyres.widgetKey(fineT, W0, 'colour'), 'widget key: follows the numbers and the parts');
    // the HUD looks preview draws it through the scaled surface
    let scaledOk = true;
    try { const big = new Canvas(700, 260); HudTyres.drawWidget(Draw.scaled(big, 3, 20, 10), v, W0, 'colour'); } catch (e) { scaledOk = false; }
    ok(scaledOk, 'widget: drawn three times its size for the HUD looks page');
    // the 2x2 block: four readouts across the row, its numbers inside their column (Normal and Clearer)
    const item = Tyres.readout(v, 'kpa'), row = [{ label: 'RPM', value: '3000', tone: 'text' }, { label: 'BOOST', value: '1.2', tone: 'text' }, item, { label: 'OIL', value: '95°', tone: 'text' }];
    [false, true].forEach((cl) => ['standard', 'digital', 'vector', 'arc', 'ramp', 'dial'].forEach((st) => {
        const o = Object.assign({}, optsDefault, { style: st, clearLabels: cl });
        try { const cv = new Canvas(Draw.IW, Draw.IH); Draw.drawLayer(cv, frame(o, { readouts: row, chip: null }), 'both'); } catch (e) { ok(false, st + ' with the Tyres readout threw: ' + e.message); }
    }));
    const colw = (Draw.IW - Draw.TEMP_X) / 4, cv0 = new Canvas(10, 10);
    ok(Tyres.CORNERS.every((c, j) => cv0.textWidth(item.tyres[j][0], 17, { font: 'bold' }) <= colw / 2 - 2), '2x2 block: kPa values fit half a column (' + Math.round(colw / 2) + ' px)');
    // a rear tyre's change redraws the block (standard)
    const pic = (cells) => { const cv = new Canvas(Draw.IW, Draw.IH); Draw.drawLayer(cv, frame(Object.assign({}, optsDefault, { style: 'standard' }), { readouts: [Object.assign({}, item, { tyres: cells })], chip: null }), 'fg'); return Buffer.from(cv.d); };
    ok(Buffer.compare(pic(item.tyres), pic(item.tyres.slice(0, 3).concat([['199', 'hot']]))) !== 0, '2x2 block: each tyre\'s number is drawn');
    ok(HudTyres.tempTone(10) === 'cold' && HudTyres.tempTone(95) === 'warm' && HudTyres.tempTone(110) === 'hot' && HudTyres.tempTone(60) === 'text', 'tyre temperature colours');
    // warm-up: blue cold, green warm; the widget's "Warming up" keeps it up until all four are warm
    ok(HudTyres.warmth(HudTyres.COLD_C - 5) === 0 && HudTyres.warmth(HudTyres.WARM_C + 5) === 1 && HudTyres.warmth(30) > 0 && HudTyres.warmth(30) < 1 && HudTyres.warmth(null) === null, 'warm-up: 0 cold, 1 warm, between in between');
    const warmT = (c) => ({ p: fineT.p, tgt: fineT.tgt, t: { FL: c, FR: 60, RL: 60, RR: 60 } }), WW0 = Object.assign({}, W0, { show: 'warm' });
    ok(HudTyres.widgetShows(WW0, warmT(25)) && !HudTyres.widgetShows(WW0, warmT(50)) && HudTyres.widgetShows(WW0, v) === HudTyres.widgetShows(W0, v), 'widget "warming up": while a tyre is cold, gone once all are warm, and still when one is low');
    ok(!HudTyres.widgetShows(W0, warmT(25)) && !HudTyres.widgetShows(WW0, fineT), 'widget "when low" ignores cold tyres; no temperatures: not warming up');
    ok(HudTyres.widgetOf(settingsOf({ hudTyreWidget: 'warm' })).show === 'warm', 'the "warm" setting is read');
    // a cold front-left tyre is drawn blue, a warm one green (the tyre in the car, left of the body)
    const tyreCol = (c) => { const ty = warmT(c), cv = widget(W0, ty), m = HudTyres.layoutOf(cv, ty, W0).cx, i = ((6 + 8) * WW + (m - 13 - 2 - 3)) * 4; return [cv.d[i], cv.d[i + 1], cv.d[i + 2]]; };
    const cold = tyreCol(10), warm = tyreCol(50);
    ok(cold[2] > cold[1] && warm[1] > warm[2] && warm[1] > warm[0], 'warm-up: the cold tyre blue (' + cold + '), the warm one green (' + warm + ')');
    // the tyre widget redraws when a temperature as drawn changes, also in °F
    { const ty = (t) => ({ p: { FL: 2.5, FR: 2.5, RL: 2.5, RR: 2.5 }, tgt: { FL: 2.5, FR: 2.5, RL: 2.5, RR: 2.5 }, t: { FL: t, FR: 40, RL: 40, RR: 40 } }), wF = Object.assign({}, HudTyres.widgetOf(settingsOf({})), { fahrenheit: true });
      ok(HudTyres.widgetKey(ty(36.6), wF, 'colour') !== HudTyres.widgetKey(ty(37.4), wF, 'colour'), 'tyre widget key: 98 and 99 °F differ (both 37 °C)'); }
    // the demo drive has tyres for the previews
    ok(Hud.demoAt(0).tyres && Tyres.lowCorners(Hud.demoAt(0).tyres).join() === 'RR', 'demo: tyres, the rear right low');
}

function electricalChecks() {
    const Electrical = require(path.join(APP, 'electrical'));
    const { DidReader } = require(path.join(ROOT, 'kit', 'runtime', 'dids'));
    const edrive = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'edrive', 'app.json'), 'utf8')).config.battery;
    // the same reads as eDrive (its config.battery): 12 V candidates in order, the HV charge, voltage and current
    const same = (a, b, keys) => keys.every((k) => (a[k] == null ? null : a[k]) === (b[k] == null ? null : b[k]));
    const ecuOf = (c) => (c.ecu == null ? edrive.ecu : c.ecu);
    ok(Electrical.V12.length === edrive.v12.length && Electrical.V12.every((c, i) => c.ecu === ecuOf(edrive.v12[i]) && same(c, edrive.v12[i], ['did', 'obd', 'bytes', 'factor', 'offset', 'min', 'max']) && (c.at || 0) === (edrive.v12[i].at || 0)),
        'electrical: 12 V candidates are eDrive\'s config.battery.v12');
    ok(same(Electrical.HV_SOC[0], edrive.soc[0], ['did', 'bytes', 'factor', 'min', 'max']) && Electrical.HV_SOC[0].ecu === edrive.ecu, 'electrical: HV charge is eDrive\'s DDBC');
    ok(Electrical.HV_V.map((c) => c.did).join() === edrive.fast.hvV.map((c) => c.did).join() && Electrical.HV_V.every((c, i) => c.factor === edrive.fast.hvV[i].fields.v.factor), 'electrical: pack voltage DIDs are eDrive\'s');
    ok(Electrical.HV_A[0].did === edrive.fast.hvI[0].did && Electrical.HV_A[0].bytes === edrive.fast.hvI[0].fields.a.bytes && Electrical.HV_A[0].signed === true, 'electrical: pack current is eDrive\'s DD69');
    // never another app's files: no /tmp, no file reads
    const src = fs.readFileSync(path.join(APP, 'electrical.js'), 'utf8');
    ok(!/\/tmp|require\('fs'\)|readFile/.test(src), 'electrical: reads the car, never another app\'s files');

    // the power read rate (setting hvPowerRate, Advanced): 1, 2 or 4 a second, 2 unless set, a change counted at the next turn
    const rateOf = (v) => new Electrical({ log: { info() {}, warn() {} }, settings: { get: (k) => (k === 'hvPowerRate' ? v : undefined) } }, () => null).pollMs();
    ok(rateOf(1) === 1000 && rateOf(2) === 500 && rateOf(4) === 250 && rateOf(undefined) === 500 && rateOf(10) === 500 && rateOf('x') === 500, 'electrical: power reads 1, 2 or 4 a second, else 2');
    const rs = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8')).settings.find((x) => x.key === 'hvPowerRate');
    ok(rs && rs.default === 2 && rs.steps.join() === '1,2,4' && rs.when.advanced && rs.when.hudHybridSeen, 'electrical: the setting, Advanced, 2 a second by default, only with a hybrid battery');

    // decoders
    const D = Electrical.decode;
    ok(D.soc12({ conditionBatteryChargingCondition: 87 }) === 87 && D.soc12({ conditionBatteryChargingCondition: 255 }) === null, 'decode: 12 V charge');
    ok(D.hvTemp({ x: [{ actualValueTemperatureHighVoltageStorage: 76 }] }) === 26 && D.hvTemp({ actualValueTemperatureHighVoltageStorage: 255 }) === null, 'decode: HV temperature (-50, 255 none)');
    ok(D.hvVolt({ actualValueVoltageHighVoltageStorage: 3524 }) === 352.4 && D.hvVolt({ actualValueVoltageHighVoltageStorage: 352 }) === 352 && D.hvVolt({ actualValueVoltageHighVoltageStorage: 0 }) === null, 'decode: pack voltage (V or 0.1 V)');
    ok(Math.abs(D.hvKw(352, -100) - 35.2) < 1e-9 && Math.abs(D.hvKw(352, 50) + 17.6) < 1e-9, 'decode: power + drive / - regen (eDrive powerSign -1)');

    // a fake car: replies per 'ecu:DID' or 'ecu:obdPID' (bytes after the DID / PID), 'nrc', or nothing
    const settingsFake = (v) => { const vals = Object.assign({ hudHybridSeen: false }, v); return { get: (k) => vals[k], set: (k, x) => { vals[k] = x; }, vals: vals }; };
    const log = { info() {}, warn() {} };
    const linkFor = (replies) => ({ asked: [], physical(ecu, sid, data) {
        const key = ecu.toString(16) + ':' + (sid === 1 ? 'obd' : '') + data.map((b) => (b < 16 ? '0' : '') + b.toString(16)).join('').toUpperCase();
        this.asked.push(key);
        const r = replies[key];
        if (r === undefined) return Promise.resolve(null);
        if (r === 'nrc') return Promise.resolve([0x7F, sid, 0x31]);
        if (r === 'nrc22') return Promise.resolve([0x7F, sid, 0x22]);      // conditions not correct: not now
        return Promise.resolve((sid === 1 ? [0x41] : [0x62]).concat(data, r));
    } });
    const handle = (e, iface, f, v) => e.handlers()[iface][f](v);

    // petrol car (no battery unit): one look for it, then nothing hybrid, ever - even with odd signals
    const sP = settingsFake(), linkP = linkFor({ '12:F442': 'nrc', '12:obd42': [0x37, 0x6E] });
    const p = new Electrical({ log: log, settings: sP }, () => linkP);
    p.rd = new DidReader(linkP, { ecu: 7 });
    p.want = { v12: true, hv: true };
    handle(p, 'de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusBatteryTemperature', { actualValueTemperatureHighVoltageStorage: 255 });
    handle(p, 'de.bmw.infotainment.lsc.LSCDataSink', 'statusHighVoltageStorage', { actualValueVoltageHighVoltageStorage: 0 });
    // a temperature that looks plausible is not proof of a hybrid battery (a 48 V mild hybrid may send one)
    handle(p, 'de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusBatteryTemperature', { actualValueTemperatureHighVoltageStorage: 72 });
    handle(p, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 81 });
    return p._turn().then(() => {
        ok(linkP.asked.join() === '7:DDBC', 'petrol: one look for a battery unit (' + linkP.asked.join() + ')');
        ok(p.hybrid() === false && sP.vals.hudHybridSeen === false, 'petrol: not taken for a hybrid');
        // the 12 V search asks 1 candidate a turn: F442 (refused), the SME's, then OBD 42 answers
        return p._turn().then(() => {
            ok(linkP.asked.slice(1).join() === '12:F442' && p.v12T > 0 && p.fails.v12 === 0, 'petrol: the 12 V search asks 1 a turn, no failure part-way (' + linkP.asked.slice(1).join() + ')');
            return p._turn();
        }).then(() => p._turn());
    }).then(() => {
        const v = p.value();
        ok(v.hvSoc === null && v.hvKw === null && v.hvTemp === null && v.hvVolt === null, 'petrol: no hybrid values (' + JSON.stringify(v) + ')');
        ok(linkP.asked.filter((k) => /^7:DD/.test(k)).length === 1, 'petrol: the battery unit is not asked again');
        ok(v.soc12 === 81 && Math.abs(v.v12 - 14.19) < 1e-9, 'petrol: 12 V charge and voltage (F442 refused, OBD 42 answers): ' + v.soc12 + ' ' + v.v12);
        ok(p.vs.pick === 2, 'petrol: the 12 V source that answered is kept');
        const n = linkP.asked.length;
        p.v12T = 0;
        return p._turn().then(() => ok(linkP.asked.slice(n).join() === '12:obd42', 'petrol: next time only the 12 V source that answered (' + linkP.asked.slice(n).join() + ')'));
    }).then(() => {
        // a plug-in hybrid: the battery unit answers; then power each turn, charge every 5 s
        const sH = settingsFake(), linkH = linkFor({ '7:DDBC': [0x02, 0x84], '7:DDB4': [0x89, 0xA8], '7:DD69': [0xFF, 0xFF, 0xD8, 0xF0], '12:F442': [0x36, 0xB0] });
        const h = new Electrical({ log: log, settings: sH }, () => linkH);
        h.rd = new DidReader(linkH, { ecu: 7 });
        h.want = { v12: false, hv: true };
        return h._turn().then(() => {
            ok(h.hybrid() === true && sH.vals.hudHybridSeen === true, 'hybrid: found from the battery unit and kept');
            return h._turn();
        }).then(() => {
            const v = h.value();
            ok(Math.abs(v.hvSoc - 64.4) < 1e-9, 'hybrid: charge 64.4 % (' + v.hvSoc + ')');
            ok(Math.abs(v.hvVolt - 352.4) < 1e-9 && Math.abs(v.hvKw - 35.24) < 1e-9, 'hybrid: 352.4 V x -100 A = +35.2 kW drive (' + v.hvKw + ')');
            ok(v.v12 === null, 'hybrid: 12 V not read while its readout is off');
            // a hybrid found from its signals alone
            const s2 = settingsFake(), e2 = new Electrical({ log: log, settings: s2 }, () => linkH);
            handle(e2, 'de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusBatteryTemperature', { actualValueTemperatureHighVoltageStorage: 76 });
            ok(e2.hybrid() === false && e2.value().hvTemp === null, 'a battery temperature alone: not taken for a hybrid, not shown');
            // the pack voltage signal counts once it moves: two different plausible values 10 s apart (2026-11-10 review)
            const realNow2 = Date.now, t2 = realNow2.call(Date);
            const volt = (e, raw, at) => { Date.now = () => t2 + at; try { handle(e, 'de.bmw.infotainment.lsc.LSCDataSink', 'statusHighVoltageStorage', { actualValueVoltageHighVoltageStorage: raw }); } finally { Date.now = realNow2; } };
            volt(e2, 3524, 0);
            ok(e2.hybrid() === false, 'one pack voltage message: not proof yet');
            volt(e2, 3530, 5000);
            ok(e2.hybrid() === false, 'a second value within 10 s: not yet');
            volt(e2, 3524, 10000);
            ok(e2.hybrid() === true && e2.value().hvVolt === 352.4 && e2.value().hvTemp === 26, 'hybrid: found from the pack voltage signal moving over 10 s, then its temperature shows');
            // a "no value" pattern (4095 = 409.5 V) or one that never moves: never a hybrid
            const s3 = settingsFake(), e3 = new Electrical({ log: log, settings: s3 }, () => linkH);
            volt(e3, 4095, 0); volt(e3, 4095, 20000); volt(e3, 2047, 40000); volt(e3, 4095, 60000);
            const s4 = settingsFake(), e4 = new Electrical({ log: log, settings: s4 }, () => linkH);
            volt(e4, 480, 0); volt(e4, 480, 30000);
            ok(e3.hybrid() === false && s3.vals.hudHybridSeen !== true && e4.hybrid() === false, 'pack voltage: sentinels and a value that never moves never mark a hybrid');
            // a signal handler never throws
            let threw = false;
            try { handle(e2, 'de.bmw.infotainment.lsc.LSCDataSink', 'statusHighVoltageStorage', undefined); handle(e2, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', null); } catch (e) { threw = true; }
            ok(!threw, 'electrical: handlers never throw');
        });
    }).then(() => {
        // the link not up yet (the HUD's first ticks): nothing is asked, the one look for a hybrid is kept for later
        const sL = settingsFake(), linkL = linkFor({ '7:DDBC': [0x02, 0x84] });
        linkL.ready = false;
        const l = new Electrical({ log: log, settings: sL }, () => linkL);
        l.rd = new DidReader(linkL, { ecu: 7 });
        l.want = { v12: true, hv: true };
        return l._turn().then(() => l._turn()).then(() => {
            ok(linkL.asked.length === 0 && l.probed === false && l.fails.v12 === 0, 'link not up: nothing asked, nothing counted as failed');
            linkL.ready = true;
            return l._turn();
        }).then(() => ok(linkL.asked.join() === '7:DDBC' && l.hybrid() === true, 'link up: the look for a hybrid battery happens then'));
    }).then(() => {
        // every battery read waits at most about a second (the link is shared with knock and the gearbox)
        const all = Electrical.HV_SOC.concat(Electrical.HV_V, Electrical.HV_A);
        ok(all.every((c) => c.timeoutMs > 0 && c.timeoutMs <= 1000), 'every battery read waits at most 1 s (' + all.map((c) => c.did + ' ' + c.timeoutMs).join(', ') + ')');
    }).then(() => {
        // the link stops asking a unit after 5 misses until woken: a start wakes every unit electrical asks,
        // and each once-a-minute try wakes its units first (else that try never reaches the car)
        const sW = settingsFake({ hudHybridSeen: true }), linkW = linkFor({ '7:DDBC': [0x02, 0x84] });
        linkW.woke = []; linkW.wake = function (e) { this.woke.push(e); };
        const w = new Electrical({ log: log, settings: sW }, () => linkW);
        w.start({ v12: true, hvSoc: true, hvKw: false }); w.stop();
        ok([0x12, 0x13, 0x18, 0x07].every((e) => linkW.woke.indexOf(e) >= 0), 'electrical: a start wakes the units it asks (' + linkW.woke.join() + ')');
        // charge only, on a battery unit that gives the charge but not the power: the power isn't asked, the
        // charge never counts as failed between its reads
        w.want = { v12: false, hvSoc: true, hvKw: false };
        return w._turn().then(() => w._turn()).then(() => w._turn()).then(() => {
            ok(!linkW.asked.some((k) => /7:DD(B4|68|66|EF|69)/.test(k)), 'HV charge only: the power is not asked (' + linkW.asked.join() + ')');
            ok(w.fails.soc === 0 && Math.abs(w.value().hvSoc - 64.4) < 1e-9, 'HV charge only: kept, no failures between its reads');
            // a minute after 3 failures: the try wakes the battery unit, then asks it
            w.fails.soc = 3; w.tried.soc = Date.now() - 61000; w.slowT = 0; linkW.woke = []; linkW.asked = [];
            return w._turn();
        }).then(() => ok(linkW.woke.indexOf(0x07) >= 0 && linkW.asked.join() === '7:DDBC' && w.fails.soc === 0, 'the once-a-minute try wakes the unit and asks it (' + linkW.woke.join() + ' / ' + linkW.asked.join() + ')'));
    }).then(() => {
        // (2026-11-10 review) a clock the checks move: electrical.js and the reads stamp with Date.now; put back after
        const realNow = Date.now;
        let clock = realNow.call(Date);
        Date.now = () => clock;
        const lines = [], logL = { info: (m) => lines.push(m), warn: (m) => lines.push('W ' + m) };
        const wait = () => new Promise((res) => setTimeout(res, 20));
        const mk = (s, link) => { const e = new Electrical({ log: logL, settings: s }, () => link); e.rd = new DidReader(link, { ecu: 7 }); return e; };
        // the look for a hybrid battery: a transport error is no answer, asked again a minute later
        const linkR = linkFor({ '7:DDBC': [0x02, 0x84] }), physR = linkR.physical;
        let refuse = true;
        linkR.physical = function () { if (refuse) { this.asked.push('refused'); return Promise.reject(new Error('transport refused')); } return physR.apply(this, arguments); };
        linkR.available = true;
        const r = mk(settingsFake(), linkR);
        r.want = { v12: false, hv: true };
        return r._turn().then(() => {
            ok(r.probed === false && r.probeN === 1 && r.hybrid() === false && lines.length === 0, 'probe: a transport error is no answer, nothing logged (' + lines.join('|') + ')');
            ok(r._probeDue(clock + 1000) === false && r._probeDue(clock + 60000) === true, 'probe: due again a minute later');
            refuse = false; clock += 30000;
            return r._turn();
        }).then(() => {
            ok(linkR.asked.join() === 'refused', 'probe: not asked again within the minute (' + linkR.asked.join() + ')');
            clock += 31000;
            return r._turn();
        }).then(() => {
            ok(linkR.asked.join() === 'refused,7:DDBC' && r.hybrid() === true && r.probed === true, 'probe: the retry finds the battery unit (' + linkR.asked.join() + ')');
            // a refusal settles it: no unit, one line, never asked again (nor started for it)
            const linkN = linkFor({ '7:DDBC': 'nrc' }), e = mk(settingsFake(), linkN);
            e.want = { v12: false, hv: true }; lines.length = 0;
            return e._turn().then(() => { clock += 61000; return e._turn(); }).then(() => { clock += 61000; return e._turn(); }).then(() => {
                ok(linkN.asked.join() === '7:DDBC' && e.probed === true && e.hybrid() === false, 'probe: a refusal settles it, not asked again (' + linkN.asked.join() + ')');
                ok(lines.length === 1 && /no high-voltage battery unit \(NRC 31/.test(lines[0]), 'probe: one line for no unit (' + lines.join('|') + ')');
                e.start({ hv: true });
                ok(e.timer === null && e.rd !== null && linkN.asked.length === 1, 'probe: settled, start() asks nothing');
            });
        }).then(() => {
            // "not now" (NRC 22, the unit not ready): tried again a minute later, not taken as no unit
            const link22 = linkFor({ '7:DDBC': 'nrc22' }), n22 = mk(settingsFake(), link22);
            n22.want = { v12: false, hv: true };
            return n22._turn().then(() => {
                ok(n22.probed === false && n22.hybrid() === false, 'probe: NRC 22 is no answer yet');
                link22.physical = linkFor({ '7:DDBC': [0x02, 0x6C] }).physical.bind(link22);
                clock += 61000;
                return n22._turn();
            }).then(() => ok(n22.hybrid() === true, 'probe: after NRC 22 the retry finds the battery unit'));
        }).then(() => {
            // no reply: 3 tries a minute apart, then one line, then no more
            const linkQ = linkFor({}), q = mk(settingsFake(), linkQ);
            q.want = { v12: false, hv: true }; lines.length = 0;
            let c = Promise.resolve();
            for (let i = 0; i < 5; i++) c = c.then(() => q._turn()).then(() => { clock += 61000; });
            return c.then(() => ok(linkQ.asked.join() === '7:DDBC,7:DDBC,7:DDBC' && q.probed === true && lines.length === 1 && /no reply, 3 tries/.test(lines[0]),
                'probe: no reply, 3 tries then no unit (' + linkQ.asked.join() + ' / ' + lines.join('|') + ')'));
        }).then(() => {
            // the link there but not available yet: nothing asked, no try used
            const linkA = linkFor({ '7:DDBC': [0x02, 0x84] }), a = mk(settingsFake(), linkA);
            linkA.available = false; a.want = { v12: true, hv: true };
            return a._turn().then(() => ok(linkA.asked.length === 0 && a.probeN === 0, 'probe: link not available, nothing asked, no try used'));
        }).then(() => {
            // steady signals (sent on change only) stay shown; a read's value goes stale; the signal saying none clears it
            const t = mk(settingsFake({ hudHybridSeen: true }), linkFor({}));
            handle(t, 'de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusBatteryTemperature', { actualValueTemperatureHighVoltageStorage: 76 });
            handle(t, 'de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 81 });
            handle(t, 'de.bmw.infotainment.lsc.LSCDataSink', 'statusHighVoltageStorage', { actualValueVoltageHighVoltageStorage: 3524 });
            t._put('hvVoltUds', 360);
            ok(t.value().hvVolt === 360, 'pack voltage: the fresh SME read first');
            clock += 5 * 60000;
            let v = t.value();
            ok(v.hvTemp === 26 && v.soc12 === 81 && v.hvVolt === 352.4, 'steady signals still shown after 5 min, the SME read gone (' + JSON.stringify(v) + ')');
            clock += 26 * 60000;
            v = t.value();
            ok(v.hvTemp === null && v.soc12 === null && v.hvVolt === null, 'signals: gone after 31 min');
            handle(t, 'de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusBatteryTemperature', { actualValueTemperatureHighVoltageStorage: 76 });
            handle(t, 'de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusBatteryTemperature', { actualValueTemperatureHighVoltageStorage: 255 });
            handle(t, 'de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusBatteryTemperature', { other: 1 });
            ok(t.value().hvTemp === null, 'signals: 255 (none) clears the temperature');
            handle(t, 'de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusBatteryTemperature', { actualValueTemperatureHighVoltageStorage: 76 });
            handle(t, 'de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusBatteryTemperature', { other: 1 });
            ok(t.value().hvTemp === 26, 'signals: a message without the field keeps it');
        }).then(() => {
            // stop() during a 12 V search: no further reads; the next start goes on where it stopped
            const linkS = linkFor({}), physS = linkS.physical, st = mk(settingsFake({ hudHybridSeen: true }), linkS);
            st.rd = null;
            linkS.physical = function () { const x = physS.apply(this, arguments); if (this.asked.length === 1) st.stop(); return x; };
            st.start({ v12: true });
            return wait().then(() => {
                ok(linkS.asked.join() === '12:F442' && st.timer === null && st.busy === false, 'stop() during the 12 V search: no further reads (' + linkS.asked.join() + ')');
                st.start({ v12: true });
                return wait();
            }).then(() => {
                st.stop();
                ok(/^12:F442,7:F442/.test(linkS.asked.join()) && st.fails.v12 === 0, 'the next start goes on with the search, 1 a turn (' + linkS.asked.join() + ')');
            });
        }).then(() => {
            // a hybrid whose 12 V isn't found: the power is read every turn of the search, and stays fresh
            const linkP2 = linkFor({ '7:DDB4': [0x89, 0xA8], '7:DD69': [0xFF, 0xFF, 0xD8, 0xF0] }), physP = linkP2.physical;
            linkP2.physical = function () { const x = physP.apply(this, arguments); if (!/DD/.test(this.asked[this.asked.length - 1])) clock += 1000; return x; };
            const k = mk(settingsFake({ hudHybridSeen: true }), linkP2);
            k.want = { v12: true, hvKw: true, hvSoc: false };
            const turns = [], fresh = [], NV = Electrical.V12.length;     // the search: one turn per 12 V candidate
            let c = Promise.resolve();
            for (let i = 0; i < NV + 1; i++) {
                c = c.then(() => { const n = linkP2.asked.length; return k._turn().then(() => { turns.push(linkP2.asked.slice(n)); fresh.push(k.value().hvKw !== null); clock += 100; }); });
            }
            return c.then(() => {
                const v12n = turns.map((x) => x.filter((key) => !/DD/.test(key)).length);
                ok(turns.slice(0, NV).every((x) => x[0] === '7:DDB4' && x[1] === '7:DD69'), 'search: the power read first every turn (' + turns.map((x) => x.join(' ')).join(' | ') + ')');
                ok(v12n.slice(0, NV).every((n) => n === 1) && fresh.every(Boolean), 'search: 1 candidate a turn, the power fresh after each (' + v12n.join() + ' / ' + fresh.join() + ')');
                ok(k.fails.v12 === 1, 'search: one failure for the whole search, not one a turn (' + k.fails.v12 + ')');
            });
        }).then(() => {
            // 2026-11-11 (an X5 45e: the recovery / power meter vanished after a while): the battery unit goes quiet for
            // a few seconds mid-drive, behind a link that, like the real one, skips a unit after 5 misses in a row
            // until woken. The power is back within seconds, not a minute, and the other voltages are never searched
            const base = linkFor({ '7:DDB4': [0x89, 0xA8], '7:DD69': [0xFF, 0xFF, 0xD8, 0xF0] }), phys = base.physical;
            let quiet = false;
            const link = { asked: base.asked, misses: 0, woke: 0, ready: true, available: true,
                wake() { this.misses = 0; this.woke++; },
                physical(ecu, sid, data) {
                    if (this.misses >= 5) { base.asked.push('skipped'); return Promise.resolve(null); }
                    if (quiet) { this.misses++; base.asked.push('quiet'); return Promise.resolve(null); }
                    this.misses = 0; return phys.apply(base, arguments);
                } };
            const k = mk(settingsFake({ hudHybridSeen: true }), link);
            k.want = { v12: false, hvSoc: false, hvKw: true };
            const turnAt = (dt) => { clock += dt; return k._turn(); };
            let c = turnAt(0).then(() => turnAt(500));
            const shown = [];
            return c.then(() => {
                ok(k.kwWorked && Math.abs(k.value().hvKw - 35.24) < 1e-9, 'quiet unit: the power read first (' + k.value().hvKw + ')');
                quiet = true; link.asked.length = 0;
                // 4 s quiet (8 turns), then answering again; a turn every 500 ms for 8 s more
                let q = Promise.resolve();
                for (let i = 0; i < 24; i++) q = q.then(() => { if (i === 8) quiet = false; return turnAt(500); }).then(() => { shown.push(k.value().hvKw !== null); });
                return q;
            }).then(() => {
                const back = shown.indexOf(true, 8);
                ok(back >= 8 && back <= 14, 'quiet unit: the meter back within 3 s of the unit answering again (turn ' + back + ' of ' + shown.length + ', ' + shown.map((x) => (x ? 1 : 0)).join('') + ')');
                ok(link.asked.indexOf('7:DD68') < 0 && link.asked.indexOf('7:DD66') < 0 && link.asked.indexOf('7:DDEF') < 0, 'quiet unit: the other voltages not searched on a hiccup (' + link.asked.slice(0, 12).join(' ') + ')');
                ok(link.woke >= 1 && lines.some((l) => /stopped giving the power; asked again every 2 s/.test(l)), 'quiet unit: woken for the retries, one line (' + lines.filter((l) => /power/.test(l)).join('|') + ')');
                // a unit that never gave the power keeps the once-a-minute back-off
                const never = mk(settingsFake({ hudHybridSeen: true }), linkFor({}));
                never.want = { v12: false, hvSoc: false, hvKw: true };
                return never._turn().then(() => never._turn()).then(() => never._turn()).then(() => {
                    ok(never.fails.kw === 3 && !never._may('kw', clock + 5000, [], never.kwWorked ? Electrical.KW_RETRY_MS : 60000) && never._may('kw', clock + 61000, []), 'never answered: asked once a minute, as before');
                });
            });
        }).then(() => { Date.now = realNow; }, (e) => { Date.now = realNow; throw e; });
    }).then(() => {
        // knock: its start and its once-a-minute try wake the engine unit (electrical's 12 V reads ask it too)
        const KnockWatch = require(path.join(APP, 'knock'));
        const linkK = linkFor({}); linkK.woke = []; linkK.wake = function (e) { this.woke.push(e); };
        const k = new KnockWatch({ log: log }, () => linkK);
        k.start(); k.stop();
        ok(linkK.woke.indexOf(0x12) >= 0, 'knock: a start wakes the engine unit');
        linkK.woke = []; k.busy = false; k.fails = 3; k.triedT = Date.now() - 61000; k._poll();
        ok(linkK.woke.indexOf(0x12) >= 0, 'knock: the once-a-minute try wakes the engine unit');
        ok(typeof Hud.writeAtomic === 'function', 'Hud.writeAtomic still there (code from before 2.0 calls it)');
        // Play on HUD: the tyre sample only on a car that sends tyres
        const hudSrc = fs.readFileSync(path.join(APP, 'hud.js'), 'utf8');
        ok(/if \(playing\) return w\.show !== 'off' && settings\.get\('hudTyresSeen'\) === true/.test(hudSrc), 'Play on HUD: no tyre widget on a car without tyre sensors');
        // the quiet log: the same kind of line once per 10 minutes, then with the count held back
        const QuietLog = require(path.join(APP, 'quietlog'));
        const lines = [], base = { info: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push('W ' + a.join(' ')), error: (...a) => lines.push('E ' + a.join(' ')), debug() {} };
        let t = 0;
        const q = QuietLog.wrap(base, () => t);
        q.info('knock: retard 2.6 deg'); q.info('knock: retard 3.0 deg'); q.info('knock: retard 4.1 deg'); q.info('hud: on'); q.error('boom'); q.error('boom');
        ok(lines.join('|') === 'knock: retard 2.6 deg|hud: on|E boom|E boom', 'quiet log: the same kind of line once, errors always (' + lines.join('|') + ')');
        t = QuietLog.REPEAT_MS + 1; q.info('knock: retard 2.3 deg');
        ok(lines[lines.length - 1] === 'knock: retard 2.3 deg (+2 like it)', 'quiet log: after 10 minutes again, with the count held back (' + lines[lines.length - 1] + ')');
        ok(QuietLog.wrap(q) === q, 'quiet log: wrapping twice is the same');
    });
}
