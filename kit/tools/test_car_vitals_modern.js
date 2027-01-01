'use strict';
process.env.MGU_APP_THEME = 'modern';

// M Vitals' misfire counter Reset against stubbed kit modules (mgu, the diagnostic link) in demo mode: the button on
// the Fuel & ignition page (where the kit runs the screen), its confirm step, the counts from then on, kept across a
// restart, and given up when the engine unit starts a new driving cycle. Nothing is sent to the car.
// Also the pressure units: every page in bar, psi and kPa (the unit shown, the numbers converted, no NaN).
//   node kit/tools/test_car_vitals.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime');
const MAIN = path.join(ROOT, 'apps', 'car_vitals', 'main.js');
const SPEC = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'car_vitals', 'app.json'), 'utf8'));
const { Recorder: Canvas } = require(path.join(KIT, 'record'));
const themes = require(path.join(KIT, 'themes'));
const fonts = require(path.join(KIT, 'fonts'));
const translate = require(path.join(KIT, 'i18n')).t;

/** Painted glyph bounding box of one captured cv.text() call (baseline layout, advance + glyph extents). */
function textBox(c) {
    const s = translate(c.str), f = fonts.get((c.opts && c.opts.font) || 'label', c.size, s);
    if (!f) return null;
    const sc = c.size / f.size, sp = (c.opts && c.opts.spacing) || 0;
    const w = c.width != null ? c.width : fonts.measure(f, s) * sc + sp * Math.max(0, s.length - 1);
    let pen = c.opts && c.opts.align === 'right' ? c.x - w : c.opts && c.opts.align === 'center' ? c.x - w / 2 : c.x;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const ch of s) {
        const g = f.glyphs[ch.codePointAt(0)] || f.glyphs[63];
        if (!g) continue;
        const [, , gw, gh, ox, oy, adv] = g;
        if (gw && gh) {
            minX = Math.min(minX, pen + ox * sc); maxX = Math.max(maxX, pen + ox * sc + gw * sc);
            minY = Math.min(minY, c.y + oy * sc); maxY = Math.max(maxY, c.y + oy * sc + gh * sc);
        }
        pen += adv * sc + sp;
    }
    return { minX, maxX, minY, maxY };
}
function boxesOverlap(a, b) {
    return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
}
/** Every wheel: four left-aligned rows BAT -> pressure (+unit) -> target -> temperature, no overlap, readable gaps. */
function checkWheelColumns(calls, label) {
    const bats = calls.filter((c) => /^BAT /.test(c.str) && c.size === 22);
    assert.equal(bats.length, 4, label + ': four BAT rows');
    const signatures = new Set();
    bats.forEach((bat) => {
        const col = calls.filter((c) => c.x === bat.x && (
            (c.size === 22 && (/^BAT /.test(c.str) || /^target |^no target$/.test(c.str))) ||
            (c.opts.font === 'num' && c.size >= 56) ||
            (c.size === 26 && /^(?:--|-?\d+)\u00b0[CF]$/.test(c.str))
        )).sort((a, b) => a.y - b.y);
        const i = col.indexOf(bat);
        assert(i >= 0 && i + 3 < col.length, label + ': four rows for ' + bat.str);
        const [b, p, tg, tp] = col.slice(i, i + 4);
        assert.strictEqual(b, bat);
        assert(p.opts.font === 'num' && p.size >= 56, label + ': pressure under ' + bat.str);
        assert(/^target |^no target$/.test(tg.str), label + ': target under pressure for ' + bat.str);
        assert(/^(?:--|-?\d+)\u00b0[CF]$/.test(tp.str), label + ': temperature is the last row for ' + bat.str);
        [b, p, tg, tp].forEach((row) => {
            assert.equal(row.opts.align, 'left', label + ': left aligned ' + row.str);
            assert.equal(row.x, b.x, label + ': same left edge ' + row.str);
        });
        assert(b.y < p.y && p.y < tg.y && tg.y < tp.y, label + ': BAT < pressure < target < temperature order');
        const boxes = [textBox(b), textBox(p), textBox(tg), textBox(tp)];
        boxes.forEach((box, j) => assert(box, label + ': glyph box ' + j));
        for (let j = 1; j < boxes.length; j++) {
            assert(!boxesOverlap(boxes[j - 1], boxes[j]), label + ': rows do not overlap ' + j);
            assert(boxes[j].minY - boxes[j - 1].maxY >= 6, label + ': readable row gap ' + j + ' (' + (boxes[j].minY - boxes[j - 1].maxY) + ')');
        }
        boxes.forEach((box) => assert(Math.abs(box.minX - boxes[0].minX) < 1, label + ': painted left edge aligned'));
        const unitCall = calls.find((c) => c.y === p.y && Math.abs(c.x - (p.x + p.width)) < 0.01 && /^ (?:bar|psi|kPa)$/.test(c.str));
        assert(unitCall, label + ': pressure unit follows the value');
        assert.equal(unitCall.opts.align, 'left', label + ': unit left aligned');
        const unitBox = textBox(unitCall);
        assert(unitBox && boxes[1].maxX < unitBox.minX, label + ': pressure value and unit do not overlap');
        signatures.add([p.y - b.y, tg.y - b.y, tp.y - b.y].join(','));
    });
    assert.equal(signatures.size, 1, label + ': all four wheels share the same vertical layout');
}

global.setInterval = () => 0;
let app = null, demoMutate = null;
class FakeDiag extends EventEmitter { constructor() { super(); this.available = false; } init() {} }
class FakeReader { constructor() { this.raws = {}; this.pick = {}; } static label(c) { return c.did; } key(c) { return c.did; } async value() { return null; } }
const RealDemo = require(path.join(ROOT, 'apps', 'car_vitals', 'demo.js'));
class DemoStub extends RealDemo {
    sample() { const s = super.sample(); if (demoMutate) demoMutate(s); return s; }
}
const stubs = {
    './kit/mgu': { run(a) { app = a; } },
    './kit/diag': { Diag: FakeDiag, hex: require(path.join(KIT, 'diag')).hex },
    './kit/dids': { DidReader: FakeReader },
    './demo': DemoStub,
};
const load = Module._load;
Module._load = function (req, parent, isMain) {
    if (stubs[req]) return stubs[req];
    if (req.startsWith('./kit/')) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};

/** One start of M Vitals in demo mode; draw() renders a frame, as the kit running the screen does (own). */
async function boot(dir, over, mutate) {
    delete require.cache[MAIN];
    require(MAIN);
    demoMutate = typeof mutate === 'function' ? mutate : null;
    const S = {};
    SPEC.settings.forEach((s) => { S[s.key] = s.default; });
    S.fuelPage = true;
    S.demo = 'on';
    Object.assign(S, over || {});
    const texts = [], calls = [], rects = [], signals = {};
    let frame = null, last = null;
    const ctx = {
        ui: { onClick() {}, text() {}, image: async () => {} },
        settings: { get: (k) => S[k], onChange() {} },
        log: { info() {}, warn() {}, error() {} }, spec: SPEC, dataDir: dir,
        signals: { watch: async (iface, instance, handlers) => {
            Object.assign(signals, handlers);
            return { iface, available: true };
        } },
        onTab(fn) { this.tab = fn; }, hideButton() {}, onScroll() {}, onTap() {}, loop(n, fps, fn) { frame = fn; },
        theme: () => themes.theme('m_tricolour'),
        canvas: (w, h) => {
            const cv = new Canvas(w, h), text = cv.text.bind(cv), roundRect = cv.roundRect.bind(cv);
            cv.own = true;
            cv.text = (str, ...rest) => {
                const width = text(str, ...rest);
                texts.push(String(str));
                calls.push({ str: String(str), x: rest[0], y: rest[1], size: rest[2], opts: rest[4] || {}, width });
                return width;
            };
            cv.roundRect = (...args) => { rects.push(args.slice(0, 5)); return roundRect(...args); };
            last = cv;
            return cv;
        },
    };
    await app.start(ctx);
    return {
        signals, settings: S,
        page: async (i) => { texts.length = 0; calls.length = 0; rects.length = 0; await ctx.tab(i); return texts.slice(); },
        draw: async () => { texts.length = 0; calls.length = 0; rects.length = 0; await frame(); return texts.slice(); },
        press: async (key) => { const tg = last.targets.find((x) => x.key === key); assert(tg, 'a ' + key + ' target on the page'); await tg.run(); },
        targets: () => last.targets.map((x) => x.key),
        calls: () => calls.slice(),
        rects: () => rects.slice(),
    };
}

(async () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vitals-'));
    try {
        const fuel = 3;        // Engine, Temperatures, Chassis, then the optional pages
        let b = await boot(dir);
        let t = await b.page(fuel);
        assert(t.includes('this drive') && b.targets().includes('misfire'), 'the Misfires tile with Reset: ' + t.join(' | '));
        // the first press asks (Confirm), the second resets: the counts from now on, kept in misfire.json
        await b.press('misfire');
        assert((await b.draw()).includes('Confirm'), 'Reset asks to confirm first');
        assert(!fs.existsSync(path.join(dir, 'misfire.json')), 'nothing reset on the first press');
        await b.press('misfire');
        const saved = JSON.parse(fs.readFileSync(path.join(dir, 'misfire.json'), 'utf8'));
        assert(Array.isArray(saved.counts) && saved.counts.length === 6 && saved.t > 0, JSON.stringify(saved));
        t = await b.draw();
        assert(t.some((x) => /^since reset \d\d:\d\d$/.test(x)) && t.includes('0'), 'the counts since the reset: ' + t.join(' | '));
        // kept across a restart of the app
        b = await boot(dir);
        t = await b.page(fuel);
        assert(t.some((x) => /^since reset/.test(x)), 'still since the reset after a restart');
        // a count lower than its base: the engine unit started a new driving cycle - the reset is done with
        fs.writeFileSync(path.join(dir, 'misfire.json'), JSON.stringify({ counts: [5, 5, 5, 5, 5, 5], t: Date.now() }));
        b = await boot(dir);
        t = await b.page(fuel);
        assert(t.includes('this drive') && !fs.existsSync(path.join(dir, 'misfire.json')), 'a new driving cycle: this drive again');
        console.log('M Vitals misfire reset checks passed (confirm, since reset, kept across a restart, a new driving cycle).');

        // pressure units: the boost dial, the fuel pressures and the tyres in the unit chosen, its numbers converted
        const pages = { engine: 0, fuel, chassis: 2 };
        const shown = {};
        for (const unit of ['bar', 'psi', 'kpa']) {
            fs.rmSync(path.join(dir, 'misfire.json'), { force: true });
            b = await boot(dir, { pressUnit: unit, showBoost: 'on', showHpfp: 'on', showLpfp: 'on', showBoostCtl: 'on', showTyres: 'on' });
            const label = { bar: 'bar', psi: 'psi', kpa: 'kPa' }[unit];
            shown[unit] = {};
            for (const [name, i] of Object.entries(pages)) {
                await b.page(i);
                t = await b.draw();
                assert(!t.some((x) => /NaN|undefined/.test(x)), unit + ' ' + name + ': no NaN / undefined: ' + t.join(' | '));
                assert(t.some((x) => x.trim() === label || x.trim().endsWith(' ' + label)), unit + ' ' + name + ': the unit ' + label + ' shown: ' + t.join(' | '));
                const other = ['bar', 'psi', 'kPa'].filter((u) => u !== label);
                assert(!t.some((x) => other.indexOf(x.trim()) >= 0), unit + ' ' + name + ': no other pressure unit: ' + t.join(' | '));
                shown[unit][name] = t;
            }
        }
        // the boost scale: 0-2.5 bar, 0-36 psi, 0-250 kPa by default (Boost gauge max 2.5)
        assert(shown.kpa.engine.includes('250') && shown.kpa.engine.includes('200'), 'the kPa boost scale ends at 250: ' + shown.kpa.engine.join(' | '));
        assert(shown.bar.engine.includes('2.5'), 'the bar boost scale ends at 2.5: ' + shown.bar.engine.join(' | '));
        console.log('M Vitals pressure unit checks passed (bar, psi, kPa on the Engine, Fuel & ignition and Chassis pages).');

        // TPMS details: off keeps the old Chassis card; on shows a left-aligned column per wheel:
        // BAT (above), pressure (+unit), target pressure, temperature (last) - same order for all four wheels
        {
            let tp = await boot(dir, { showTyres: 'on', showTyreDetails: 'off' });
            let tt = await tp.page(2);
            assert(tt.includes('target 2.5'), 'the old tyre card is still there: ' + tt.join(' | '));
            assert(!tt.some((x) => /^ID |^BAT /.test(x)), 'details off: no sensor ID / battery lines: ' + tt.join(' | '));
            tp = await boot(dir, { showTyres: 'on', showTyreDetails: 'on' });
            tt = await tp.page(2);
            assert(!tt.some((x) => /^ID /.test(x)), 'details on: no sensor ID on the tyre card: ' + tt.join(' | '));
            assert(tt.includes('BAT 100%') && tt.includes('BAT 20%') && tt.includes('BAT 10%'),
                'details on: DSC remaining-life percentages: ' + tt.join(' | '));
            assert(tt.includes('BAT --'), 'details on: unavailable battery life shows BAT --: ' + tt.join(' | '));
            assert(!tt.some((x) => /^(OK|LOW|CRITICAL|NO COMMUNICATION|UNKNOWN|UNAVAILABLE)$/.test(x.trim())),
                'details on: no wheel state text: ' + tt.join(' | '));
            const calls = tp.calls();
            assert(!calls.some((c) => /^ID (?:[0-9A-F]{8}|--)$/.test(c.str)), 'details on: no sensor ID text call');
            const tempCalls = calls.filter((c) => /^(?:--|-?\d+)\u00b0[CF]$/.test(c.str) && c.size === 26);
            assert.equal(tempCalls.length, 4, 'four tyre temperatures on the tyre card');
            checkWheelColumns(calls, 'demo tyre card');
            // The whole front axle row (texts + front tyre indicators) sits 24 px lower; the rear indicator row is unchanged.
            const rects = tp.rects();
            const body = rects.find((r) => r[2] === 150 && r[3] > 300);
            const tyreRects = rects.filter((r) => r[2] === 34 && r[3] === 84);
            assert(body, 'the car body rectangle on the Tyres card');
            assert.equal(tyreRects.length, 4, 'four tyre indicators in the car diagram');
            const frontY = Math.min(...tyreRects.map((r) => r[1]));
            const rearY = Math.max(...tyreRects.map((r) => r[1]));
            assert.equal(frontY - body[1], 54, 'front tyre indicators are lowered 24 px (30 + 24 from the body top)');
            assert.equal(rearY, body[1] + body[3] - 114, 'rear tyre indicators stay at their original height');
            assert(calls.some((c) => c.opts.font === 'num' && c.y === frontY + 52),
                'front pressure row moved together with the front indicators');
            assert(calls.some((c) => c.str === 'target 2.5' && c.y === frontY + 82),
                'front target row moved together with the front indicators');
            assert(tempCalls.some((c) => c.y === frontY + 118),
                'front temperature row moved together with the front indicators');

            // Collision regression: extreme temperatures + BAT 100% / BAT -- keep every row separated and left aligned.
            tp = await boot(dir, { showTyres: 'on', showTyreDetails: 'on', showTyreTemp: 'on', tempUnit: 'c' }, (s) => {
                s.tFL = 150; s.tFR = -40; s.tRL = 100; s.tRR = 0;
                s.tpms.FL.batteryLife = { text: '100%', level: 'ok', pct: 100, raw: 10, available: true };
                s.tpms.FR.batteryLife = { text: '100%', level: 'ok', pct: 100, raw: 10, available: true };
                s.tpms.RL.batteryLife = { text: null, level: 'unavailable', pct: null, raw: null, available: false };
                s.tpms.RR.batteryLife = { text: '10%', level: 'critical', pct: 10, raw: 1, available: true };
            });
            await tp.page(2);
            const rc = tp.calls();
            assert(rc.some((c) => c.str === 'BAT 100%') && rc.some((c) => c.str === 'BAT --'),
                'collision regression: BAT 100% and BAT -- both rendered');
            checkWheelColumns(rc, 'extreme temperature regression');

            // First frame without diagnostics: BAT -- is laid out; after diagnostics arrive it redraws with BAT % without collision.
            let ready = false;
            tp = await boot(dir, { showTyres: 'on', showTyreDetails: 'on', showTyreTemp: 'on', tempUnit: 'c' }, (s) => {
                if (!ready) s.tpms = {};
            });
            let pre = await tp.page(2);
            assert(pre.includes('BAT --'), 'first frame without diagnostics shows BAT --: ' + pre.join(' | '));
            checkWheelColumns(tp.calls(), 'first frame without diagnostics');
            ready = true;
            const post = await tp.page(2);
            assert(post.includes('BAT 100%'), 'redraw after diagnostics shows the BAT value: ' + post.join(' | '));
            checkWheelColumns(tp.calls(), 'redraw after diagnostics');
            console.log('M Vitals TPMS Chassis details checks passed (off = old card, on = left-aligned BAT / pressure / target / temperature, no ID, first-frame redraw).');
        }

        // issue #154: the power and torque bars show the peak as a number too, beside the marker, only where it fits
        {
            const G = require(path.join(KIT, 'gauges')), th = themes.theme('m_tricolour');
            const drawn = (w, g) => { const cv = new Canvas(1920, 720), out = [], text = cv.text.bind(cv); cv.text = (str, ...r) => { out.push(String(str)); return text(str, ...r); }; G.bar(cv, th, 0, 0, w, 92, g); return out; };
            assert(drawn(466, { label: 'Power', value: 120, unit: 'kW', max: 300, peak: 312.4, peakText: true }).includes('Peak 312'), 'the peak as a number');
            assert(!drawn(466, { label: 'Power (torque x rpm, worked out)', value: 120, unit: 'kW', max: 300, peak: 312, peakText: true }).some((x) => /Peak/.test(x)), 'left out where the label leaves no room');
            assert(!drawn(1014, { label: 'Power', value: 120, unit: 'kW', max: 300, peak: 312 }).some((x) => /Peak/.test(x)), 'not without peakText (other apps\' bars as before)');
            assert(!drawn(1014, { label: 'Power', value: 120, unit: 'kW', max: 300, peak: null, peakText: true }).some((x) => /Peak/.test(x)), 'no peak (markers off): no number');
            await b.page(0);
            const eng = await b.draw();
            assert(eng.some((x) => /^Peak \d/.test(x)), 'the Engine page shows the power / torque peaks as numbers: ' + eng.filter((x) => /Peak/.test(x)).join(' | '));
            console.log('M Vitals peak numbers checked (issue #154).');
        }
        {
            const car = await boot(dir, { demo: 'off', powerUnit: 'hp', maxPower: 600 });
            const power = async () => {
                const frame = await car.draw();
                const i = frame.findIndex((s) => /^Power(?: |$)/.test(s));
                assert(i >= 0, 'engine page has a power bar');
                return [frame[i], frame[i + 1]];
            };
            const pct = (n) => car.signals.statusVehicleDynamicEngine({ displaySportEnginePower: n });
            const direct = (n) => car.signals.displaySportPowertrain({ displaySportPowerPowertrain: n });
            const crank = (rpm, nm) => {
                car.signals.statusEngineSpeed2({ actualValueRPMEngineCrankshaft: rpm * 4 });
                car.signals.statusActualValueTorque2({ actualValueTorqueCrankshaft: 2047 + nm * 2 });
            };
            await car.page(0);
            crank(0, 0);
            pct(99);
            assert.deepStrictEqual(await power(), ['Power', '797']);
            pct(255);
            assert.deepStrictEqual(await power(), ['Power (torque x rpm)', '0']);
            pct(108);
            assert.deepStrictEqual(await power(), ['Power (torque x rpm)', '0']);
            direct(4095);
            pct(50);
            assert.deepStrictEqual(await power(), ['Power', '402']);
            direct(2147);
            pct(99);
            assert.deepStrictEqual(await power(), ['Power', '134']);
            // Max power on Auto: the car's own maximum, once it has sent one
            direct(2147); car.settings.powerUnit = 'kw'; car.settings.maxPower = 0;
            car.signals.statusVehicleDynamicEngineMaxValue({ displayMaximumValuePower: 65535, displayMaximumValueTorque: 65535 });
            car.signals.statusVehicleDynamicEngineMaxValue({ displayMaximumValuePower: 450, displayMaximumValueTorque: 850 });
            assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'sport_top.json'), 'utf8')), { kw: 450, nm: 850 }, 'kept for the next start');
            car.settings.maxPower = 600;
            car.settings.powerUnit = 'ps';
            assert.deepStrictEqual(await power(), ['Power', '136']);
            car.settings.powerUnit = 'kw';
            car.settings.maxPower = 300;
            assert.deepStrictEqual(await power(), ['Power', '100']);
            direct(2047);
            assert.deepStrictEqual(await power(), ['Power', '0']);
            direct(2017);
            assert.deepStrictEqual(await power(), ['Power', '0']);
            crank(3000, 200);
            direct(4095);
            assert.deepStrictEqual(await power(), ['Power (torque x rpm)', '63']);
            direct(2247);
            assert.deepStrictEqual(await power(), ['Power', '200']);
            car.settings.powerSource = 'calc';
            assert.deepStrictEqual(await power(), ['Power (torque x rpm)', '63']);
            car.settings.powerSource = 'sport';
            const now = Date.now;
            try {
                Date.now = () => now() + 10000;
                crank(0, 0);
                assert.deepStrictEqual(await power(), ['Power (torque x rpm)', '0']);
                direct(2097);
                assert.deepStrictEqual(await power(), ['Power', '50']);
            } finally { Date.now = now; }
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
