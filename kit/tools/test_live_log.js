'use strict';
// Live Data's Log tab (logger.js) and its direct engine link (direct.js), the latter against a gateway made here on
// 127.0.0.2:   node kit/tools/test_live_log.js
const dgram = require('dgram');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { Logger, usbStick, fixed } = require('../../apps/live_data/logger');
const { Direct, frame, ownAddresses } = require('../../apps/live_data/direct');
const { ReadOnlyDiag } = require('../runtime/readonly-diag');
let n = 0, failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.log('FAIL ' + what); } };
const quiet = { info() {}, warn() {}, error() {} };
const later = (ms) => new Promise((r) => setTimeout(r, ms));

function logs() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'livelog-')), dir = path.join(base, 'logs');
    let t = new Date(2026, 11, 23, 14, 0, 0).getTime(), free = 1000;
    const l = new Logger({ dir, log: quiet, now: () => t, space: (cb) => cb(free) });
    const cols = [{ name: 'Engine speed', u: 'rpm', d: 0 }, { name: 'Oil, "sump"', u: '°C', d: 1 }];
    ok(l.list().length === 0 && !fs.existsSync(dir), 'nothing written before the first log');
    ok(/No values/.test(l.start([])) && !l.on, 'no values: not started');
    ok(l.start(cols) === null && l.on && l.list().length === 0, 'started; the running one is not among the saved');
    l.row([800, 90]); t += 50; l.row([800, 90]); t += 50; l.row([900.4, null]); t += 1000; l.row([900.4, null]); t += 50; l.row([null, null]);
    l.stop('');
    const [x] = l.list(), text = fs.readFileSync(path.join(dir, x.file), 'utf8').split('\n');
    ok(x.file === '20261223-140000.csv' && text[0] === '"Time (s)","Engine speed (rpm)","Oil, ""sump"" (°C)"', 'the header: ' + text[0]);
    ok(text.slice(1).join('|') === '0.000,800,90.0|0.100,900,|1.100,900,|', 'the lines: ' + text.slice(1).join('|'));
    ok(x.rows === 3 && x.ms === 1150 && x.cols[0].min === 800 && x.cols[0].max === 900.4 && x.cols[1].max === 90, 'lowest and highest kept');
    ok(fixed(-0.001, 2) === '0.00' && fixed(-0.4, 0) === '0' && fixed(-1.5, 1) === '-1.5' && fixed(-0.05, 2) === '-0.05', 'no minus on a zero');
    // it stops by itself
    t += 5000; l.start(cols, true); t += 3600001; l.row([1, 1]);
    ok(!l.on && /hour/.test(l.message) && l.list()[0].demo, 'an hour');
    t += 5000; l.start(cols); free = 50; t += 16000; l.row([1, 1]);
    ok(!l.on && /storage/.test(l.message), 'the storage nearly full while it runs');
    ok(/storage/.test(l.start(cols)) && !l.on, 'and none started then');
    free = 1000; l._look(); t += 5000; l.start(cols); t -= 9000; l.row([1, 1]); ok(!l.on, 'the clock set back');
    // cut off (the unit switched off): the table is still listed; only this app's logs are ever deleted
    fs.writeFileSync(path.join(dir, '20270101-000000.csv'), 'x'); fs.writeFileSync(path.join(dir, 'other.csv'), 'x');
    const l2 = new Logger({ dir, log: quiet, now: () => t });
    ok(l2.list()[0].file === '20270101-000000.csv' && l2.list()[0].ms === null, 'one cut off is listed');
    const had = l2.list().length;
    l2.remove('other.csv'); l2.remove('../x'); l2.remove('20270101-000000.csv');
    ok(fs.existsSync(path.join(dir, 'other.csv')) && l2.list().length === had - 1, 'deleted: the one asked, nothing else');
    fs.readdirSync(dir).forEach((f) => fs.unlinkSync(path.join(dir, f))); fs.rmdirSync(dir);
    fs.writeFileSync(dir, ''); t += 5000; ok(/cannot be written/.test(l2.start(cols)) && !l2.on, 'a folder that cannot be written');
    fs.unlinkSync(dir); fs.rmdirSync(base);
}

const VIN = [0x62, 0xF1, 0x90, 1, 2, 3];
/** a gateway: how = { vin, mute } */
function gateway(how) {
    return new Promise((resolve) => {
        const socks = [], seen = [], udp = dgram.createSocket('udp4');
        const tcp = net.createServer((s) => {
            s.setNoDelay(true); socks.push(s); s.on('error', () => {});
            let b = Buffer.alloc(0);
            s.on('data', (d) => {
                b = Buffer.concat([b, d]);
                while (b.length >= 6 && b.length >= 6 + b.readUInt32BE(0)) {
                    const len = b.readUInt32BE(0), kind = b.readUInt16BE(4), body = Array.from(b.slice(6, 6 + len)); b = b.slice(6 + len);
                    if (kind !== 1) continue;
                    seen.push(body);
                    s.write(frame(2, body));
                    if (how.mute) continue;
                    const u = body.slice(2), r = u[1] === 0xF1 ? how.vin || VIN : [0x62, u[1], u[2], 7];
                    // another unit's answer, a pending one, then ours in two pieces
                    s.write(frame(1, [0x10, 0xF4, 0x62, 1, 2])); s.write(frame(1, [0x12, 0xF4, 0x7F, 0x22, 0x78])); s.write(frame(0x12, []));
                    const f = frame(1, [0x12, 0xF4].concat(r)); s.write(f.slice(0, 7)); setImmediate(() => s.write(f.slice(7)));
                }
            });
        });
        udp.on('message', (m, from) => { if (m.readUInt16BE(4) === 0x11) udp.send(frame(0x11, [1]), from.port, from.address); });
        tcp.listen(0, '127.0.0.2', () => udp.bind(0, '127.0.0.2', () => resolve({ seen, socks, port: tcp.address().port, callPort: udp.address().port,
            close: () => { socks.forEach((s) => s.destroy()); tcp.close(); udp.close(); } })));
    });
}
async function usb() {
    ok(usbStick('/dev/sda1 / ext4 rw 0 0\n/dev/sdb1 /media/usb0 texfat rw,nosuid 0 0') === '/media/usb0' && usbStick('/dev/sdb1 /media/usb0 texfat ro,nosuid 0 0') === null && usbStick('') === null, 'the stick, only one that can be written to');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'liveusb-')), stick = path.join(base, 'stick');
    let at = stick;
    fs.mkdirSync(stick);
    const l = new Logger({ dir: path.join(base, 'logs'), log: quiet, usb: () => at });
    l.start([{ name: 'a', u: '', d: 0 }]); l.row([1]);
    const running = l.cur.file; let called = 0; l.toUsb(running, () => { called++; });
    l.stop('');
    const copy = () => new Promise((r) => l.toUsb(running, (line, done) => r([line, done])));
    ok(called === 0, 'not while it runs');
    let r = await copy();
    ok(r[1] && fs.readFileSync(path.join(stick, 'LiveData', running), 'utf8') === fs.readFileSync(path.join(base, 'logs', running), 'utf8'), 'copied whole');
    r = await copy(); ok(r[1], 'again over the same one');
    at = null; r = await copy(); ok(!r[1] && /No USB stick/.test(r[0]), 'no stick');
    at = path.join(base, 'gone'); r = await copy(); ok(!r[1] && /cannot be written/.test(r[0]), 'pulled out meanwhile');
    [path.join(stick, 'LiveData', running), path.join(base, 'logs', running), path.join(base, 'logs', running.replace('csv', 'json'))].forEach((f) => fs.unlinkSync(f));
    [path.join(stick, 'LiveData'), stick, path.join(base, 'logs'), base].forEach((d) => fs.rmdirSync(d));
}
async function direct() {
    ok(ownAddresses({ a: [{ family: 'IPv4', address: '169.254.3.4' }], b: [{ family: 'IPv4', address: '10.0.0.1' }, { family: 'IPv6', address: 'fe80::1' }] }).map((a) => a.address).join() === '169.254.3.4', 'only the gateway\'s network');
    const make = async (how, ask, more) => {
        const g = await gateway(how);
        const d = new Direct(Object.assign({ log: quiet, port: g.port, callPort: g.callPort, addresses: () => [{ address: '127.0.0.1', call: '127.0.0.2' }], retryMs: 1e6, ask }, more));
        d.start();
        for (let i = 0; i < 200 && !d.ready && (d.trying || d.state === 'off'); i++) await later(20);
        return { g, d, end: () => { d.stop(); g.close(); } };
    };
    const slow = async () => { await later(30); return VIN; };
    let x = await make({}, slow);
    ok(x.d.ready, 'quicker, the same car: used (' + x.d.state + ')');
    ok((await x.d.request(0x12, [0x22, 0x4A, 0x36], 500)).join() === '98,74,54,7', 'a reply: another unit\'s and "pending" skipped, pieces joined');
    // the read-only check stays in front of it
    const ro = new ReadOnlyDiag({}, quiet, { gapMs: 1 }), before = x.g.seen.length;
    ro.via = (u, b, ms) => x.d.request(u, b, ms);
    ok((await ro.read(0x12, 0x4A36)).join() === '98,74,54,7', 'through the read-only link');
    let threw = 0;
    for (const [sid, data] of [[0x2E, [1, 2, 3]], [0x2F, [1, 2, 3]], [0x14, [255, 255, 255]], [0x11, [1]]]) await ro.physical(0x12, sid, data).catch(() => { threw++; });
    ok(threw === 4 && x.g.seen.length === before + 1, 'nothing but reading goes over it');
    x.g.socks.forEach((s) => s.destroy()); await later(50);
    ok(!x.d.ready && await x.d.request(0x12, [0x22, 1, 2], 100) === undefined, 'the connection gone: the usual link');
    x.end();

    x = await make({}, async () => VIN);
    ok(!x.d.ready && /not quicker/.test(x.d.state), 'not quicker: ' + x.d.state); x.end();
    x = await make({ vin: [0x62, 0xF1, 0x90, 9, 9, 9] }, slow); ok(!x.d.ready && /another car/.test(x.d.state), 'another car'); x.end();
    x = await make({}, async () => null); ok(!x.d.ready && x.g.seen.length === 0, 'the engine unit asleep: ' + x.d.state); x.end();
    x = await make({}, slow, { allowed: () => false }); ok(!x.d.ready && x.g.seen.length === 0, 'the car not in use: nothing sent'); x.end();
    x = await make({}, slow, { addresses: () => [] }); ok(/network/.test(x.d.state) && x.g.seen.length === 0, 'not on that network'); x.end();
    const how = {}; x = await make(how, slow); how.mute = 1;
    const a = await x.d.request(0x12, [0x22, 1, 2], 60), b = await x.d.request(0x12, [0x22, 1, 2], 60);
    ok(a === null && b === undefined && !x.d.ready, 'two without an answer: the usual link'); x.end();
}
logs();
usb().then(direct).then(() => { console.log('Live Data log and direct link: ' + n + ' checks, ' + failed + ' failed'); process.exit(failed ? 1 : 0); }).catch((e) => { console.error(e); process.exit(1); });
