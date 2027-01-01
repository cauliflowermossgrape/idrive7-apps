'use strict';
// Engine Config's classic pages (ui_classic.js, logpage_classic.js): each tab drawn with every tune and in every state of the
// Data Log, on the page; each button runs what it says. No SDK or car:  node kit/tools/test_engine_config_classic.js
const assert = require('assert'), path = require('path'), Module = require('module');
const APP = path.join(__dirname, '..', '..', 'apps', 'live_adjustments'), KIT = path.join(__dirname, '..', 'runtime');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { return /^\.\/kit\//.test(r) ? path.join(KIT, r.slice(6) + '.js') : resolve.call(this, r, ...a); };
const G = require(path.join(KIT, 'gauges')), { theme } = require(path.join(KIT, 'themes')), { Recorder } = require(path.join(KIT, 'record'));
const UI = require(path.join(APP, 'ui_classic')), { Names } = require(path.join(APP, 'names'));
const PAGES = ['Exhaust Flap', 'Engine Map', 'Max Cooling', 'Burbles', 'Active Sound', 'Valet', 'xDrive', 'xDrive live', 'Data Log'];
const ran = [], acts = new Proxy({}, { get: (_, k) => (/^(map|slot|valet|cooling|asd|namesPick|namesKey|log|logValue|pinDigit)$/.test(k) ? (n) => () => ran.push(k + ':' + n) : () => ran.push(k)) });
let n = 0;
function draw(v) {
    const r = new Recorder(1600, 520, {}), words = [], text = r.text.bind(r);
    r.own = true;
    r.text = (s, ...a) => { words.push(String(s)); return text(s, ...a); };
    UI.draw(r, G, theme('m_tricolour'), Object.assign({ pages: PAGES, requested: 'OEM', confirmed: 'OEM' }, v), acts);
    r.targets.forEach((q) => assert.ok(q.x >= 0 && q.x + q.w <= 1600 && q.y >= 0 && q.y + q.h <= 520, v.page + ': ' + q.key + ' is on the page'));
    return { words, press: (key) => { ran.length = 0; const q = r.targets.find((x) => x.key === key); assert.ok(q, v.page + ' has ' + key + ': ' + r.targets.map((x) => x.key)); q.run(); return ran[0]; } };
}
const t = (name, fn) => { fn(); n++; console.log('ok   ' + name); };

t('every tab with every tune', () => ['bm3', 'mhd', 'mgf'].forEach((tuner) => PAGES.forEach((page) => draw({ page, tune: { tuner, maps: tuner === 'mgf' ? 5 : 4, map: null }, xdrive: {}, xlive: {} }))));
t('a map by its own name, its number on the button', () => {
    const d = draw({ page: 'Engine Map', tune: { tuner: 'mgf', maps: 5, map: 2 }, nameList: { map: ['', 'Pump 98'] } });
    assert.ok(d.words.indexOf('Pump 98') >= 0 && d.words.indexOf('Slot 1') >= 0);
    assert.deepStrictEqual([d.press('la_map1'), d.press('la_names')], ['map:2', 'names']);
});
t('MG Flasher: burble slots and valet', () => {
    assert.strictEqual(draw({ page: 'Burbles', tune: { tuner: 'mgf', slot: 0 } }).press('la_slot5'), 'slot:5');
    assert.strictEqual(draw({ page: 'Valet', tune: { tuner: 'mgf' } }).press('la_valet0'), 'valet:true');
});
t('BM3 burbles: the steps, Apply and Off', () => { const d = draw({ page: 'Burbles', tune: { tuner: 'bm3', targetAgg: 4.5 } }); assert.deepStrictEqual(['0', '1', '2', '3'].map((i) => d.press('la_burb' + i)), ['aggDown', 'aggUp', 'burblesApply', 'burblesOff']); });
t('the names\' keyboard: every key', () => {
    const e = new Names({ get: () => ({}), set() {} });
    e.open('bm3', 'map', 4, 1);
    const d = draw({ page: 'Engine Map', tune: { tuner: 'bm3' }, names: e.view() });
    'qwertyuiopasdfghjklzxcvbnm1234567890+- .%'.split('').concat(['shift', 'del']).forEach((k) => assert.strictEqual(d.press('la_key_' + k).toLowerCase(), 'nameskey:' + k));
    assert.deepStrictEqual([d.press('la_name3'), d.press('la_namesDone')], ['namesPick:3', 'namesDone']);
});
t('xDrive live: the highest values, Reset', () => {
    const d = draw({ page: 'xDrive live', xdrive: {}, xlive: { rear: 60, gLat: 0.4, gLong: -0.1, max: { lat: 0.91, acc: 0.44, brake: 0.98, slip: 9.4 } } });
    assert.ok(['0.91', '0.44 / -0.98', '9.4 %'].every((w) => d.words.some((x) => x.indexOf(w) >= 0))); assert.strictEqual(d.press('la_peaks'), 'peaks');
});
t('Data Log: live, recording, the choice of values, a saved log', () => {
    const vals = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => ({ k, name: k, u: 'bar', now: '1', lo: '0', hi: '2', g: [[0, 0], [1, 1]] }));
    const live = draw({ page: 'Data Log', log: { mode: 'live', rec: false, t: 0, vals, saved: 1, note: 'x' } });
    assert.deepStrictEqual(['Go', 'Vals', 'Saved'].map((k) => live.press('la_log' + k)), ['log:go', 'log:vals', 'log:saved']);
    assert.strictEqual(draw({ page: 'Data Log', log: { mode: 'live', rec: true, t: 65000, vals, saved: 1 } }).press('la_logGo'), 'log:go');
    const all = Array.from({ length: 14 }, (_, i) => ({ k: 'v' + i, name: 'Value ' + i, on: i < 3, missing: i === 9 }));
    assert.strictEqual(draw({ page: 'Data Log', log: { mode: 'vals', n: 3, most: 6, all } }).press('la_logv_v13'), 'logValue:v13');
    const qr = require(path.join(KIT, 'qr')).encode('log'), log = { file: 'x.csv', at: 1, ms: 1000, vals: vals.map((v) => ({ name: v.name, u: v.u, lo: v.lo, hi: v.hi })) };
    [null, { file: 'x.csv', qr: [] }, { file: 'x.csv', qr: [qr, qr] }].forEach((codes) => [0, 1, 2].forEach((usb) => draw({ page: 'Data Log', log: { mode: 'done', saved: 3, i: 1, code: 0, usb, codes, log } })));
    const d = draw({ page: 'Data Log', log: { mode: 'done', saved: 3, i: 1, code: 0, usb: 0, codes: { file: 'x.csv', qr: [qr, qr] }, log } });
    assert.deepStrictEqual(['Prev', 'Next', 'New', 'Del', 'Code', 'Usb'].map((k) => d.press('la_log' + k)), ['prev', 'next', 'new', 'del', 'code', 'usb'].map((k) => 'log:' + k));
});
console.log('Engine Config, classic: all ' + n + ' passed');
