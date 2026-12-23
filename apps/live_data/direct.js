'use strict';
/**
 * direct.js - requests to the engine unit over the car's own network (HSFZ, the protocol of BMW's OBD cable) instead of
 * through the head unit's diagnostic service: setting "Direct engine link (beta)", off by default. Quicker where the head
 * unit reaches the gateway; where it does not, everything stays as it is.
 *
 *   const d = new Direct({ log, ask, allowed });
 *   d.start() / d.stop()
 *   d.request(unit, bytes, ms) -> the reply's bytes, null (no answer in time), or undefined: not over this link, use the other
 *
 * ask(unit, bytes) sends the same through the diagnostic service. The link is used only after: the gateway answered the
 * identification call on the 169.254 network, the engine unit gave the same VIN over both, and TESTS reads were quicker
 * over it. One request at a time; two without an answer, or the connection gone, and it is left for RETRY_MS.
 * What may be asked is decided before it gets here (kit/readonly-diag.js: reading only). allowed(): the car is in use
 * (its sleep guard); else the connection is closed and none is opened.
 *
 * Frame: length (4 bytes, of what follows the kind), kind (2), then tester, unit, UDS bytes. Kinds: 1 data, 2 receipt,
 * 0x11 identification, 0x12 alive check, 0x40 and up: refused.
 */
const dgram = require('dgram');
const net = require('net');
const os = require('os');

const PORT = 6801, CALL_PORT = 6811, TESTER = 0xF4, ENGINE = 0x12;
const DATA = 1, RECEIPT = 2, IDENT = 0x11, ALIVE = 0x12, REFUSED = 0x40;
const CONNECT_MS = 1000, CALL_MS = 1500, RETRY_MS = 60000, IDLE_MS = 10000, TESTS = 8, MAX_FRAME = 8192;
const VIN = [0x22, 0xF1, 0x90];

function frame(kind, body) {
    const b = Buffer.alloc(6 + body.length);
    b.writeUInt32BE(body.length, 0); b.writeUInt16BE(kind, 4);
    Buffer.from(body).copy(b, 6);
    return b;
}
/** this unit's addresses on the gateway's network: [{ address, call }] (call: where all on it hear) */
function ownAddresses(all) {
    const out = [], list = all || os.networkInterfaces();
    Object.keys(list).forEach((k) => list[k].forEach((a) => { if (a.family === 'IPv4' && /^169\.254\./.test(a.address)) out.push({ address: a.address, call: '169.254.255.255' }); }));
    return out;
}
const median = (l) => l.slice().sort((a, b) => a - b)[l.length >> 1];
const ms = () => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; };

class Direct {
    constructor(o) {
        this.log = o.log; this.ask = o.ask; this.allowed = o.allowed || (() => true);
        this.port = o.port || PORT; this.callPort = o.callPort || CALL_PORT; this.addresses = o.addresses || ownAddresses;
        this.retryMs = o.retryMs || RETRY_MS;
        this.wanted = false; this.ready = false; this.sock = null; this.host = null;
        this.wait = null; this.missed = 0; this.trying = false; this.timer = null; this.idle = null;
        this.state = 'off';
    }

    start() { if (this.wanted) return; this.wanted = true; this._try(); }
    stop() { this.wanted = false; clearTimeout(this.timer); this._leave('off'); }

    _again() { clearTimeout(this.timer); if (this.wanted) { this.timer = setTimeout(() => this._try(), this.retryMs); if (this.timer.unref) this.timer.unref(); } }

    _leave(why) {
        if (this.ready) this.log.info('direct link: ' + why + ', back to the diagnostic service');
        this.ready = false; this.state = why; this.missed = 0;
        this._close();
        this._again();
    }
    _close() {
        clearTimeout(this.idle);
        const s = this.sock;
        this.sock = null;
        if (s) s.destroy();
        if (this.wait) this.wait(null);
    }

    async _try() {
        if (this.trying || this.ready || !this.wanted) return;
        if (!this.allowed()) { this._again(); return; }
        this.trying = true;
        let why = '';
        try { why = await this._test(); } catch (e) { why = String(e && e.message || e); }
        this.trying = false;
        if (!this.wanted) { this._close(); return; }
        if (why) { if (why !== this.state) this.log.info('direct link: not used: ' + why); this.state = why; this._close(); this._again(); }
    }

    /** '' when the link is good and quicker (then it is ready), else why not */
    async _test() {
        const own = this.addresses();
        if (!own.length) return 'the head unit is not on the gateway\'s network';
        let from = null;
        this.host = null;
        for (const a of own) { this.host = await this._call(a); if (this.host) { from = a; break; } }
        if (!this.host) return 'the gateway did not answer';
        const vin = await this.ask(ENGINE, VIN);
        if (!vin || vin[0] !== 0x62) return 'the engine unit does not answer';
        const slow = [], fast = [];
        for (let i = 0; i < TESTS; i++) {
            if (!this.wanted || !this.allowed()) return 'stopped';
            let t = ms();
            if (!(await this.ask(ENGINE, VIN))) return 'the engine unit does not answer';
            slow.push(ms() - t);
            if (!this.sock) await this._open(from.address);
            t = ms();
            const r = await this._send(ENGINE, VIN, 1500);
            if (!r) return 'the engine unit did not answer over it';
            if (r.join() !== vin.join()) return 'another car answered';
            fast.push(ms() - t);
        }
        const s = Math.round(median(slow)), f = Math.round(median(fast));
        if (median(fast) >= median(slow) * 0.8) return 'not quicker (' + f + ' ms, ' + s + ' ms before)';
        this.ready = true; this.missed = 0; this.state = 'on';
        this.log.info('direct link: in use, ' + f + ' ms a request (' + s + ' ms before)');
        return '';
    }

    /** the identification call: the address of the gateway that answers, or null */
    _call(own) {
        return new Promise((resolve) => {
            const s = dgram.createSocket('udp4');
            let done = false;
            const end = (host) => { if (done) return; done = true; clearTimeout(t); try { s.close(); } catch (e) { /* not open */ } resolve(host); };
            const t = setTimeout(() => end(null), CALL_MS);
            s.on('error', () => end(null));
            s.on('message', (m, from) => { if (m.length > 6 && m.readUInt16BE(4) === IDENT && from.address !== own.address) end(from.address); });
            s.bind(0, own.address, () => {
                try { s.setBroadcast(true); s.send(frame(IDENT, []), this.callPort, own.call); } catch (e) { end(null); }
            });
        });
    }

    _open(local) {
        return new Promise((resolve, reject) => {
            const s = net.connect({ port: this.port, host: this.host, localAddress: local });
            const t = setTimeout(() => { s.destroy(); reject(new Error('the gateway took no connection')); }, CONNECT_MS);
            let buf = Buffer.alloc(0), open = false;
            s.setNoDelay(true);
            s.on('connect', () => { clearTimeout(t); open = true; this.sock = s; this.local = local; this._rest(); resolve(); });
            s.on('error', () => { /* close follows */ });
            s.on('close', () => {
                clearTimeout(t);
                if (!open) reject(new Error('the gateway took no connection'));
                else if (this.sock === s) { this.sock = null; if (this.wait) this.wait(null); if (this.ready) this._leave('the connection ended'); }
            });
            s.on('data', (d) => {
                buf = Buffer.concat([buf, d]);
                while (buf.length >= 6) {
                    const n = buf.readUInt32BE(0);
                    if (n > MAX_FRAME) { s.destroy(); return; }
                    if (buf.length < 6 + n) return;
                    const kind = buf.readUInt16BE(4), body = Array.from(buf.slice(6, 6 + n));
                    buf = buf.slice(6 + n);
                    if (kind === ALIVE) s.write(frame(ALIVE, [0, TESTER]));
                    else if (kind >= REFUSED && this.wait) this.wait(null);
                    else if (kind === DATA && this.got && body.length > 2) this.got(body);
                }
            });
        });
    }

    /** no reads for a while (the page left): the connection is closed, and opened again with the next one */
    _rest() {
        clearTimeout(this.idle);
        this.idle = setTimeout(() => { const s = this.sock; this.sock = null; if (s) s.destroy(); }, IDLE_MS);
        if (this.idle.unref) this.idle.unref();
    }

    _send(unit, bytes, wait) {
        return new Promise((resolve) => {
            let t;
            const end = (r) => { clearTimeout(t); this.wait = null; this.got = null; resolve(r); };
            const arm = (n) => { clearTimeout(t); t = setTimeout(() => end(null), n); };
            this.wait = end;
            this.got = (b) => {
                if (b[0] !== unit || b[1] !== TESTER) return;
                const u = b.slice(2);
                if (u[0] === 0x7F) { if (u[1] !== bytes[0]) return; if (u[2] === 0x78) { arm(5000); return; } } else if (u[0] !== bytes[0] + 0x40 || (bytes[0] === 0x22 && bytes.length === 3 && (u[1] !== bytes[1] || u[2] !== bytes[2]))) return;
                end(u);
            };
            arm(wait);
            this.sock.write(frame(DATA, [TESTER, unit].concat(bytes)));
        });
    }

    async request(unit, bytes, wait) {
        if (!this.ready || this.wait) return undefined;
        if (!this.allowed()) { this._leave('the car is not in use'); return undefined; }
        if (!this.sock) { try { await this._open(this.local); } catch (e) { this._leave(e.message); return undefined; } }
        this._rest();
        const r = await this._send(unit, bytes, wait || 1500);
        if (r) { this.missed = 0; return r; }
        if (++this.missed >= 2) this._leave('no answer over it');
        return this.ready ? null : undefined;
    }
}

module.exports = { Direct, frame, ownAddresses };
