'use strict';
// kit/signals: a watch's re-read (opts.pollMs) stops when the watch is shut down (the Fault Scanner and Service shut
// their cluster watches when their page is left), and every re-read reaches the handler, an unchanged value too
// (standstill.js counts on it). latestOnly drops a read's answer when an event or a later read of the field came
// meanwhile, or the provider went away, or the watch was shut down; without it every answer goes on. And standstill.js
// on this wrapper: an old 0 answered after a newer speed never counts. No SDK, fake native module; Node 8 too:
//   node kit/tools/test_signals_poll.js
const path = require('path');
const Module = require('module');
let gets = 0, shut = 0, got = 0;
let custom = null;      // a provider of the test's own: reads stay open until answered, events and availability by hand
const fake = {
    buildProxy: async () => custom || ({
        init: async () => {}, subscribeToAvailability: (fn) => fn(true), subscribe: () => {}, isAvailable: () => true,
        getValue: async () => { gets++; return { speed: 0 }; }, shutdown: () => { shut++; },
    }),
};
// the interface's config, as build.py puts it next to the app (a made-up interface: one field with a getter)
const fs = require('fs');
const readFile = fs.readFileSync;
fs.readFileSync = function (f) {
    if (/de_test_Poll\.json$/.test(String(f))) return JSON.stringify({ fields: { value: { getter: true } } });
    if (/de_bmw_infotainment_vehicle_Vehicle2\.json$/.test(String(f))) return JSON.stringify({ fields: { statusCarSpeed2: { getter: true } } });
    return readFile.apply(this, arguments);
};
const load = Module._load;
Module._load = function (req, parent, isMain) { return req === 'someip' ? fake : load.call(this, req, parent, isMain); };
const signals = require(path.join(__dirname, '..', 'runtime', 'signals'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL ' + m); } };
(async () => {
    const w = await signals.watch('de.test.Poll', '1', { value: (v) => { if (v && v.speed === 0) got++; } }, null, { pollMs: 20 });
    ok(!w.error, 'watched (' + w.error + ')');
    await sleep(120);
    const before = gets;
    ok(before >= 3, 'polled while watched (' + before + ')');
    ok(got >= before - 1, 'every re-read handed on, the same value each time (' + got + ' of ' + before + ')');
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
    // latestOnly, against a provider whose reads stay open until answered
    const provider = () => {
        const p = { open: [], event: null, avail: null, init: async () => {}, isAvailable: () => true, shutdown: () => {},
            subscribeToAvailability: (fn) => { p.avail = fn; }, subscribe: (e) => { p.event = e.onReceive; },
            getValue: () => new Promise((r) => p.open.push(r)) };
        return p;
    };
    const tick = () => new Promise((r) => setImmediate(r));
    const run = async (latestOnly, between) => {
        custom = provider();
        const seen = [];
        const w = await signals.watch('de.test.Poll', '1', { value: (v) => seen.push(v) }, null, latestOnly ? { latestOnly: true } : {});
        await between(custom, w);
        await tick(); await tick();
        await w.shutdown();
        return seen;
    };
    const later = (c) => { c.event(128); c.open.shift()(0); };
    ok(JSON.stringify(await run(true, later)) === '[128]', 'latestOnly: a read answered after a newer event is dropped');
    ok(JSON.stringify(await run(false, later)) === '[128,0]', 'without latestOnly every answer goes on');
    ok(JSON.stringify(await run(true, async (c) => { c.avail(false); c.open[0](0); await tick(); c.avail(true); await tick(); await tick(); c.open[1](1); })) === '[1]',
        'latestOnly: a read answered while the provider is gone is dropped, the one after it came back counts');
    ok(JSON.stringify(await run(true, async (c) => { c.avail(false); c.avail(true); c.open[0](0); await tick(); await tick(); c.open[1](1); })) === '[1]',
        'latestOnly: a read from before the provider went away, answered after it came back, is dropped');
    ok(JSON.stringify(await run(true, async (c) => { c.avail(true); c.avail(false); await tick(); c.open[1](0); })) === '[]',
        'latestOnly: a read queued just before the provider went away, answered while it is gone, is dropped');
    ok(JSON.stringify(await run(true, async (c, w) => { await w.shutdown(); c.open[0](0); })) === '[]', 'latestOnly: nothing after the shutdown');
    // standstill.js on this wrapper, its clock the test's
    {
        const Standstill = require(path.join(__dirname, '..', '..', 'apps', 'ambient_config', 'standstill'));
        let t = 1000, wall = 1000, ready = null;
        custom = provider();
        const st = Standstill.watch({ signals: { watch: function () { ready = signals.watch.apply(signals, arguments); return ready; } } }, null, () => t, () => wall);
        const w = await ready;
        const answer = async (v) => { custom.open.shift()(v === undefined ? null : { speedVehicleCentreOfGravity: v }); await tick(); };
        const poll = async (v) => { t += Standstill.POLL_MS; wall += Standstill.POLL_MS; await sleep(Standstill.POLL_MS + 50); await answer(v); };
        custom.event({ speedVehicleCentreOfGravity: 128 });
        await answer(0);                                  // the read sent at the start, answered after the newer 2 km/h
        const delayed = st.stopped();
        await poll(0); const recovered = st.stopped();    // the next re-read: a 0 sent after the event
        await poll(0); const kept = st.stopped();         // the same 0 again keeps it fresh
        custom.event({ speedVehicleCentreOfGravity: 65535 }); const invalid = st.stopped();
        await poll(0); const back = st.stopped();
        await poll(65535); const invalidRead = st.stopped();
        await poll(undefined); const noValue = st.stopped();
        await poll(0); wall -= 60000; const wallBack = st.stopped();
        wall += 60000; const stillGone = st.stopped();
        await poll(0); const again = st.stopped();
        t += Standstill.FRESH_MS + 1; wall += Standstill.FRESH_MS + 1; const stale = st.stopped();
        await w.shutdown();
        const seen = [delayed, recovered, kept, invalid, back, invalidRead, noValue, wallBack, stillGone, again, stale];
        ok(JSON.stringify(seen) === JSON.stringify([false, true, true, false, true, false, false, false, false, true, false]),
            'standstill on the wrapper: an old 0 after 2 km/h no; a re-read 0 yes and kept; 65535 (event or read) and an empty read no; '
            + 'the wall clock set back a minute no, also once set right; back with a 0; stale no (' + seen.join(' ') + ')');
    }
    console.log('signals poll: ' + (fails ? fails + ' FAILED' : 'ok'));
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
