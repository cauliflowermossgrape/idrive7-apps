'use strict';
process.env.MGU_APP_THEME = 'modern';
// G-Force's recording pages (the former Blackbox, #248) against a stubbed head unit (demo data, no car, no SDK): the
// tabs draw, the Recordings page only while recording is on, and it plays the chosen recording: Play moves the cursor at the chosen speed (0.25x, 1x, 4x), Back to
// start returns it, the values follow, the bar's action button picks the next recording.
//   node kit/tools/test_gforce_recordings_modern.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const ROOT = path.resolve(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime');
const APP = path.join(ROOT, 'apps', 'gforce');
const { Recorder } = require(path.join(KIT, 'record'));
const themes = require(path.join(KIT, 'themes'));

let checks = 0, fails = 0, rowAt = null;
const ok = (c, m) => { checks++; if (!c) { fails++; console.log('FAIL ' + m); } else console.log('ok   ' + m); };

let impl = null;
const load = Module._load;
Module._load = function (req, parent, isMain) {
    if (req === './kit/mgu') return { run: (i) => { impl = i; } };
    if (req === './kit/car') return class FakeCar { onSample() {} data() { return { demo: true }; } };
    if (req.startsWith('./kit/')) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};
require(path.join(APP, 'main.js'));
rowAt = require(path.join(APP, 'bbview')).rowAt;
ok(rowAt([{ t: 0 }, { t: 100 }, { t: 200 }], 140).t === 100 && rowAt([{ t: 0 }, { t: 100 }, { t: 200 }], 160).t === 200, 'rowAt: the nearest row');

let clock = Date.UTC(2026, 10, 26, 9, 0, 0);
const realNow = Date.now;
Date.now = () => clock;

(async () => {
    const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    const S = {}; spec.settings.forEach((s) => { if (s.key) S[s.key] = s.default; }); S.demo = 'on'; S.bbRecord = true;
    const noop = () => {}, clicks = {}, theme = themes.theme('m_tricolour');
    let frame = null, tab = null, texts = [], cursors = [], tabs = [], hit = {};
    // the page's own buttons: the canvas as the kit's renderer gives it
    const own = (cv) => { hit = {}; cv.own = true; cv.target = (x, y, w, h, run, key) => { hit[key] = run; }; cv.slide = noop; return cv; };
    await impl.start({
        log: { info: noop, warn: (m) => console.log('warn ' + m), error: (m) => console.log('error ' + m) },
        dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'gfrec-')), spec,
        settings: { get: (k) => S[k], set: (k, v) => { S[k] = v; }, onChange: noop },
        signals: { watch: async () => ({ shutdown: async () => {} }) },
        ui: { image: async () => {}, text: noop, onClick: (b, fn) => { clicks[b] = fn; }, isVisible: () => true },
        hideButton: noop,
        theme: () => theme, onTab: (fn) => { tab = fn; },
        loop: (n, fps, fn) => { frame = fn; return { kick: noop, stop: noop }; },
        canvas: (w, h) => {
            const cv = new Recorder(w, h), text = cv.text.bind(cv), rect = cv.fillRect.bind(cv);
            own(cv); texts = []; cursors = [];
            cv.text = (s, ...a) => { texts.push(String(s)); return text(s, ...a); };
            cv.fillRect = (x, y, ww, hh, c) => { if (ww === 3 && c === '#ffffff') cursors.push(x); return rect(x, y, ww, hh, c); };
            return cv;
        },
    });
    const draw = async () => { await frame(); return texts.join(' | '); };

    for (const [i, want] of [[0, /Accelerating/], [1, /Hardest launch/], [2, /Last 60 seconds|Last minute/], [3, /Full power/]]) {
        await tab(i);
        ok(want.test(await draw()), 'tab ' + i + ' draws (' + want + ')');
    }
    let t = await draw();
    ok(/Play/.test(t) && /-60\.0 s/.test(t), 'a recording opens paused at the start, -60.0 s');
    ok(/Top speed/.test(t) && /Hardest braking/.test(t) && /Most power/.test(t), 'its best values are shown');
    const x0 = cursors[0];
    ok(cursors.length === 2, 'a cursor on both charts');

    await clicks.BTN_PLAY();
    clock += 4000;
    t = await draw();
    ok(/Pause/.test(t) && /-59\.0 s/.test(t), '4 s of playing at 0.25x: one second further, -59.0 s');
    ok(/Engine/.test(t) && /Sideways/.test(t) && !/Top speed/.test(t), 'while it plays: the values at the cursor');
    ok(cursors[0] > x0, 'the cursor moved right (' + x0 + ' to ' + cursors[0] + ')');

    await clicks.BTN_RATE();
    clock += 2000;
    t = await draw();
    ok(/Pause/.test(t) && /-57\.0 s/.test(t), 'Speed: 1x, two seconds later -57.0 s');
    await clicks.BTN_RATE();
    clock += 10000;
    t = await draw();
    ok(/Pause/.test(t) && /-17\.0 s/.test(t), 'Speed again: 4x, ten seconds later -17.0 s');
    clock += 60000;
    t = await draw();
    ok(/Play/.test(t) && /\+15\.0 s/.test(t), 'it stops at the end, +15.0 s');

    await clicks.BTN_START();
    t = await draw();
    ok(/-60\.0 s/.test(t), 'Back to start: -60.0 s');
    await clicks.BTN_PLAY();
    clock += 1000;
    await clicks.BTN_PLAY();
    t = await draw();
    ok(/Play/.test(t) && /-56\.0 s/.test(t), 'Play at 4x, a second, Pause: -56.0 s (counted at the speed it played)');
    clock += 5000;
    ok(/-56\.0 s/.test(await draw()), 'paused: the cursor stays');

    await clicks.BTN_ACTION();
    t = await draw();
    ok(/Play/.test(t) && /-60\.0 s/.test(t), 'Next recording (the bar\'s action button): the next one, from its start');

    await hit['bb-mark']();
    t = await draw();
    ok(/Saved by hand/.test(t), 'Save last 60 s: a recording by hand, shown at once');
    S.bbRecord = false;
    t = await draw();
    ok(!/Recordings/.test(t) && /Accelerating/.test(t), 'Save the last minute off: no Recordings page, back on G-force');
    S.bbRecord = true;
    ok(spec.settings.find((x) => x.key === 'bbRecord').default === false && spec.settings.find((x) => x.key === 'bbPower').default === false,
        'recording and Save at full power are off until switched on');

    // the speed unit (Settings > Speed unit) on the recording pages
    S.speedUnit = 'mph';
    await tab(3);
    t = await draw();
    ok(/mph/.test(t) && !/km\/h/.test(t), 'mph chosen: Recordings in mph, no km/h');
    S.speedUnit = 'kmh';

    // the chosen recording stays chosen when a new one is saved during a replay (real recordings, no demo)
    const { Recorder: AppRec } = require(path.join(APP, 'recorder.js'));
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gfpin-')), 'recordings');
    const rec = new AppRec({ dir, keep: () => 30, now: () => clock });
    // each recording at its own speed, so the page shows which one it is: hard stop 80, full power 140, by hand 100 km/h
    const drive = (ms, kmh) => { for (let i = 0; i < ms / 100; i++) { clock += 100; rec.sample({ speed: kmh, rpm: 2500, gLong: 0.05, gLat: 0, torque: 100 }); } };
    drive(76000, 80); rec.event('brake'); drive(16000, 80);
    drive(76000, 140); rec.event('power'); drive(16000, 140);
    ok(rec.list().length === 2 && rec.list()[0].kind === 'power', 'two real recordings: full power (newest), hard stop');
    const speedAt = () => { const i = Math.max(texts.indexOf('Speed'), texts.indexOf('Top speed')); return i >= 0 ? texts[i + 1].replace(' km/h', '') : null; };
    S.demo = 'off'; S.bbRecord = true;
    await impl.start({
        log: { info: noop, warn: (m) => console.log('warn ' + m), error: (m) => console.log('error ' + m) },
        dataDir: path.dirname(dir), spec, background: { rec, v: {}, state: { seen: true, kw: null, peakKw: 0 } },
        settings: { get: (k) => S[k], set: (k, v) => { S[k] = v; }, onChange: noop },
        signals: { watch: async () => ({ shutdown: async () => {} }) },
        ui: { image: async () => {}, text: noop, onClick: (b, fn) => { clicks[b] = fn; }, isVisible: () => true },
        hideButton: noop,
        theme: () => theme, onTab: (fn) => { tab = fn; },
        loop: (n, fps, fn) => { frame = fn; return { kick: noop, stop: noop }; },
        canvas: (w, h) => { const cv = new Recorder(w, h), text = cv.text.bind(cv); own(cv); texts = []; cv.text = (x, ...a) => { texts.push(String(x)); return text(x, ...a); }; return cv; },
    });
    await tab(3);
    await draw();
    ok(speedAt() === '140', 'Recordings opens on the newest (full power, 140 km/h)');
    await clicks.BTN_ACTION();
    await draw();
    ok(speedAt() === '80', 'Next recording: the hard stop (80 km/h)');
    await clicks.BTN_PLAY();
    clock += 4000;
    t = await draw();
    ok(speedAt() === '80' && /-59\.0 s/.test(t), 'playing the hard stop, -59.0 s');
    // a new recording saved meanwhile goes on top of the list
    const back = clock;
    rec.event('mark'); drive(16000, 100);
    clock = back + 1000;     // (the replay's clock: one more second played)
    t = await draw();
    ok(rec.list().length === 3 && speedAt() === '80' && /Pause/.test(t) && /-58\.8 s/.test(t), 'a new one saved during the replay: still the hard stop, still playing on (-58.8 s)');
    // Save last 60 s: the new one is the chosen one once it is saved
    await hit['bb-mark']();
    await draw();
    drive(76000, 100);
    t = await draw();
    ok(rec.list().length === 4 && /-45\.0 s/.test(t), 'Save last 60 s: that recording is chosen once saved');

    Date.now = realNow;
    console.log('gforce recordings: ' + checks + ' checks, ' + fails + ' failed');
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
