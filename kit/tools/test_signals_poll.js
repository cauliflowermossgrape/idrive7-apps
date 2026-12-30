'use strict';
// kit/signals: a watch's re-read (opts.pollMs) stops when the watch is shut down (it went on asking a proxy that was
// shut down; the Fault Scanner and Service now shut their cluster watches when their page is left). No SDK, fake
// native module; Node 8 too:
//   node kit/tools/test_signals_poll.js
const path = require('path');
const Module = require('module');
let gets = 0, shut = 0;
const fake = {
    buildProxy: async () => ({
        init: async () => {}, subscribeToAvailability: (fn) => fn(true), subscribe: () => {}, isAvailable: () => true,
        getValue: async () => { gets++; return {}; }, shutdown: () => { shut++; },
    }),
};
// the interface's config, as build.py puts it next to the app (a made-up interface: one field with a getter)
const fs = require('fs');
const readFile = fs.readFileSync;
fs.readFileSync = function (f) {
    if (/de_test_Poll\.json$/.test(String(f))) return JSON.stringify({ fields: { value: { getter: true } } });
    return readFile.apply(this, arguments);
};
const load = Module._load;
Module._load = function (req, parent, isMain) { return req === 'someip' ? fake : load.call(this, req, parent, isMain); };
const signals = require(path.join(__dirname, '..', 'runtime', 'signals'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL ' + m); } };
(async () => {
    const w = await signals.watch('de.test.Poll', '1', { value: () => {} }, null, { pollMs: 20 });
    ok(!w.error, 'watched (' + w.error + ')');
    await sleep(120);
    const before = gets;
    ok(before >= 3, 'polled while watched (' + before + ')');
    // held by the sleep guard: no reads; released: on again
    let held = true;
    signals.holdPolls(() => held);
    await sleep(30); const h = gets; await sleep(120);
    ok(gets === h, 'held: no reads (' + h + ' -> ' + gets + ')');
    held = false; await sleep(120);
    ok(gets > h, 'released: read again');
    await w.shutdown();
    await sleep(20); const at = gets;
    await sleep(150);
    ok(gets === at && shut === 1, 'shut down: no more reads (' + at + ' -> ' + gets + '), the proxy shut down (' + shut + ')');
    // watching(): the app's watches on an interface, from the call until shut down (once) or failed
    const n = () => signals.watching('de.test.Poll');
    ok(n() === 0, 'none left after the shutdown (' + n() + ')');
    const a = signals.watch('de.test.Poll', '1', {}), b = await signals.watch('de.test.Poll', '1', {});
    ok(n() === 2, 'two watches, one counted while being set up (' + n() + ')');
    await b.shutdown(); await b.shutdown();
    ok(n() === 1, 'shut down twice: counted off once (' + n() + ')');
    await (await a).shutdown();
    await signals.watch('de.test.None', '1', {});
    ok(n() === 0 && signals.watching('de.test.None') === 0, 'none left, a failed watch not counted');
    console.log('signals poll: ' + (fails ? fails + ' FAILED' : 'ok'));
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
