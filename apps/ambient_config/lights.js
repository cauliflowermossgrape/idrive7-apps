'use strict';
/**
 * lights.js - the ambient light modules driven with any colour, through the head unit's diagnostic link to the body
 * controller (lin.js has the bytes, scenes.js what each light shows).
 *
 * find() reads both LIN buses once (the BDC answers after a few seconds) and says 'found' with the lights; the lights
 * found at an earlier start (o.known) are used until then, so a colour goes out at once. show(scene) puts a scene on,
 * frame by frame (_next). Through the head unit's gateway one write takes ~200 ms and only one is taken at a time, so
 * the number of writes is what counts: NAD 0 reaches every light of a bus at once (car-tested, G20 BDC_G05), so a bus
 * whose lights all want one colour gets one write - a whole-car colour is 2 writes instead of 19 - and a bus with two
 * colours on it single writes for the lights whose colour changes (_plan: never one zone's colour on the other's
 * lights on the way). The first writes after a change are logged (_traceFrom). The 6E answer does not prove a light
 * took it: a still colour's writes are sent once more AGAIN_MS after the last of them (no read-back: two reads would
 * hold the gateway for seconds). A still colour holds 60 s and is written again every 40 s, a moving one holds 5 s.
 * carColour() gives every light back to the car (NAD 0 off, sent once more).
 * flash(rgb, ms) lays a colour over everything for a moment; overlay(key, test, at) lays one over the lights test(light)
 * picks until overlay(key, null) - at(ms, on) with on flipping each frame, so a blink is as fast as the writes go (the turn signal's glow, an open door; the rest keep the scene, or the car's own
 * colour); dim(f) scales the brightness (night). Writes that fail
 * in a row (the car switched off, the BDC asleep) pause the writing for 10 s. hold(key, true) stops the writing while
 * something else talks to the body controller (the strobe: the gateway takes one request at a time, and ours in
 * between got its requests refused); it resolves once no write of ours is under way. hold(key, false) goes on.
 *
 * Blind (#197: G21 / G22 whose body module answers the light read "busy" for a whole drive, or goes silent after
 * it, while BMW's menu still works): the read is a job of its own in the body module and hangs there, the write is
 * another. Only for a requested scene, when the reads fail that way (busy or silent, never a reply without lights), one give-back write per bus
 * (NAD 0, harmless: the car's own colour) shows whether the writes are taken; if so the lights are one light per bus
 * (NAD 0, blind: true) and any colour goes on all of them at once. o.writeFirst (reads failed on earlier tries):
 * that write test comes first and the reads are left out, so a fresh body module isn't hung by them; blind lights
 * are not read again. find({ force: true }) ("Look again") reads anyway.
 *
 * Quiet while driving (#360: an XM whose body module answers reads all along, but no write while the car moves): seen when
 * the writes go unanswered above MOVES_KMH and it still answers a read ('quietDriving', kept by main.js: o.quietDriving).
 * On such a car a colour is held LONG_S (the most a write can ask for) instead, so it lasts from one stop to the next, and
 * the writing goes on as soon as the car stands. Nothing is sent while it moves: the first car's colour, held 254 s, went
 * back to its own within a minute, as our renewal went unanswered (whether that ends it, or moving off does, isn't known). A scene that moves stands still on its last colours meanwhile.
 *
 *   const l = new Lights({ diag, log }); await l.find();
 *   l.lights -> [{ bus, nad, name, part, x, y, ... }]   l.state -> 'finding' | 'none' | 'car' | 'ours'
 *   l.at(light) -> what the light shows now ({ rgb, bright })     l.rate -> writes a second
 */
const EventEmitter = require('events');
const { BDC, BUSES, BDC_G11, recordSize, parseStatus, writeFrame, brightFrame, releaseFrame } = require('./lin');
const S = require('./scenes');

const HOLD_S = 60, RENEW_MS = 40000, MOVE_HOLD_S = 5, MOVE_RENEW_MS = 3000;
const PAUSE_MS = 10000, FAILS = 4, RELEASE_TRIES = 3;
const SP21 = '0F28B0';
const LONG_S = 254, MOVES_KMH = 5, STANDS_KMH = 1, STAND_LOOK_MS = 500;   // quietDriving
// the reads while the body module is silent (_silent): how many a start, how far apart
const PROBES = 12, PROBE_MS = 60000;
const kmh = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v) + ' km/h' : 'an unknown speed');
const ALL = 0;                 // NAD 0: every light of the bus
const AGAIN_MS = 700;          // a still colour's (or a give-back's) writes once more, this long after the last of them
const HOLD_WAIT_MS = 3000;     // hold(): the longest it waits for a write (or read-back) of ours under way
const BUSY_TRIES = 6, BUSY_MS = 400;   // a read answered "busy": asked again up to 6 times, 0.4 s, 0.8 s, ... apart

const echo = (sid, did) => (u) => (u[0] === sid + 0x40 && u[1] === did[0] && u[2] === did[1]) || (u[0] === 0x7f && u[1] === sid);
const sameRgb = (a, b) => !!a && !!b && a.every((x, i) => Math.abs(x - b[i]) < 3);
const same = (a, b) => !!a && !!b && Math.abs(a.bright - b.bright) < 2 && sameRgb(a.rgb, b.rgb);
const TRACE_WRITES = 40;       // after a change (a colour, a scene, the colours back to the car): that many writes logged

class Lights extends EventEmitter {
    constructor(o) {
        super();
        this.diag = o.diag; this.log = o.log; this.now = o.now || Date.now; this.checkMs = o.checkMs;
        this.sleep = o.sleep || ((ms) => new Promise((res) => setTimeout(res, ms)));
        const ok = (l) => l && typeof l === 'object' && (l.bus === 0 || l.bus === 1) && typeof l.nad === 'number' && typeof l.name === 'string';
        this.lights = Array.isArray(o.known) && o.known.every(ok) ? o.known.map((l) => Object.assign({}, l)) : [];
        this.state = this.lights.length ? 'car' : 'finding';
        this.error = null;
        this.scene = null; this.t0 = 0;
        this._flash = null;
        this._dim = 1;
        this._last = new Map();        // light -> { rgb, bright, at }
        this._release = [];            // [{ bus } (every light of it) | { light }] to give back to the car
        this._sentNow = new Set();     // the lights written since the scene came on (sent once more)
        this._gave = [];               // the buses last given back (given back once more)
        this._checkAt = 0; this._checks = 0; this._checkOff = false;
        this._running = false; this._timer = null; this._stopped = false;
        this._fails = 0; this._pauseTill = 0; this._frame = null; this._frames = [];
        this.writes = 0; this._times = [];
        this._holds = new Set(); this._idle = [];
        this._cmds = [];               // one-off writes (command()), sent between the lights' writes
        this._own = new Map();         // carOwn(): key -> test(light), the lights the car drives itself meanwhile
        this.bdc = this.lights.length && this.lights.every((l) => l.bdc === 0x10) ? 0x10 : BDC;
        this._blocked = false;
        this.writeFirst = !!o.writeFirst;
        this.blind = this.lights.length > 0 && this.lights.every((l) => l.blind);
        this.readFail = false;         // the last find(): reads busy or silent (the kind blind mode is for)
        this.keepColour = !!o.keepColour;   // breathing in two colours: one write a bus that sets the brightness alone
        this.speed = o.speed || (() => null);       // km/h, for the log (_silent)
        this.quietDriving = o.quietDriving === true;
        this._quiet = null; this._probes = 0; this._probeT = null;   // _silent(): since when and at what speed no write is answered
        this._trace = 0; this._traceT = 0;  // writes still to log, and since when (the change they follow)
    }

    // Keep the address with the list, including blind mode where no read follows a restart.
    _remember() {
        this.emit('found', this.lights.map((l) => Object.assign({}, l, { bdc: this.bdc })));
    }

    /**
     * The writes unanswered (#360: a car whose lights stop with the drive and come back at a red light), for the log only:
     * the speed, and who still answers a harmless read (22 F150): the body module, the gateway's address, the engine unit.
     * All silent: the car takes no diagnostics then; the body module alone: only that. In the pause, one read at a time,
     * PROBES times a start at most and PROBE_MS apart; none once the lights are held (the strobe) or given back.
     */
    async _silent() {
        if (this._probes >= PROBES || this._blocked || (this._probeT !== null && this.now() - this._probeT < PROBE_MS)) return;
        this._probes++; this._probeT = this.now();
        const said = [], from = this.speed(); let reads = false;
        // (the speed read only since the silence began: main.js)
        if (this._quiet && this._quiet.speed === null) this._quiet.speed = from;
        for (const [name, at] of [['body module', this.bdc], ['gateway', 0x10], ['engine unit', 0x12]]) {
            if (this._stopped || this._blocked || this._holds.size) break;
            if (at === this.bdc && said.length) continue;
            let r = null, err = '';
            try { r = await this.diag.physical(at, 0x22, [0xf1, 0x50], 2000, echo(0x22, [0xf1, 0x50]), { maxRetries: 0 }); } catch (e) { err = String(e && e.message || e); }
            if (at === this.bdc && r && r[0] === 0x62) reads = true;
            said.push(name + ' ' + at.toString(16) + ' ' + (r ? (r[0] === 0x62 ? 'answers' : 'refuses (' + (r[2] || 0).toString(16) + ')') : err || 'no answer'));
        }
        const q = this._quiet, moved = (v) => typeof v === 'number' && v > MOVES_KMH;
        if (reads && !this.quietDriving && q && moved(q.speed) && moved(from) && moved(this.speed())) {
            this.quietDriving = true;
            this.log.info('lights: this car takes no light writes while driving: colours held ' + LONG_S + ' s from now');
            this.emit('quietDriving');
        }
        this.log.info('lights: silent' + (q ? ' for ' + Math.round((this.now() - q.at) / 1000) + ' s, since ' + kmh(q.speed) : '') + ', now ' + kmh(this.speed()) + (said.length ? ': ' + said.join(', ') : ''));
    }

    /** A car that takes no light writes while it moves (quietDriving), moving now. */
    _driving() { const v = this.quietDriving ? this.speed() : null; return typeof v === 'number' && v > MOVES_KMH; }

    /** The next TRACE_WRITES writes logged, each with its time since now, what it was and how long it took. */
    _traceFrom() { this._trace = TRACE_WRITES; this._traceT = this.now(); }

    get rate() { const t = this.now(); this._times = this._times.filter((x) => t - x < 3000); return this._times.length / 3; }
    /** Whole frames a second (every light on the same moment of a moving scene). */
    get fps() { const t = this.now(); this._frames = this._frames.filter((x) => t - x < 5000); return this._frames.length / 5; }

    async _otherBodyUnits() {
        let units = new Map();
        try { units = await this.diag.functional(0x22, [0xf1, 0x50], { idleMs: 3000, maxMs: 15000 }); } catch (e) { this.log.info('lights: units scan: ' + (e && e.message || e)); }
        const idx = (u) => (u && u[0] === 0x62 ? u.slice(3, 6).map((x) => (x < 16 ? '0' : '') + x.toString(16).toUpperCase()).join('') : null);
        const list = Array.from(units.keys()).sort((a, b) => a - b).map((a) => a.toString(16).toUpperCase() + (idx(units.get(a)) ? ':' + idx(units.get(a)) : ''));
        // (in lines of 12: a log line is cut at 300 characters)
        if (!list.length) this.log.info('lights: units answering: none');
        for (let i = 0; i < list.length; i += 12) this.log.info('lights: units answering' + (i ? ' (more)' : '') + ': ' + list.slice(i, i + 12).join(' '));
        const BODY = ['0F2680', '0F2050', '0F19C0'];        // BDC_G05, BDC_G11, BDC
        return Array.from(units.keys()).filter((a) => a !== BDC && a !== 0x10 && BODY.indexOf(idx(units.get(a))) >= 0);
    }

    async _findBdc(standardOnly) {
        const tries = [BDC, 0x10].concat(standardOnly ? [] : await this._otherBodyUnits());
        for (const at of tries.filter((a) => a !== this.bdc)) for (let bus = 0; bus < BUSES.length; bus++) {
            const did = BUSES[bus].read;
            let r = null, err = null;
            try { r = await this.diag.physical(at, 0x22, did, 15000, echo(0x22, did), { pendingTimeoutMs: 15000 }); } catch (e) { err = String(e && e.message || e); }
            const got = r ? parseStatus(bus, r) : null;
            this.log.info('lights: the light read at ' + at.toString(16).toUpperCase() + ': ' + (got ? got.length + ' lights'
                : r ? 'no lights (' + r.map((x) => x.toString(16)).join(' ') + ')' : 'no answer' + (err ? ' (' + err + ')' : '')));
            if (got && got.length) {
                this.bdc = at;
                this.kind = undefined;
                this.log.info('lights: the body module\'s lights answer at ' + at.toString(16).toUpperCase() + ': using it');
                return true;
            }
        }
        return false;
    }

    _canTryBlind() {
        return this.scene && !this._stopped && !this.held && !this._blocked && this.kind !== SP21;
    }

    /**
     * One give-back write per bus (NAD 0: the car's own colour) -> true when one is taken: the lights are then one
     * per bus that took it (blind), any colour on all of them at once.
     */
    async _tryBlind(why) {
        let took = [];
        // at the body module (0x40), then at the BDC's gateway address (0x10: the unit Live Data and Fault Scanner reach)
        for (const at of [this.bdc].concat(this.bdc !== 0x10 ? [0x10] : [])) {
            for (let bus = 0; bus < BUSES.length; bus++) {
                if (!this._canTryBlind()) return false;
                const f = releaseFrame(bus, ALL);
                let r = null;
                try { r = await this.diag.physical(at, 0x2e, f, 1500, echo(0x2e, f), { retryBaseMs: 20, maxRetries: 10 }); } catch (e) { r = null; }
                this.log.info('lights: write test at ' + at.toString(16).toUpperCase() + ' bus ' + (bus + 1) + ' (' + why + '): ' + (r ? r.map((x) => x.toString(16)).join(' ') : 'no answer'));
                if (r && r[0] === 0x6e) took.push(bus);
            }
            if (took.length) { this.bdc = at; break; }
        }
        if (!took.length) return false;
        this.lights = took.map((bus) => ({ bus, nad: ALL, loc: 0, name: 'All lights, bus ' + (bus + 1), part: 'upper', x: 0.5, y: 0.35 + 0.3 * bus,
            x2: null, y2: null, rgb: [0, 0, 0], bright: 0, fault: false, blind: true }));
        this.blind = true; this.error = null; this.retryProbe = false;
        this.state = this.scene && !this._blocked ? 'ours' : 'car';
        this.log.info('lights: the body module takes writes but not the light reads: one colour on all lights (bus ' + took.map((b) => b + 1).join(', ') + ')');
        this._remember();
        this.emit('change');
        this._kick();
        return true;
    }

    /** The body module's index (22 F150), once, when it first answers with lights: which names its location codes have. */
    async _index(at) {
        let r = null;
        try { r = await this.diag.physical(at, 0x22, [0xf1, 0x50], 5000, echo(0x22, [0xf1, 0x50])); } catch (e) { r = null; }
        return r && r[0] === 0x62 && r[1] === 0xf1 && r[2] === 0x50 && r.length >= 6 ? r.slice(3, 6).map((x) => (x < 16 ? '0' : '') + x.toString(16).toUpperCase()).join('') : null;
    }

    async _kind() {
        this.kind = await this._index(this.bdc);
        this.log.info('lights: body module ' + (this.kind ? this.kind + (this.kind === BDC_G11 ? ' (BDC_G11: its light names)' : '') : 'index not read'));
    }

    // BCP_SP21 configuration can list locations missing from the colour status. A configuration
    // slot is evidence for the log only, never a new address to write.
    async _inventory(found) {
        if (!this._loggedInventory) this._loggedInventory = new Set();
        for (let bus = 0; bus < BUSES.length; bus++) {
            if (this._stopped || this._holds.size) return;
            const did = [0xe3, 0xd3 + bus], prefix = 'lights: LIN ' + (bus + 1);
            const rows = found.filter((l) => l.bus === bus);
            if (!rows.length || this._loggedInventory.has(bus)) continue;
            this._loggedInventory.add(bus);
            this.log.info(prefix + ' status NAD=location(hex): ' + rows.map((l) => l.nad + '=' + l.loc.toString(16)).join(' '));
            let r;
            try { r = await this.diag.physical(this.bdc, 0x22, did, 3000, echo(0x22, did), { maxRetries: 0 }); }
            catch (e) { this.log.info(prefix + ' configuration: ' + e); return; }
            if (!r || r.length !== 55 || r[0] !== 0x62 || r[1] !== did[0] || r[2] !== did[1]) {
                this.log.info(prefix + ' configuration: ' + (r ? 'unexpected reply (' + r.length + ' bytes)' : 'no answer'));
                continue;
            }
            const slots = [];
            for (let i = 3; i < r.length; i += 2) {
                if (r[i + 1] !== 0xff) slots.push((1 + (i - 3) / 2) + '=' + r[i + 1].toString(16) + '/' + r[i]);
            }
            this.log.info(prefix + ' configured slot=location(hex)/check: ' + slots.join(' '));
        }
    }

    /** Reads which lights the car has (the ones known so far stay while it reads, and when nothing answers). */
    async find(opts) {
        const force = !!(opts && opts.force);
        // A saved failure count or blind list can bypass both status reads on
        // every boot. A BCP has readable buses, never probe it with a release.
        if ((this.blind || (this.writeFirst && !this.lights.length)) && !(opts && opts.relocated) &&
            await this._index(0x10) === SP21) {
            this.bdc = 0x10;
            this.kind = SP21;
            this.blind = this.writeFirst = false;
            this.lights = [];
        }
        if (this.blind && !force) {
            this.log.info('lights: one colour on all lights (the light reads hang on this car), not read again; "Look again" reads');
            this._kick();
            return this.lights;
        }
        if (this.writeFirst && !force && !this.lights.length && this.kind !== SP21) {
            // These cars can hang on a LIN read. Without a scene neither the
            // read nor a write test is appropriate.
            if (!this._canTryBlind()) {
                if (this.state !== 'none') { this.state = 'none'; this.emit('change'); }
                return this.lights;
            }
            if (await this._tryBlind('the light reads failed before')) return this.lights;
            // no write taken either: the body module is asleep or hung, and a read now would only keep it so
            this.readFail = true;
            if (this.state !== 'none') { this.state = 'none'; this.emit('change'); }
            this.log.warn('lights: none found (writes not taken, reads left out)');
            return this.lights;
        }
        const retry = this.retryProbe && !force;
        if (force || retry) this._probed = false;
        this.error = null;
        this.retryProbe = false;
        const had = this.lights;
        if (!had.length) { this.state = 'finding'; this.emit('change'); }
        const found = [], silent = [];
        let hung = 0;                  // buses whose read was busy or got no answer (what blind mode is for)
        for (let bus = 0; bus < BUSES.length; bus++) {
            const did = BUSES[bus].read;
            let reply = null;
            // "busy, ask again" (7F 22 21: a G21's body module while it drives the lights itself): asked again, a
            // little later each time, rather than taken as a no
            let pending = 0;
            const t0 = this.now();
            for (let tries = 0; ; tries++) {
                reply = null;
                try { reply = await this.diag.physical(this.bdc, 0x22, did, 15000, echo(0x22, did), { pendingTimeoutMs: 15000, onPending: () => { pending++; } }); } catch (e) { this.error = String(e && e.message || e); }
                if (!(reply && reply[0] === 0x7f && reply[2] === 0x21) || tries >= BUSY_TRIES) break;
                await this.sleep(BUSY_MS * (tries + 1));
            }
            if (reply && reply[0] === 0x62 && this.kind === undefined) await this._kind();
            const got = reply ? parseStatus(bus, reply, this.kind) : null;
            // (the reply's size and its records': a body module whose records are not BMW's 10 bytes shows here)
            if (got) this.log.info('lights: bus ' + (bus + 1) + ' reply ' + reply.length + ' bytes, records of ' + recordSize(reply));
            if (got) { found.push.apply(found, got); continue; }
            silent.push(bus);
            if (!reply || (reply[0] === 0x7f && (reply[2] === 0x21 || reply[2] === 0x78))) hung++;
            if (reply) this.log.info('lights: bus ' + (bus + 1) + ' refused (' + reply.map((x) => x.toString(16)).join(' ') + ')');
            else {
                // silent, or "still working" (7F 22 78) until the wait ran out: which one says what the body module does
                const how = pending ? pending + ' x "still working" (78), then nothing' : 'nothing at all';
                this.log.info('lights: bus ' + (bus + 1) + ' no answer after ' + Math.round((this.now() - t0) / 1000) + ' s: ' + how + (this.error ? ' (' + this.error + ')' : ''));
            }
        }
        if (this.kind === SP21 && found.length) await this._inventory(found);
        // every bus silent: is the body module there at all? One read every module answers (its session, 22 F186),
        // says whether the light reads alone go unanswered or nothing reaches it (#197)
        if (!found.length && silent.length === BUSES.length && !this._probed && !(opts && opts.relocated)) {
            this._probed = true;
            let r = null, err = null;
            try { r = await this.diag.physical(this.bdc, 0x22, [0xf1, 0x86], 5000, echo(0x22, [0xf1, 0x86])); } catch (e) { err = String(e && e.message || e); }
            this.log.info('lights: the body module itself: ' + (r ? 'answers (' + r.map((x) => x.toString(16)).join(' ') + ')'
                : 'no answer either' + (err ? ' (' + err + ')' : '')));
            // A gateway can answer F186 without owning the cached lights. On automatic
            // retries check only the two standard addresses to keep the units scan off a busy link.
            if (this.bdc === BDC && !had.length && await this._index(0x10) === SP21) {
                this.bdc = 0x10;
                this.kind = SP21;
                return this.find({ force, relocated: true });
            }
            if (!r || had.length) {
                if (await this._findBdc(retry || !!r)) return this.find({ force, relocated: true });
                // A cached list can mask a transport outage and suppress the normal empty-list retry.
                this.retryProbe = (!r && had.length > 0) || /TEMPORARILY_NOT_ACCEPTED|BUSY/i.test(err || this.error || '');
            }
        }
        this.readFail = !found.length && hung === BUSES.length;
        if (opts && opts.relocated && this.readFail && had.length) this.retryProbe = true;
        if (this.readFail && !had.length && this._canTryBlind() && await this._tryBlind('the light reads failed')) return this.lights;
        if (!found.length && had.length) {
            this.log.warn('lights: no answer' + (this.error ? ': ' + this.error : '') + ', the ' + had.length + ' known kept');
            return had;
        }
        // a bus that didn't answer this time (refused, busy, the gateway taken) keeps the lights known on it (#169: a
        // refused bus 1 lost the passenger side's lights until the next start)
        const kept = had.filter((l) => silent.indexOf(l.bus) >= 0 && !found.some((f) => f.bus === l.bus && f.nad === l.nad));
        if (kept.length) {
            this.log.info('lights: bus ' + silent.map((b) => b + 1).join(', ') + ' kept its ' + kept.length + ' known');
            found.push.apply(found, kept.map((l) => Object.assign({}, l)));
        }
        // a light known already stays the same object (what it shows is kept by it)
        this.lights = found.map((f) => { const k = had.find((l) => l.bus === f.bus && l.nad === f.nad); return k ? Object.assign(k, f) : f; });
        if (found.length) { this.blind = false; this._probed = false; }
        this.state = found.length ? (this.scene && !this._blocked ? 'ours' : 'car') : 'none';
        if (found.length) {
            this.error = null;
            // (in groups of 8: a log line is cut at 300 characters)
            for (let i = 0; i < found.length; i += 8) {
                this.log.info('lights: ' + (i ? '(more) ' : found.length + ' found: ') + found.slice(i, i + 8).map((l) => l.name + (l.part === 'lower' ? ' (lower)' : '')).join(', '));
            }
            this._remember();
        } else this.log.warn('lights: none found' + (this.error ? ': ' + this.error : ''));
        this.emit('change');
        this._kick();
        return this.lights;
    }

    /** What a light shows now. */
    at(light, scene, t) {
        const now = this.now();
        if (this.carOwns(light)) return null;
        if (this._flash && now < this._flash.until) return { rgb: this._flash.rgb, bright: 100 };
        // the overlay set last wins
        const ov = this._overs ? Array.from(this._overs.values()).reverse().find((o) => o.test(light)) : null;
        // (an overlay, a turn signal's glow or an open door, still shows while the lights are off by day)
        if (ov) { const v = ov.at(now - ov.t0, !!this._phase); return { rgb: v.rgb, bright: Math.round(v.bright * (this._dim || 1)) }; }
        const sc = scene || this.scene;
        if (!sc) return null;
        const v = S.lightAt(sc, light, t == null ? now - this.t0 : t);
        return { rgb: v.rgb, bright: Math.round(v.bright * this._dim) };
    }

    // Hand back only buses we drove. Keep the requested scene for the next ON.
    block(on) {
        if (this._blocked === on) return;
        this._blocked = on;
        if (this.lights.length && this.scene) {
            this.state = on ? 'car' : 'ours';
            this.emit('change');
        }
        this._frame = null;
        if (on) {
            this._giveBack();
            this._cmds.splice(0).forEach(c => c.res(null));
        } else {
            this._last.clear();
            this._checkAt = 0;
            this._gave = [];
            this._checkOff = false;
            if (this.scene) this._release = [];
        }
        this._kick();
    }

    show(scene) {
        const once = S.lasts(scene);
        this.scene = scene; this.t0 = this.now(); this._frame = null; this._traceFrom();
        clearTimeout(this._onceTimer);
        // a once-only scene (welcome, pulse) runs, then its "then" (null: the car's colour), else its still colour
        if (once) {
            this._onceTimer = setTimeout(() => {
                if (this.scene !== scene) return;
                if (scene.then === null) this.carColour();
                else this.show(scene.then || Object.assign({}, scene, { kind: 'solid' }));
            }, once);
        }
        if (!this._blocked) this._release = this._ownRelease();
        this._sentNow.clear();
        this._checks = S.moves(scene) ? 0 : 1; this._checkAt = 0; this._checkOff = false;
        if (this.lights.length) this.state = this._blocked ? 'car' : 'ours';
        this.emit('change');
        this._kick();
    }

    carColour() {
        clearTimeout(this._onceTimer);
        this.scene = null;
        this._frame = null; this._traceFrom();
        this._giveBack();
        if (this.lights.length) this.state = 'car';
        this.emit('change');
        this._kick();
    }

    flash(rgb, ms) {
        this._flash = { rgb, until: this.now() + (ms || 600) };
        this._frame = null;
        this._kick();
        setTimeout(() => {
            // with no colour of ours on, the lights go back to the car's
            if (!this.scene) this._giveBack();
            this._kick();
        }, (ms || 600) + 20);
    }

    /** A colour over the lights test(light) picks: at(ms since it began) -> { rgb, bright }; test null: taken off. */
    overlay(key, test, at) {
        if (!this._overs) this._overs = new Map();
        if (!test) {
            if (!this._overs.delete(key)) return;
            // with no colour of ours on, those lights go back to the car's
            if (!this.scene && !this._overs.size) this._giveBack();
        } else {
            this._overs.delete(key);
            this._overs.set(key, { test, at, t0: this.now() });
        }
        this._frame = null;
        this._kick();
    }

    /**
     * carOwn(key, test): the lights test(light) picks are the car's meanwhile (the body module's own open-door warning
     * runs on them): no colour of ours, and given back now, so the car's shows at once. test null: ours again.
     */
    carOwn(key, test) {
        if (!test) { if (!this._own.delete(key)) return; }
        else this._own.set(key, test);
        this._release = this._release.filter((r) => !r.light).concat(this._ownRelease());
        this._frame = null;
        this._kick();
    }
    carOwns(light) { for (const t of this._own.values()) if (t(light)) return true; return false; }
    // a give-back for each car-owned light that still has a colour of ours
    _ownRelease() { return this._own.size ? this.lights.filter((l) => this._last.has(l) && this.carOwns(l)).map((l) => ({ light: l })) : []; }

    dim(f) { if (f !== this._dim) { this._dim = f; this._frame = null; this._kick(); } }
    /** The lights' colours worked out again (a light changed zone: setting decorWith). */
    redraw() { this._frame = null; this._traceFrom(); this._kick(); }
    /**
     * A one-off write to the body module (2E <data>), sent in turn with the lights' writes (the gateway takes one at a
     * time) -> its reply, or null (no answer, or the lights not writing: none found, held, stopped).
     */
    command(data) {
        if (this._stopped || this._blocked || this._holds.size || !this.lights.length) return Promise.resolve(null);
        return new Promise((res) => { this._cmds.push({ data, res }); this._kick(); });
    }

    stop() { this._stopped = true; clearTimeout(this._timer); clearTimeout(this._onceTimer); this._cmds.splice(0).forEach((c) => c.res(null)); }

    /** Every bus with a light of ours on it given back (one write each), then once more. */
    _giveBack() {
        const buses = [];
        this.lights.forEach((l) => { if (this._last.has(l) && buses.indexOf(l.bus) < 0) buses.push(l.bus); });
        this._release = buses.map((bus) => ({ bus }));
        this._gave = [];
        this._checks = buses.length ? 1 : 0; this._checkAt = 0; this._checkOff = true;
    }

    /**
     * The next write: something to give back, else the next of the frame. Every scene goes frame by frame: every light
     * the colour of the same moment (the frame's), front to back; then the next frame from the time it is then. Lights
     * that show that colour already (and are not due for their renewal) are skipped.
     */
    _next() {
        if (this._release.length) {
            const r = this._release.shift();
            return r.light ? { r, lights: [r.light], frame: releaseFrame(r.light.bus, r.light.nad), off: true }
                : { r, lights: this.lights.filter((l) => l.bus === r.bus), frame: releaseFrame(r.bus, ALL), off: true };
        }
        if (this._blocked) return null;
        const now = this.now(), flashing = !!(this._flash && now < this._flash.until + 50), over = !!(this._overs && this._overs.size);
        if (!this.scene && !flashing && !over) return null;
        const moving = S.moves(this.scene) || flashing || over, renew = moving ? MOVE_RENEW_MS : RENEW_MS,
            // (not a flash, a turn signal's glow or an open door's light: those are to go again)
            hold = this.quietDriving && this.scene && !flashing && !over ? LONG_S : moving ? MOVE_HOLD_S : HOLD_S;
        for (let tries = 0; tries < 2; tries++) {
            if (!this._frame || !this._frame.todo.length) {
                if (this._frame && this._frame.wrote) this._frames.push(now);
                this._phase = !this._phase;             // (overlays that blink: on one frame, off the next)
                this._frame = { t: now - this.t0, todo: this._plan(now - this.t0), wrote: false };
            }
            while (this._frame.todo.length) {
                const it = this._frame.todo.shift();
                // renewed in time for its hold, which may be a shorter one than now's (#197: a blink's writes hold 5 s,
                // and the still colour after it was renewed only after 40 s: the car's own colour in between)
                const due = it.each.some((e) => { const had = this._last.get(e.light); return !same(e.want, had) || now - had.at > Math.min(renew, had.hold * 1000 - 2000); });
                if (!due) continue;
                this._frame.wrote = true;
                const bus = it.lights[0].bus;
                return { lights: it.lights, each: it.each, want: it.want, hold, keep: !!it.keep, nad: it.nad,
                    frame: it.keep ? brightFrame(bus, it.nad, it.want.bright, hold) : writeFrame(bus, it.nad, it.want.rgb, it.want.bright, hold) };
            }
        }
        return null;
    }

    /**
     * One frame's writes, every light straight from its colour to the new one. A bus whose lights all want one colour
     * gets one write to all of them (NAD 0); a bus with lights of two colours (upper and lower) a write for each light
     * that needs one: NAD 0 there put one zone's colour on the other's lights until their own writes came, a wrong
     * colour for up to a second and a half at every change and at every frame of a moving scene (#264 was its
     * renewal). The single writes go front to back over both buses, so a change sweeps through the cabin.
     * keepColour: a bus whose lights show their colours already and want one brightness (breathing in two colours)
     * gets one write that sets the brightness alone (brightFrame).
     * [{ lights (written), each: [{ light, want }] (what each of them is to show), want (written), nad, keep }]
     */
    _plan(t) {
        const whole = [], singles = [], now = this.now(), key = (w) => w.rgb.join() + '/' + w.bright;
        for (let bus = 0; bus < BUSES.length; bus++) {
            // (no scene: only the lights an overlay or a flash colours; the others keep the car's own colour)
            const all = this.lights.filter((l) => l.bus === bus);
            const at = all.map((l) => this.at(l, null, t)), on = all.filter((l, i) => at[i]), wants = at.filter((w) => w);
            if (!on.length) continue;
            const each = on.map((l, i) => ({ light: l, want: wants[i] }));
            // (NAD 0 reaches every light of the bus: only when all of them take a colour of ours)
            const every = on.length === all.length && on.length > 1;
            if (every && wants.every((w) => key(w) === key(wants[0]))) { whole.push({ lights: on, each, want: wants[0], nad: ALL }); continue; }
            const shows = (e) => { const had = this._last.get(e.light); return !!had && sameRgb(had.rgb, e.want.rgb) && now - had.at < had.hold * 1000 - 1000; };
            if (every && this.keepColour && wants.every((w) => w.bright === wants[0].bright) && each.every(shows)) {
                whole.push({ lights: on, each, want: { rgb: null, bright: wants[0].bright }, nad: ALL, keep: true });
                continue;
            }
            singles.push.apply(singles, each.map((e) => ({ lights: [e.light], each: [e], want: e.want, nad: e.light.nad })));
        }
        // the light written longest ago first, then front to back: a change goes through the cabin from the dash, and
        // colours that follow each other fast (a drag on the ring) reach every light in turn, not the front ones only
        const since = (it) => { const had = this._last.get(it.lights[0]); return had ? had.at : -Infinity; };
        singles.sort((a, b) => (since(a) - since(b)) || ((a.lights[0].y || 0) - (b.lights[0].y || 0)));
        return whole.concat(singles);
    }

    /** A still colour's writes once more (a light that missed one takes it now), or the give-back once more. */
    _again() {
        if (this._checkOff) { this._gave.forEach((bus) => this._release.push({ bus, again: true })); this._gave = []; }
        // (written again as a renewal is, colour unchanged: no NAD 0 over lights of another colour, #264)
        else this._sentNow.forEach((l) => { const had = this._last.get(l); if (had) this._last.set(l, Object.assign({}, had, { at: -Infinity })); });
        this._sentNow.clear();
        this._frame = null;
    }

    /**
     * hold(key, true): no more writes or read-backs until every key has let go; resolves once the one under way (if
     * any) is done, or after HOLD_WAIT_MS. hold(key, false): the writing goes on (a moving scene's colours are
     * renewed, as their hold ran out meanwhile).
     */
    hold(key, on) {
        if (!on) {
            if (this._holds.delete(key) && !this._holds.size) { this.log.info('lights: writing again (' + key + ' done)'); this._kick(); }
            return Promise.resolve();
        }
        if (!this._holds.size) this.log.info('lights: holding the writes (' + key + ')');
        this._holds.add(key);
        clearTimeout(this._timer); this._timer = null;
        if (!this._running) return Promise.resolve();
        return new Promise((res) => {
            const t = setTimeout(res, HOLD_WAIT_MS);
            this._idle.push(() => { clearTimeout(t); res(); });
        });
    }

    get held() { return this._holds.size > 0; }

    _kick() {
        if (this._running || this._stopped || this._holds.size || !this.lights.length) return;
        clearTimeout(this._timer); this._timer = null;
        this._run().catch((e) => this.log.warn('lights: ' + e));
    }

    async _run() {
        this._running = true;
        try {
            for (;;) {
                if (this._stopped || this._holds.size) return;
                const wait = this._pauseTill - this.now();
                if (wait > 0) {
                    // (quietDriving: the car standing again ends the pause)
                    const v = this.quietDriving ? this.speed() : null, stands = typeof v === 'number' && v <= STANDS_KMH;
                    if (!stands) this._rolled = true;
                    if (stands && this._rolled) { this._rolled = false; this._pauseTill = 0; continue; }
                    this._timer = setTimeout(() => this._kick(), this.quietDriving ? Math.min(wait, STAND_LOOK_MS) : wait);
                    return;
                }
                if (this._cmds.length) {
                    const c = this._cmds.shift();
                    let r = null;
                    try { r = await this.diag.physical(this.bdc, 0x2e, c.data, 1500, echo(0x2e, c.data), { retryBaseMs: 20, maxRetries: 10 }); } catch (e) { r = null; }
                    c.res(r);
                    continue;
                }
                if (this._driving()) {
                    // quietDriving: nothing sent until the car (nearly) stands, then every colour anew (the car may have
                    // taken its own back meanwhile)
                    if (!this._waits) {
                        this._waits = true;
                        this.error = 'colours change when the car stops';
                        this.log.info('lights: driving (' + kmh(this.speed()) + '): nothing sent until the car stops');
                        this.emit('change');
                    }
                    this._timer = setTimeout(() => this._kick(), STAND_LOOK_MS);
                    return;
                }
                if (this._waits) {
                    this._waits = false; this.error = null; this._last.clear(); this._frame = null; this._traceFrom();
                    this.log.info('lights: slow or standing again (' + kmh(this.speed()) + '): writing');
                    this.emit('change');
                }
                if (this._checkAt && this.now() >= this._checkAt && !this._release.length) { this._checkAt = 0; this._again(); continue; }
                const w = this._next();
                if (!w) {
                    // all written: a still colour (or giving back) sent once more a little later
                    if (this._checks > 0 && !this._checkAt) { this._checks--; this._checkAt = this.now() + (this.checkMs || AGAIN_MS); }
                    // nothing due: a moving scene looks again soon, a still one when its next renewal is due
                    const moving = S.moves(this.scene) || !!(this._flash && this.now() < this._flash.until);
                    const next = this._checkAt ? Math.max(20, this._checkAt - this.now()) : moving ? 40 : 1000;
                    if ((!this._blocked && (this.scene || moving)) || this._checkAt) this._timer = setTimeout(() => this._kick(), next);
                    return;
                }
                let reply = null;
                const sent = this.now();
                // one write at a time (the gateway takes no second); a busy gateway is asked again soon, not after 1 s
                try { reply = await this.diag.physical(this.bdc, 0x2e, w.frame, 1500, echo(0x2e, w.frame), { retryBaseMs: 20, maxRetries: 10 }); } catch (e) { this.error = String(e && e.message || e); }
                if (this._trace > 0) {
                    this._trace--;
                    const f = w.frame, what = w.off ? 'off' : (w.keep ? 'brightness ' + f[4] + ', colour kept' : f.slice(5, 8).join(',') + ' at ' + f[4]) + ' for ' + f[8] + ' s';
                    this.log.info('lights: write +' + (sent - this._traceT) + ' ms bus ' + (f[0] === BUSES[0].write[0] ? 1 : 2) + ' NAD ' + f[2] + ': ' + what
                        + ' -> ' + (reply ? reply.slice(0, 3).map((x) => x.toString(16)).join(' ') : 'no answer') + ', ' + (this.now() - sent) + ' ms');
                }
                if (reply && reply[0] === 0x6e) {
                    this._fails = 0; this.writes++; this._times.push(this.now());
                    if (this._quiet && this._quiet.told) this.log.info('lights: answered again after ' + Math.round((this.now() - this._quiet.at) / 1000) + ' s, at ' + kmh(this.speed()));
                    this._quiet = null;
                    // (a bus given back: once more later; one not taken is not)
                    if (w.off && w.r.bus !== undefined && !w.r.again && this._gave.indexOf(w.r.bus) < 0) this._gave.push(w.r.bus);
                    if (w.off) w.lights.forEach((l) => this._last.delete(l));
                    else w.each.forEach((e) => {
                        this._last.set(e.light, { rgb: e.want.rgb, bright: e.want.bright, at: this.now(), hold: w.hold });
                        this._sentNow.add(e.light);
                    });
                    if (this._blocked && !w.off) this._giveBack();
                    if (this.error) { this.error = null; this.emit('change'); }
                } else {
                    // a give-back not taken: tried RELEASE_TRIES times, then left (the light's colour runs out by itself
                    // within its hold), so a body module that has gone to sleep is not asked again and again
                    if (w.off && (w.r.tries || 0) + 1 < RELEASE_TRIES) this._release.push(Object.assign({}, w.r, { tries: (w.r.tries || 0) + 1 }));
                    this.error = reply ? 'the body module refused (' + (reply[2] || 0).toString(16) + ')' : this.error || 'no answer from the body module';
                    if (!reply && !this._quiet) { this._quiet = { at: sent, speed: this.speed(), told: false }; this.emit('silent'); }
                    if (++this._fails >= FAILS) {
                        this.log.warn('lights: ' + this.error + ', pausing');
                        this._fails = 0; this._pauseTill = this.now() + PAUSE_MS;
                        this._last.clear();
                        this.emit('change');
                        if (!reply && !this._blocked) { if (this._quiet) this._quiet.told = true; await this._silent(); }
                    }
                }
            }
        } finally {
            this._running = false;
            const idle = this._idle; this._idle = [];
            idle.forEach((f) => f());
        }
    }
}

module.exports = { Lights, HOLD_S, RENEW_MS, MOVE_HOLD_S };
