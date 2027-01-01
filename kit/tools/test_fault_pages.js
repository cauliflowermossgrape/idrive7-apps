'use strict';
process.env.MGU_APP_THEME = 'modern';      // (the modern theme's pages)
// Fault Scanner's pages: the faults with the most important first, "New" and "Came back" marks, one unit's faults alone,
// Clear all asking first, no faults, the control units, and the pages that are off until switched on. A page nobody
// touches draws nothing, and what can be pressed lies on the page without overlapping. No SDK or car needed:
//   node kit/tools/test_fault_pages.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const ROOT = path.resolve(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime'), APP = path.join(ROOT, 'apps', 'dtc_scanner');

const C = (hex, st) => [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), st];
let answers = {}, hold = null;
const sent = [];
class FakeDiag {
    constructor() { this.available = true; }
    async init() { return this; }
    async functional(sid, params, o) {
        sent.push(sid);
        const m = new Map();
        if (sid === 0x14) { Object.keys(answers).forEach((a) => { m.set(Number(a), [0x54]); answers[a] = []; }); return m; }
        Object.keys(answers).forEach((a, i) => { m.set(Number(a), [0x59, 0x02, 0xFF].concat(...answers[a])); if (o && o.onReply) o.onReply(Number(a), i + 1); });
        if (hold) await hold;
        return m;
    }
    async physical(a, sid) { sent.push(sid); return null; }
}
let impl = null;
const load = Module._load;
Module._load = function (req, parent, isMain) {
    if (req === './kit/mgu') return { run: (i) => { impl = i; } };
    if (req === './kit/diag') { const real = load.call(this, path.join(KIT, 'diag'), parent, isMain); return Object.assign({}, real, { Diag: FakeDiag }); }
    if (req.startsWith('./kit/')) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};
require(path.join(APP, 'main.js'));
const { Recorder } = require(path.join(KIT, 'record'));
const themes = require(path.join(KIT, 'themes'));
let checks = 0, fails = 0;
const ok = (c, m) => { checks++; if (!c) { fails++; console.log('FAIL ' + m); } else console.log('ok   ' + m); };
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 20));

(async () => {
    const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    const S = {}; spec.settings.forEach((s) => { S[s.key] = s.default; }); S.autoScan = false; S.demo = 'off'; S.plausibility = false;
    const noop = () => {}, clicks = {}, vis = [], onChange = [];
    let loopFn = null, tab = null, scrollBy = null, cv = null, texts = [], frames = 0, sheet = null, own = true;
    await impl.start({
        log: { info: noop, warn: noop, error: noop }, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'faultpg-')), spec,
        settings: { get: (k) => S[k], onChange: (f) => onChange.push(f) }, signals: { watch: async () => ({ shutdown: async () => {} }) },
        ui: { text: noop, image: async () => { frames++; }, onClick: (b, fn) => { clicks[b] = fn; }, onVisible: (fn) => vis.push(fn), onFocus: noop, isVisible: () => true },
        theme: () => themes.theme(S.theme), hideButton: noop, onLayout: noop, onTab: (f) => { tab = f; }, onScroll: (f) => { scrollBy = f; },
        canvas: (w, h) => {
            cv = new Recorder(w, h); cv.own = own; cv.hits = []; texts = [];
            const tx = cv.text.bind(cv), tg = cv.target.bind(cv);
            cv.text = (s, x, y, z, c, o) => { texts.push({ s: String(s), x, y }); return tx(s, x, y, z, c, o); };
            cv.target = (x, y, w2, h2, fn, key, r, look) => { cv.hits.push({ x, y, w: w2, h: h2, fn, key }); return tg(x, y, w2, h2, fn, key, r, look); };
            return cv;
        },
        loop: (n, f, fn) => { loopFn = fn; return { kick: noop }; }, settingsRow: noop, sheet: (s) => { sheet = s; return true; },
    });
    vis.forEach((f) => f('MAIN', true)); await tick();
    const all = () => texts.map((t) => t.s).join(' | ');
    const draw = async () => { let r = 0; for (let i = 0; i < 200 && !r; i++) r = await loopFn(); return all(); };
    const press = async (key) => { const h = cv.hits.find((x) => x.key === key); if (!h) throw new Error('nothing to press: ' + key + ' (' + cv.hits.map((x) => x.key) + ')'); h.fn(); await tick(); return draw(); };
    const codes = () => texts.filter((t) => /^[0-9A-F]{6}$/.test(t.s)).sort((a, b) => a.y - b.y).map((t) => t.s);
    const tidy = (what) => {
        const l = cv.hits, off = l.filter((h) => h.x < 0 || h.y < 40 || h.x + h.w > 1600 || h.y + h.h > 520);
        const over = l.filter((a, i) => l.some((b, j) => j > i && a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1));
        ok(!off.length && !over.length && new Set(l.map((h) => h.key)).size === l.length, what + ': all ' + l.length + ' things to press on the page, none over another ' + off.concat(over).map((h) => h.key));
    };

    let t = await draw();
    ok(/Ready to scan/.test(t) && cv.hits.length === 1, 'nothing scanned yet: one button, Scan now');
    answers = { 0x78: [C('8012C0', 0x08)], 0x63: [C('B7F81A', 0x01)], 0x12: [C('102A5A', 0x09), C('102A63', 0x08)], 0x29: [C('48069A', 0x08)], 0x18: [C('231802', 0x20)],
        0x30: [C('4823E8', 0x04)], 0x40: [C('801CE5', 0x80), C('CD990B', 0x09)], 0x5D: [] };
    let let_go; hold = new Promise((r) => { let_go = r; });
    await press('scan');
    t = all();
    ok(/Scanning/.test(t) && /\b8\b/.test(t) && !cv.hits.length, 'scanning: how many units have answered, nothing to press');
    const f0 = frames; await loopFn(); await loopFn(); ok(frames === f0, 'the scan page draws at its own pace, not on every look');
    hold = null; let_go(); await tick(60); t = await draw();
    ok(codes().join() === '102A5A,B7F81A,801CE5,4823E8,48069A,102A63,8012C0,231802', 'first what is there now (engine before radio), the warning light, pending, stored (brakes, engine, climate), history (' + codes() + ')');
    ok(/9 faults/.test(t) && /3 active/.test(t) && !/New|Came back/.test(t), 'the head counts them; no marks on a first scan');
    tidy('the list');
    let r = 0; const f1 = frames; for (let i = 0; i < 20; i++) r = await loopFn();
    ok(frames === f1 && r === 250, 'nobody touches the page: 20 looks, nothing drawn, each says to rest 250 ms');
    ok(scrollBy(400) === true, 'the list scrolls'); for (let i = 0; i < 80; i++) { await loopFn(); await tick(8); }
    ok(codes().pop() === 'CD990B' && /BMW: can be ignored/.test(all()), 'what BMW says to ignore is last');
    const f2 = frames; await loopFn(); ok(frames === f2, 'and the list at rest again draws nothing');
    ok(scrollBy(400) === false, 'no further than its end'); scrollBy(-999); for (let i = 0; i < 80; i++) { await loopFn(); await tick(8); }

    const n0 = sent.length; t = await press('fault18:102A5A:fault');
    ok(/Clearing will not/.test(t) && /Warning light/.test(t) && !/Raw data/.test(t) && sent.length === n0, 'a fault opened: what it means, nothing read');
    tidy('a fault'); t = await press('dback'); ok(/9 faults/.test(t), 'Back: the list');
    await press('phone'); ok(sheet && /102A5A/.test(sheet.contents().join()), 'Send to phone: the report');

    tab(1); t = await draw();
    ok(/8 control units/.test(t) && /7 with faults/.test(t) && cv.hits.length === 7, 'control units: those with faults can be pressed');
    tidy('the units'); t = await press('ecu18');
    ok(codes().join() === '102A5A,102A63' && cv.hits.some((h) => h.key === 'all'), 'one unit: its faults alone'); tidy('one unit');
    t = await press('all'); ok(/9 faults/.test(t), 'All units: all of them again');

    t = await press('clear'); ok(/Clear all 9 faults\?/.test(t) && sent.indexOf(0x14) < 0, 'Clear all asks first, nothing sent'); tidy('the question');
    t = await press('no'); ok(/9 faults/.test(t) && sent.indexOf(0x14) < 0, 'Cancel: nothing cleared');
    await press('clear'); await press('yes'); await tick(1700); t = await draw();
    ok(sent.indexOf(0x14) >= 0 && /No faults/.test(t) && /8 control units checked/.test(t), 'cleared and scanned again: no faults'); tidy('no faults');
    await tick(5); answers = Object.assign({}, answers, { 0x12: [C('102A5A', 0x08)], 0x40: [C('801CE6', 0x08)], 0x63: [C('B7F81B', 0x09)] });
    await press('scan'); await tick(60); t = await draw();
    ok(codes().join() === 'B7F81B,102A5A,801CE6' && /1 came back/.test(t) && /2 new/.test(t), 'later: active first, then the one that came back, then a new one (' + codes() + ')');
    ok(texts.filter((x) => x.s === 'Came back').length === 1 && texts.filter((x) => x.s === 'New').length === 2, 'each marked in its row');
    t = await press('fault18:102A5A:fault'); ok(/Came back/.test(t) && /Cleared/.test(t), 'its page says so, and when it was cleared');

    tab(2); t = await draw(); ok(!/Check Control/.test(t) && /Came back/.test(t), 'Check Control, Bus and Plausibility: no tabs while off');
    S.checkControl = S.bus = true; onChange.forEach((f) => f('bus')); tab(2); t = await draw();
    ok(/No active Check Control messages/.test(t), 'switched on: Check Control');
    tab(3); await draw(); S.bus = false; onChange.forEach((f) => f('bus')); t = await draw();
    ok(/3 faults/.test(t), 'the page shown switched off: back to the faults');
    for (const id of themes.ids()) { S.theme = id; onChange.forEach((f) => f('theme')); await draw(); ok(require(path.join(KIT, 'look')).C.accent.length === 7, 'drawn in ' + id); }

    own = false; onChange.forEach((f) => f()); t = await draw();
    ok(!cv.hits.length && /3 faults/.test(t), 'without the GPU renderer: the same page, the bar has the buttons');
    console.log('fault pages: ' + checks + ' checks, ' + fails + ' failed');
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
