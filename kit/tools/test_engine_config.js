'use strict';

// Engine Config's pages, names and Data Log (apps/live_adjustments) without an SDK, build or car:
//   pages    every page drawn on the recorder, its targets on the screen and none over another; what a press runs;
//   motion   the blade, the valves and the map change by the clock; still when nothing changes;
//   names    typed, kept per tuner; an own keyboard
//   meter    a fake engine unit read through its replies: probing, scaling, refusals, silence, read requests only;
//   logger   the last 5 kept, the file read back, no values = no log;
//   codes    the QR codes hold the whole log (digits -> bytes -> values); the pictures' file is complete.
//   node kit/tools/test_engine_config.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..'), APP = path.join(ROOT, 'apps', 'live_adjustments'), KIT = path.join(ROOT, 'kit', 'runtime');
const load = Module._load;
Module._load = function (req, parent, isMain) {
    if (req.startsWith('./kit/')) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};
const app = (f) => require(path.join(APP, f));
const UI = app('ui'), PICS = app('pics'), phonelog = app('phonelog');
const { Motion, BURN_MS } = app('motion'), { Names, MAX } = app('names'), { Meter, VALUES, RAW } = app('meter'), { Logger, KEEP } = app('logger'), { DataLog } = app('datalog');
const G = require(path.join(KIT, 'gauges')), { theme } = require(path.join(KIT, 'themes')), { Recorder } = require(path.join(KIT, 'record'));
const { check } = require(path.join(KIT, 'readonly-diag'));

const quiet = { info() {}, warn() {}, error() {} };
let n = 0, bad = 0;
async function t(name, fn) { n++; try { await fn(); } catch (e) { bad++; console.log('FAIL  ' + name + ' :: ' + (e && e.stack || e)); } }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-config-'));
process.on('exit', () => { if (fs.rmSync) fs.rmSync(tmp, { recursive: true, force: true }); });     // (the car's Node 8 has no rmSync)

const ALL = ['Engine Map', 'Burbles', 'Max Cooling', 'Exhaust Flap', 'Active Sound', 'Valet', 'xDrive', 'xDrive live', 'Data Log'];
const TUNE = {
    bm3: { tuner: 'bm3', maps: 4, map: 2, mapConfirmed: true, burbles: '4.5', targetAgg: 4.5, asd: 'ON' },
    mhd: { tuner: 'mhd', maps: 4, map: 1, info: { name: 'Stage 2', maps: [1, 2, 3, 4].map((i) => ({ fuel: '9' + i, power: 100 + i })) }, cooling: 'OFF', rpm: 800, minCoolingRpm: 500 },
    mgf: { tuner: 'mgf', maps: 5, map: 5, slot: 0, cooling: null, valet: true },
};
/** draws a page; -> { targets: { key: run }, texts, chosen } */
function shot(page, tuner, more) {
    const ran = [], acts = {};
    ['oem', 'open', 'close', 'drive', 'names', 'burblesApply', 'burblesOff', 'aggDown', 'aggUp', 'xdriveOn', 'xdriveOff', 'pinBack', 'namesDone', 'peaks'].forEach((k) => { acts[k] = () => ran.push(k); });
    ['map', 'slot', 'cooling', 'asd', 'valet', 'aggSet', 'pinDigit', 'namesPick', 'namesKey', 'log', 'logValue'].forEach((k) => { acts[k] = (v) => () => ran.push(k + ':' + v); });
    const cv = new Recorder(UI.W, UI.H, { textScale: 1.164 }), targets = {}, texts = [], target = cv.target.bind(cv), text = cv.text.bind(cv);
    cv.own = true;
    cv.target = (x, y, w, h, run, key, r, look) => { assert.ok(!targets[key], 'two targets ' + key); targets[key] = { x, y, w, h, run }; return target(x, y, w, h, run, key, r, look); };
    cv.text = (s, ...a) => { texts.push(String(s)); return text(s, ...a); };
    UI.draw(cv, G, theme('m_tricolour'), Object.assign({ pages: ALL, page, tune: Object.assign({}, TUNE[tuner]), requested: 'OEM', confirmed: 'UNKNOWN' }, more), acts);
    assert.ok(cv.n > 100);
    return { targets, texts: texts.join('|'), ran, keys: Object.keys(targets) };
}

(async () => {
    const xdrive = { mode: 'AWD', modeFrom: 'dsc', onAvailable: false, checks: [{ label: 'Ignition on', ok: true }, { label: 'x', ok: null }], index: '0F1A30', tested: true, torque: { actual: 120 } };
    const live = { mode: 'live', rec: false, t: 0, saved: 2, note: '', vals: VALUES.slice(0, 6).map((v) => ({ name: v.name, u: v.u, now: '1', lo: '0', hi: '2', g: [[0, 0], [1, 1]] })) };
    const names = () => { const o = { mapNames: {} }, x = new Names({ get: (k) => o[k], set: (k, v) => { o[k] = v; } }); x.o = o; return x; };

    await t('every page of every tune: targets on the page, none over another, all with a run', () => {
        const nm = names(); nm.open('mgf', 'map', 5, 0);
        const pin = { mode: 'enter', title: 'Enter PIN', digits: 1, len: 4, wait: 0, msg: '' };
        const states = [];
        for (const u of ['bm3', 'mhd', 'mgf']) for (const p of ALL) states.push([p, u, { xdrive, xlive: {}, log: live }]);
        states.push(['Engine Map', 'bm3', { pin }], ['Engine Map', 'mgf', { names: nm.view() }], ['xDrive live', 'bm3', { xdrive, xlive: { rear: 60, gLat: 2, gLong: -3, steer: 1, yaw: 2, wheels: { FL: 1, FR: -9, RL: 4, RR: null }, axle: 1 } }],
            ['Data Log', 'bm3', { log: { mode: 'vals', n: 2, most: 6, all: VALUES.map((v, i) => ({ k: v.k, name: v.name, on: i < 2, missing: i === 3 })) } }]);
        for (const [p, u, more] of states) {
            const s = shot(p, u, more), l = s.keys.map((k) => Object.assign({ k }, s.targets[k]));
            l.forEach((a, i) => {
                assert.ok(a.x >= 0 && a.y >= 38 && a.x + a.w <= 1600 && a.y + a.h <= 520, p + ' ' + a.k + ' outside');
                assert.strictEqual(typeof a.run, 'function', a.k);
                l.slice(i + 1).forEach((b) => assert.ok(a.x + a.w <= b.x + 1 || b.x + b.w <= a.x + 1 || a.y + a.h <= b.y + 1 || b.y + b.h <= a.y + 1, p + ' ' + u + ': ' + a.k + ' over ' + b.k));
            });
        }
    });
    await t('a row runs its own command: maps from 1, slots from 0, on / off', () => {
        const press = (s, k) => { s.targets[k].run(); return s.ran.pop(); };
        let s = shot('Engine Map', 'bm3'); assert.deepStrictEqual(['la_map0', 'la_map3', 'la_names'].map((k) => press(s, k)), ['map:1', 'map:4', 'names']); assert.ok(!s.targets.la_map4);
        s = shot('Engine Map', 'mgf'); assert.strictEqual(press(s, 'la_map4'), 'map:5'); assert.ok(/Slot 4 · accepted by the DME/.test(s.texts), s.texts);
        s = shot('Burbles', 'mgf'); assert.strictEqual(press(s, 'la_slot5'), 'slot:5');
        s = shot('Burbles', 'bm3'); assert.deepStrictEqual(['la_agg1', 'la_agg12', 'la_burb0', 'la_burb1', 'la_burb2', 'la_burb3'].map((k) => press(s, k)), ['aggSet:1', 'aggSet:12', 'aggDown', 'aggUp', 'burblesApply', 'burblesOff']);
        s = shot('Max Cooling', 'mhd'); assert.deepStrictEqual([press(s, 'la_coolingOn'), press(s, 'la_coolingOff')], ['cooling:true', 'cooling:false']);
        s = shot('Active Sound', 'bm3'); assert.deepStrictEqual([press(s, 'la_asdOn'), press(s, 'la_asdOff')], ['asd:true', 'asd:false']);
        s = shot('Valet', 'mgf'); assert.deepStrictEqual([press(s, 'la_valetOn'), press(s, 'la_valetOff')], ['valet:true', 'valet:false']);
        s = shot('Exhaust Flap', 'bm3'); assert.deepStrictEqual(['la_OEM', 'la_OPEN', 'la_CLOSED', 'la_DRIVE'].map((k) => press(s, k)), ['oem', 'open', 'close', 'drive']);
    });
    await t('while a command is out nothing else can be pressed, and its row is the one lit', () => {
        const busy = (u, want) => ({ tune: Object.assign({}, TUNE[u], { busy: true, want }) });
        assert.deepStrictEqual(shot('Engine Map', 'bm3', busy('bm3', { map: 4 })).keys, ['la_names']);
        const c = UI.choices(Object.assign({ page: 'Engine Map' }, busy('bm3', { map: 4 }))); assert.deepStrictEqual([c.sel, c.send], [3, 3]);
        assert.deepStrictEqual(shot('Max Cooling', 'mhd', busy('mhd', { cooling: 'ON' })).keys, []);
        const v = UI.choices(Object.assign({ page: 'Valet' }, busy('mgf', { valet: false }))); assert.deepStrictEqual([v.sel, v.send], [1, 1]);
    });
    await t('not known: no row is lit', () => { ['Engine Map', 'Max Cooling', 'Valet', 'Active Sound'].forEach((page) => assert.strictEqual(UI.choices({ page, tune: { tuner: 'mgf', maps: 5 } }).sel, null, page)); });
    await t('the DME\'s answer is on the page, and a refusal', () => {
        assert.ok(/Map 2 · read from the DME/.test(shot('Engine Map', 'bm3').texts));
        assert.ok(/Map 1 · accepted by the DME/.test(shot('Engine Map', 'mhd').texts));
        assert.ok(/Not available on this car/.test(shot('Engine Map', 'bm3', { tune: Object.assign({}, TUNE.bm3, { note: 'Not available on this car', noteType: 'warn' }) }).texts));
        assert.ok(/The engine light may flash/.test(shot('Engine Map', 'mhd').texts));
        assert.ok(/Flap open · read from the DME/.test(shot('Exhaust Flap', 'bm3', { requested: 'OPEN', confirmed: 'OPEN' }).texts));
        assert.ok(!/Flap open ·/.test(shot('Exhaust Flap', 'bm3', { requested: 'OPEN', confirmed: 'OPEN', simulated: true }).texts));
    });
    await t('xDrive live: the highest, and its reset', () => {
        const s = shot('xDrive live', 'bm3', { xdrive, xlive: { gLat: 0.1, gLong: 0.1, max: { lat: 0.92, acc: 0.41, brake: 1.03, slip: 9.6 } } });
        assert.deepStrictEqual(s.keys, ['la_peaks']); s.targets.la_peaks.run(); assert.deepStrictEqual(s.ran, ['peaks']);
        assert.ok(/0\.92/.test(s.texts) && /0\.41 \/ -1\.03/.test(s.texts) && /9\.6 %/.test(s.texts), s.texts);
    });
    await t('xDrive: on only where the car can, asked twice', () => {
        assert.deepStrictEqual(shot('xDrive', 'bm3', { xdrive }).keys, ['la_xdOff']);
        assert.ok(/ignition cycle/.test(shot('xDrive', 'bm3', { xdrive: Object.assign({}, xdrive, { mode: 'RWD' }) }).texts));
        const s = shot('xDrive', 'bm3', { xdrive: Object.assign({}, xdrive, { mode: 'RWD', onAvailable: true, confirmWhat: 'on' }) });
        assert.deepStrictEqual(s.keys, ['la_xdOn', 'la_xdOff']); assert.ok(/Press again/.test(s.texts));
        assert.deepStrictEqual(shot('xDrive', 'bm3', { xdrive: Object.assign({}, xdrive, { busy: true }) }).keys, []);
    });
    await t('the pictures: every page\'s car in every colour, all parts there; the BMW marks\' licence in the credits', () => {
        ['map', 'burb', 'flap', 'cool', 'snd', 'val', 'xd', 'top'].forEach((v) => { PICS.COLOURS.forEach((c) => { const p = PICS.car(v, c); assert.ok(p && p.pic.w <= 1024 && p.pic.h <= 1024 && p.x + p.W <= 1000 && p.y + p.H <= 476, v + ' ' + c); }); });
        ['map', 'burb', 'cool', 'flap', 'xd', 'top'].forEach((v) => assert.ok(PICS.points[v].length > 10, v));
        ['map.lamp', 'val.lamp', 'valve', 'flame', 'logo.bm3', 'logo.mhd', 'logo.mgf'].forEach((k) => assert.ok(PICS.get(k), k));
        const d = PICS.car('map', 'red').pic.load(), p = PICS.car('map', 'red').pic; assert.strictEqual(d.length, p.w * p.h * 4);
        for (let i = 0; i < d.length; i += 4) if (d[i] > d[i + 3] + 1 || d[i + 1] > d[i + 3] + 1) assert.fail('not premultiplied at ' + i);
        const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8'); assert.ok(/twr422 · CC BY 4\.0/.test(main) && /creativecommons\.org\/licenses\/by\/4\.0/.test(main));
    });

    await t('motion: the blade slides to the new row and stops; a new page starts still', () => {
        const m = new Motion(), v = (map, page) => ({ page: page || 'Engine Map', tune: { tuner: 'bm3', maps: 4, map } });
        let r = m.step(v(1), 1000, 0, true); assert.deepStrictEqual([r.fx.pos, r.fx.show, r.soon], [0, 1, false]);
        r = m.step(v(4), 1032, 0, true); assert.ok(r.fx.pos > 0 && r.fx.pos < 3 && r.soon && r.fx.sweep >= 0);
        let last = r.fx.pos; for (let i = 1064; i < 3000; i += 32) { r = m.step(v(4), i, 0, true); assert.ok(r.fx.pos >= last); last = r.fx.pos; }
        assert.deepStrictEqual([r.fx.pos, r.fx.sweep, r.fx.lamp, r.soon], [3, 0, 0, false]);
        r = m.step(v(2), 3100, 0, false); assert.deepStrictEqual([r.fx.pos, r.soon, r.fx.lamp], [1, false, 0], 'animations off');
        r = m.step(v(2, 'Exhaust Flap'), 3132, 1, true); r = m.step(v(2, 'Exhaust Flap'), 3532, 1, true); assert.ok(r.fx.angle > 0.2 && r.fx.angle < 0.8 && r.soon); r = m.step(v(2, 'Exhaust Flap'), 4200, 1, true); assert.strictEqual(r.fx.angle, 1);
    });
    await t('motion: the flames on Burbles rest after a while, and play again with another choice', () => {
        const m = new Motion(), v = (slot) => ({ page: 'Burbles', tune: { tuner: 'mgf', maps: 5, slot } });
        let r; for (let i = 1000; i <= 1000 + BURN_MS - 100; i += 100) r = m.step(v(3), i, 0, true);
        assert.ok(r.soon && r.fx.burning);
        r = m.step(v(3), 1100 + BURN_MS, 0, true); assert.deepStrictEqual([r.soon, r.fx.burning], [false, false]);
        for (let i = 1200; i < 4000; i += 100) r = m.step(v(4), i + BURN_MS, 0, true); assert.ok(r.soon && r.fx.burning);
        assert.strictEqual(new Motion().step(v(0), 1000, 0, true).fx.burning, false, 'slot 0: none');
    });
    await t('meter: a round of reads no more than ten times a second', async () => {
        let clock = 0; const waits = [], m = new Meter({ link: async () => ({}), log: quiet, now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; if (waits.length > 5) m.want([]); } });
        m.once = async () => { m.reads++; clock += waits.length === 3 ? 180 : 30; };
        m.want(['rpm']); await new Promise((r) => setTimeout(r, 20));
        assert.deepStrictEqual(waits, [70, 70, 70, 5, 70, 70]);
    });
    await t('motion: the first map read at start is no change', () => { const m = new Motion(), v = (map) => ({ page: 'Engine Map', tune: { tuner: 'bm3', maps: 4, map } }); m.step(v(null), 1, 0, true); const r = m.step(v(2), 40, 0, true); assert.strictEqual(r.fx.lamp, 0); assert.strictEqual(m.step(v(2), 500, 0, true).fx.lamp, 0); });

    await t('names: typed per tuner, capital first, no longer than ' + MAX + ', shown on the rows', () => {
        const x = names(); x.open('bm3', 'map', 4, 1);
        'stage 2'.split('').forEach((k) => x.key(k)); x.pick(2); x.key('9'); x.key('8'); x.key('5'); x.key('del'); x.done();
        assert.deepStrictEqual(x.o.mapNames, { bm3: { map: ['Stage 2', '', '98', ''] } }); assert.strictEqual(x.view(), null);
        x.open('mgf', 'burb', 6, 0); x.key('shift'); x.key('a'); for (let i = 0; i < 30; i++) x.key('b'); x.done();
        assert.strictEqual(x.o.mapNames.mgf.burb[0].length, MAX); assert.deepStrictEqual(x.list('bm3').map.slice(0, 1), ['Stage 2']);
        const s = shot('Engine Map', 'bm3', { nameList: x.list('bm3') }); assert.ok(/Stage 2/.test(s.texts) && /Map 2/.test(s.texts));
        x.open('bm3', 'map', 4, 1); const e = shot('Engine Map', 'bm3', { names: x.view() }); ['q', '0', ' ', 'del', 'shift', '%'].forEach((k) => assert.ok(e.targets['la_key_' + k], k));
        assert.deepStrictEqual(new Names({ get: () => ({ bm3: { map: 'x' } }), set() {} }).list('bm3'), { map: [], burb: [] });
    });

    /* the engine unit: did -> bytes, or null: refused */
    const unit = (dids, pids) => {
        const sent = [], miss = {};
        const answer = (sid, data) => {
            sent.push([sid].concat(data)); check(0x12, sid, data, false);
            if (link.dead) return null;
            if (sid === 1) return pids && pids[data[0]] ? [0x41, data[0]].concat(pids[data[0]]) : [0x7F, 1, 0x12];
            const out = [0x62]; for (let i = 0; i < data.length; i += 2) { const d = dids[data[i] * 256 + data[i + 1]]; if (d) out.push(data[i], data[i + 1], ...d); }
            return out.length > 1 ? out : [0x7F, 0x22, 0x31];
        };
        const link = { available: true, sent, silent: () => !!miss.on, wake: () => { miss.on = false; }, miss, read: async (e, d) => answer(0x22, [d >> 8, d & 255]), readMany: async (e, l) => answer(0x22, [].concat(...l.map((d) => [d >> 8, d & 255]))), physical: async (e, sid, d) => answer(sid, d) };
        return link;
    };
    const meter = (link, now) => new Meter({ link: async () => link, log: quiet, now: now || Date.now });
    const w = (v) => [(v >> 8) & 255, v & 255];
    await t('meter: BMW\'s readings scaled; several in one request; the slow ones rarely', async () => {
        let time = 1000;
        const l = unit({ 0x4807: w(9640), 0x4205: w(29120), 0x4201: w(25600), 0x5889: w(3523), 0x59FA: [0xF4], 0x5805: w(3652), 0x5822: [160], 0x4AB1: w(12345) }), m = meter(l, () => time);
        m.keys = ['rpm', 'boost', 'lambda', 'ign', 'coolant', 'oil', 'speed']; await m.once(); l.sent.length = 0; time += 100; await m.once();
        assert.deepStrictEqual([m.value('rpm'), m.value('ign'), m.value('oil')], [4820, -9, 100]);
        assert.ok(Math.abs(m.value('boost') - 1.275) < 1e-9 && Math.abs(m.value('lambda') - 0.86) < 1e-3 && Math.abs(m.value('coolant') - 92.06) < 1e-6 && Math.abs(m.value('speed') - 123.45) < 1e-9);
        assert.strictEqual(l.sent.length, 1, 'one request a round'); assert.strictEqual(l.sent[0].length, 11, 'without the slow ones');
        time += 5000; assert.strictEqual(m.value('rpm'), null, 'an old value is no value');
    });
    await t('meter: another unit\'s identifiers, then OBD-II; what is not there stays empty', async () => {
        const m = meter(unit({ 0x57C1: w(20480), 0x4402: w(200) }, { 0x33: [101], 0x0C: w(3280), 0x34: [0x80, 0, 0x80, 0] })); m.keys = ['boost', 'oil', 'rpm', 'lambda', 'knock', 'torque']; await m.once();
        assert.ok(Math.abs(m.value('boost') - 0.59) < 1e-9); assert.deepStrictEqual([m.value('oil'), m.value('rpm'), m.value('lambda'), m.value('knock'), m.missing('knock'), m.missing('rpm')], [102, 820, 1, null, true, false]);
    });
    await t('meter: silence is not "not there"; out of range is no value; 65535 no lambda', async () => {
        const l = unit({ 0x4807: w(30000), 0x5889: w(65535) }), m = meter(l); m.keys = ['rpm']; l.dead = true; await m.once(); assert.strictEqual(m.missing('rpm'), false);
        l.dead = false; m.keys = ['rpm', 'lambda']; await m.once(); assert.deepStrictEqual([m.value('rpm'), m.value('lambda')], [null, null]);
    });
    await t('meter: nothing read unless wanted and allowed', async () => {
        const l = unit({ 0x4807: w(2000) }); let may = false; const m = new Meter({ link: async () => l, log: quiet, may: () => may, sleep: () => new Promise((r) => setTimeout(r, 2)) });
        m.want([]); m.want(['rpm']); await new Promise((r) => setTimeout(r, 30)); assert.strictEqual(l.sent.length, 0); may = true; await new Promise((r) => setTimeout(r, 30)); assert.ok(l.sent.length > 1); m.want([]); await new Promise((r) => setTimeout(r, 10)); const k = l.sent.length; await new Promise((r) => setTimeout(r, 20)); assert.strictEqual(l.sent.length, k);
    });
    await t('meter: every value has a source and a range', () => VALUES.forEach((v) => { v.of.forEach((o) => assert.ok(RAW[o] && RAW[o].length, o)); assert.ok(v.ok[0] <= v.g[0] && v.ok[1] >= v.g[1]); }));

    let time = Date.UTC(2026, 0, 2, 10, 0, 0);
    const logger = new Logger({ dir: path.join(tmp, 'logs'), log: quiet, now: () => time, space: (cb) => cb(5000), usb: () => path.join(tmp, 'usb') });
    const cols = [{ name: 'Engine speed', u: 'rpm', d: 0 }, { name: 'Boost', u: 'bar', d: 2 }];
    const record = (rows) => { assert.strictEqual(logger.start(cols), null); for (let i = 0; i < rows; i++) { time += 100; logger.row([1000 + i, i % 7 ? i / 100 : null]); } logger.stop(); time += 2000; };
    await t('logger: the last ' + KEEP + ' stay, the oldest goes', () => {
        for (let i = 0; i < KEEP + 3; i++) record(20 + i);
        const l = logger.list(); assert.strictEqual(KEEP, 5); assert.deepStrictEqual(l.map((x) => x.rows), [27, 26, 25, 24, 23]); assert.strictEqual(fs.readdirSync(path.join(tmp, 'logs')).length, 10);
    });
    await t('logger: nothing came: no log, the old ones stay', () => { logger.start(cols); for (let i = 0; i < 20; i++) { time += 100; logger.row([null, null]); } logger.stop(); assert.strictEqual(logger.list().length, 5); assert.ok(/No values/.test(logger.message)); time += 2000; });
    await t('logger: read back as recorded; copied to the stick', async () => {
        const f = logger.list()[0], r = logger.read(f.file); assert.strictEqual(r.rows.length, 27); assert.deepStrictEqual(r.rows[8], [900, 1008, 0.08]); assert.deepStrictEqual(r.rows[7], [800, 1007, null]);
        fs.mkdirSync(path.join(tmp, 'usb')); await new Promise((res) => logger.toUsb(f.file, (line, done) => { assert.ok(done, line); res(); })); assert.ok(fs.existsSync(path.join(tmp, 'usb', 'EngineConfig', f.file)));
        assert.strictEqual(logger.read('../x.csv'), null);
    });

    /** the phone page's way back: digits -> bytes -> { head, values } */
    const back = (codes) => {
        const parts = codes.map((d) => { const out = []; for (let i = 7; i < d.length; i += 15) { const s = d.slice(i, i + 15), k = [0, 3, 5, 8, 10, 13, 15].indexOf(s.length); assert.ok(k > 0); const b = Buffer.alloc(k); b.writeUIntBE(Number(s), 0, k); out.push(b); } return Buffer.concat(out); });
        const z = zlib.inflateRawSync(Buffer.concat(parts)), e = z.indexOf(10), h = JSON.parse(z.slice(0, e).toString()); let i = e + 1;
        return { h, v: h.c.map((c) => { let last = 0; return Array.from({ length: h.n }, () => { let k = 1, x = 0, b; do { b = z[i++]; x += (b & 127) * k; k *= 128; } while (b & 128); last += x % 2 ? -(x + 1) / 2 : x / 2; return last * c[2]; }); }) };
    };
    await t('codes: a short log whole in one code, a long one in at most ' + phonelog.MAX_PARTS, () => {
        const qr = require(path.join(KIT, 'qr')), enc = qr.encode, got = []; qr.encode = (b, o) => { got.push(o.digits); return { size: 1 }; };
        try {
            const mk = (k) => ({ at: time, ms: (k - 1) * 100, cols, rows: Array.from({ length: k }, (_, i) => [i * 100, 1000 + Math.round(900 * Math.sin(i / 9)), Math.round(120 * Math.sin(i / 20)) / 100]) });
            const a = mk(300), c = phonelog.codes(a); assert.strictEqual(c.qr.length, 1); assert.strictEqual(c.hz, 10);
            const b = back(got); a.rows.forEach((r, i) => { assert.ok(Math.abs(b.v[0][i] - r[1]) < 1e-9 && Math.abs(b.v[1][i] - r[2]) < 1e-9, 'row ' + i); });
            got.length = 0; const l = phonelog.codes(mk(18000)); assert.ok(l.qr.length > 1 && l.qr.length <= phonelog.MAX_PARTS); assert.strictEqual(back(got).h.hz, l.hz);
        } finally { qr.encode = enc; }
    });

    await t('Data Log: a recording from start to the saved page, its codes, delete asked twice', async () => {
        const set = {}; let vals = { rpm: 900, boost: 0.1 };
        const m = { want(k) { this.k = k; }, value: (k) => (vals && vals[k] !== undefined ? vals[k] : null), missing: () => false };
        let runs = false;
        const d = new DataLog({ meter: m, logger, get: (k) => set[k], set: (k, v) => { set[k] = v; }, now: () => time, run: (on) => { runs = on; } });
        assert.strictEqual(d.active, false); d.show(true); assert.strictEqual(runs, true); d.show(false); assert.strictEqual(runs, false, 'no timer while hidden'); d.show(true); assert.deepStrictEqual(m.k, ['rpm', 'boost', 'lambda', 'ign', 'iat', 'coolant']);
        vals = null; d.act('go'); assert.ok(!d.recording && /No values/.test(d.view().note)); vals = { rpm: 900, boost: 0.1 };
        ['lambda', 'ign', 'iat', 'coolant'].forEach((k) => d.toggle(k)); assert.deepStrictEqual(set.logValues, ['rpm', 'boost']);
        d.act('go'); assert.ok(d.recording); d.show(false); assert.ok(d.active && runs, 'goes on over the other pages');
        for (let i = 0; i < 50; i++) { time += 100; vals = { rpm: 900 + i * 10, boost: i / 50 }; d.tick(); } d.show(true);
        assert.deepStrictEqual([d.view().vals[0].lo, d.view().vals[0].hi], ['900', '1390']); d.act('go');
        let v = d.view(); assert.strictEqual(v.mode, 'done'); assert.strictEqual(v.saved, 5); assert.deepStrictEqual(v.log.vals[1], { name: 'Boost', u: 'bar', lo: '0.00', hi: '0.98' }); assert.deepStrictEqual(m.k, []); assert.strictEqual(runs, false);
        await new Promise((r) => setTimeout(r, 1500)); v = d.view(); assert.ok(v.codes && v.codes.qr.length === 1);
        const s = shot('Data Log', 'bm3', { log: v }); ['la_logNew', 'la_logDel', 'la_logUsb', 'la_logNext'].forEach((k) => assert.ok(s.targets[k], k));
        d.act('del'); assert.strictEqual(logger.list().length, 5); d.act('del'); assert.strictEqual(logger.list().length, 4);
        d.act('new'); d.act('go'); time += 100; d.tick(); vals = null; for (let i = 0; i < 320; i++) { time += 100; d.tick(); } assert.ok(!d.recording, 'ends without values'); assert.ok(/no values/i.test(d.view().note));
    });

    console.log('Engine Config pages and log: ' + (bad ? bad + ' of ' + n + ' FAILED' : 'all ' + n + ' passed'));
    process.exit(bad ? 1 : 0);
})();
