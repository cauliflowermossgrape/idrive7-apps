'use strict';
// Live Data's car signals (apps/live_data/watches.js): only the wanted fields watched, one watch per interface at a time.
//   node kit/tools/test_live_data_watches.js
const path = require('path');
const { Watches } = require(path.join(__dirname, '..', '..', 'apps', 'live_data', 'watches'));
let fails = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { fails++; console.log('FAIL ' + m + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); } };
const up = {}, got = []; let most = 0, opened = 0;
const signals = { watch: async (i, n, h) => {
    opened++; await null;
    (up[i] = up[i] || []).push(h); most = Math.max(most, up[i].length);
    return { iface: i, shutdown: async () => { await null; up[i].splice(up[i].indexOf(h), 1); } };
} };
const now = () => { const o = {}; Object.keys(up).forEach((i) => { if (up[i].length) o[i] = Object.keys(up[i][0]); }); return o; };
(async () => {
    const w = new Watches({ signals, log: { warn: (m) => { fails++; console.log(m); } }, feed: (i, f, v) => got.push([i, f, v]) });
    const trip = { a: ['speed'], b: ['tank'] }, all = { a: ['speed', 'rpm'], b: ['tank'], c: ['yaw'] };
    w.need(trip); await w.ready(); eq(now(), trip, 'the trip computer\'s');
    w.need(trip); await w.ready(); eq(opened, 2, 'the same again: nothing new');
    const old = up.a[0];
    w.need(all); old.speed(1); await w.ready(); eq(now(), all, 'all shown');
    eq(opened, 4, 'an interface with the same fields kept');
    up.a[0].rpm(3000); eq(got, [['a', 'rpm', 3000]], 'values come; none from a watch let go');
    w.need(trip); w.need(all); w.need(trip); await w.ready(); eq(now(), trip, 'back and forth: the last counts');
    eq([most, w.list().length], [1, 2], 'one watch per interface at a time');
    w.need({}); await w.ready(); eq([now(), w.list().length], [{}, 0], 'nothing wanted');
    console.log('live data watches: ' + (fails ? fails + ' FAILED' : 'ok')); process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + e.stack); process.exit(1); });
