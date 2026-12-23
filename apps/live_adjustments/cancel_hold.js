'use strict';
/*
 * cancel_hold.js - EXPERIMENTAL, ships Off (setting "Steering wheel: hold Cancel"): HOLD the cruise
 * control's Cancel key 4 s (or 2 or 3, its own setting) -> xDrive off; hold it again -> back on (where "xDrive on" is offered).
 * Or (the setting's "flap", #342) the exhaust flap: Open, and back to what was chosen before. That one runs with the
 * ignition on, driving too (flapWindow): it only reads the BDC, and the flap's own command is the app's usual one.
 * The switch runs through XDriveControl.triggerToggle(), which enforces the SAME gate (Stationary: speed < 0.5, the
 * "xDrive control" setting, a live diagnostic link), so this never fires while the car moves.
 *
 * How the press is seen: the head unit gets no event for these keys (they are not among the
 * steering-wheel buttons the MGU receives). The BDC (body domain controller, 0x40) reads the MFL
 * keys over LIN and reports them by UDS 22, under a DID that depends on the BDC variant:
 *   - BDC_G05: 0xE4B4 LENKRAD_MFL_TASTEN, 18 one-byte fields; STAT_FGR_OFF (index 5) is the
 *     Cancel key, 00 / 01 pressed (STAT_FGR_LIM, index 15, is LIM: not used, it switches the
 *     speed limiter on). Seen on a G01 X3 M40i: 22 D0 81 -> 7F 22 31, then E4B4.
 *   - BDC_G11: 0xD081 LENKRAD_MFL, 14 one-byte fields, none documented as Cancel.
 * D081 is tried first, E4B4 when it is refused. This module polls every 250 ms through the kit's
 * ReadOnlyDiag, which can only send reads (no session, no write can leave through it), and only
 * while the setting is on, xDrive (experimental) is on, the ignition is on and the car is
 * stationary (the gate's own speed check): the switch cannot fire anywhere else, and with the
 * ignition off nothing is sent, so the car's network is never kept awake by it.
 *
 * On E4B4 the Cancel byte is known. On D081 (or if E4B4's byte is not the one on a wheel) the key
 * is LEARNED once: Settings -> "Steering wheel: hold Cancel" -> Learn, then hold Cancel ~3 s and
 * release. The fields that changed while held AND went back on release become the key's signature
 * (a field that stays set after release is a latch, not the key, and is left out). Every change of
 * the BDC's bytes is logged ("wheel E4B4 ..."), so the log shows what each key does.
 *
 * Only the hold is used: a short press can fall between two polls.
 */
const BDC = 0x40;
const DIDS = [0xD081, 0xE4B4];         // BDC_G11 LENKRAD_MFL, BDC_G05 LENKRAD_MFL_TASTEN
// The trigger key is Cancel (cruise OFF / interrupt): on its own it does nothing when the cruise
// control is not running. LIM is not used: it switches the speed limiter on.
const KNOWN = { 0xE4B4: [[5, 0x01]] };  // STAT_FGR_OFF = 01 (pressed); STAT_FGR_LIM would be [15, 01]
const DID_SGBD_INDEX = 0xF150;
const POLL_MS = 250;
const HOLD_MS = 4000;                  // hold the key this long -> fire (xDrive off / back on), unless the setting says 2 or 3 s
const HOLDS = ['2', '3', '4'];         // seconds (setting xdriveWheelHold, #342: the first read of the key can come a second late)
const LEARN_HOLD_MS = 1500;            // learn: the same change held this long is the candidate
const LEARN_RELEASE_MS = 20000;        // learn: ...and some of it must go back within this
const REARM_MS = 3000;                 // ignore holds for this long after a fire
const WAKE_MS = 10000;                 // retry a BDC that stopped answering (ignition off, asleep)
const SETTING = 'xdriveWheel';         // off | learn | on (xDrive) | flap (the exhaust flap, #342)
const SIGNATURE = 'xdriveWheelKey';      // learned "E4B4:index=value,..." (hex values; no prefix = D081), kept in settings.json

const hx = (b) => ('0' + (b & 0xFF).toString(16)).slice(-2).toUpperCase();
const hexOf = (bytes) => bytes.map(hx).join(' ');
const didHex = (d) => d.toString(16).toUpperCase();
/** "E4B4:15=01" -> { did: 0xE4B4, sig: [[15, 1]] }; "3=01" (0.2.x) is a D081 signature */
function parseStored(s) {
    if (typeof s !== 'string' || !s) return null;
    const m = /^([0-9A-Fa-f]{4}):(.*)$/.exec(s);
    const sig = parseSignature(m ? m[2] : s);
    return sig ? { did: m ? parseInt(m[1], 16) : 0xD081, sig } : null;
}
function parseSignature(s) {
    if (typeof s !== 'string' || !s) return null;
    const out = s.split(',').map((p) => p.split('=')).filter((p) => p.length === 2)
        .map((p) => [parseInt(p[0], 10), parseInt(p[1], 16)]).filter((p) => p[0] >= 0 && p[1] >= 0);
    return out.length ? out : null;
}
const formatSignature = (sig) => sig.map((p) => p[0] + '=' + hx(p[1])).join(',');

class CancelHold {
    /** opts: { fire: () => Promise, armed: () => bool (xDrive control on), window: () => bool (ignition on and
     *  stationary), quiet?: () => bool (skip this poll), now?, link? (ReadOnlyDiag-like), setTimer? } */
    constructor(ctx, opts) {
        this.ctx = ctx;
        this.log = ctx.log;
        this.settings = ctx.settings;
        this.fire = opts.fire;
        this.armed = opts.armed || (() => true);
        this.window = opts.window || (() => true);
        // the exhaust flap's shortcut (#342): its action, and when it is read (the ignition on, at any speed)
        this.fireFlap = opts.fireFlap || (() => null);
        this.flapWindow = opts.flapWindow || this.window;
        this.quiet = opts.quiet || (() => false);   // another request of this app is out: skip this poll
        this.paused = false;            // the setting is on but the ignition is off or the car moves
        this.now = opts.now || (() => Date.now());
        this.link = opts.link || null;
        this.setTimer = opts.setTimer || ((fn, ms) => { const t = setInterval(fn, ms); if (t.unref) t.unref(); return t; });
        this.timer = null;
        this.polling = false;
        this.supported = null;          // false: the BDC refused every DID (this BDC does not report the MFL keys)
        this.didAt = 0;                 // index in DIDS being tried / used
        this.bdcIndex = null;
        this.bytes = null;              // last D081 data (14 bytes)
        this.idle = null;               // D081 with no button pressed (taken when polling / learning starts)
        this.downAt = 0;                // the key held since
        this.firedFor = 0;
        this.blockedUntil = 0;
        this.learn = null;              // { key, candidate, since, heldAt }
        this.lastWake = 0;
        this.note = null;
    }

    get mode() { const m = this.settings && this.settings.get(SETTING); return m === 'learn' || m === 'on' || m === 'flap' ? m : 'off'; }
    /** what the hold does: 'xDrive off / on' or 'exhaust flap open / back' */
    get action() { return this.mode === 'flap' ? 'exhaust flap open / back' : 'xDrive off / on'; }
    /** how long the key has to be held, ms */
    get holdMs() { const s = String(this.settings && this.settings.get('xdriveWheelHold')); return HOLDS.indexOf(s) >= 0 ? Number(s) * 1000 : HOLD_MS; }
    get did() { return DIDS[this.didAt]; }
    /** The key's signature for the DID in use: learned for it, else the documented one (E4B4). */
    get signature() {
        const st = parseStored(this.settings && this.settings.get(SIGNATURE));
        if (st && st.did === this.did) return st.sig;
        return KNOWN[this.did] || null;
    }
    /** Poll only when it can matter: learning, or the gesture on with xDrive control on; and only with the
     *  ignition on and the car stationary. */
    active() {
        const wanted = this.mode === 'learn' || this.mode === 'flap' || (this.mode === 'on' && this.armed());
        const open = wanted && !!(this.mode === 'flap' ? this.flapWindow() : this.window());
        if (wanted && !open !== this.paused) {
            this.paused = !open;
            this.log.info('wheel: ' + (this.paused ? (this.mode === 'flap' ? 'paused (ignition off)' : 'paused (ignition off or moving)') : 'polling the BDC'));
            if (this.paused) { this.downAt = 0; this.learn = null; }
        }
        if (!wanted) this.paused = false;
        return open;
    }

    start() {
        if (this.settings && this.settings.onChange) {
            this.settings.onChange((key, value) => {
                if (key !== SETTING) return;
                this.idle = null; this.learn = null; this.downAt = 0; this.note = null;
                if (this.supported === false) { this.supported = null; this.didAt = 0; this.bytes = null; }   // a settings change checks the BDC again
                this.log.info('wheel: Cancel hold ' + value);
            });
        }
        const st = parseStored(this.settings && this.settings.get(SIGNATURE));
        this.log.info('wheel: Cancel hold ' + this.mode + (st ? ' (learned ' + didHex(st.did) + ':' + formatSignature(st.sig) + ')' : ' (E4B4: byte 6 known; D081: to be learned)'));
        this.timer = this.setTimer(() => { this.poll().catch((e) => this.log.warn('wheel poll: ' + e)); }, POLL_MS);
    }

    stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

    async _link() {
        if (this.link) return this.link;
        const { ReadOnlyDiag } = require('./kit/readonly-diag');   // the kit is vendored at build time
        this.link = await new ReadOnlyDiag(this.ctx.signals, this.log, { gapMs: 25 }).init();
        return this.link;
    }

    /** One 22 D0 81 to the BDC; the reply drives learning and the hold. */
    async poll() {
        if (this.polling || this.supported === false || !this.active() || this.quiet()) return;
        this.polling = true;
        try {
            const link = await this._link();
            if (!link.available) return;
            if (link.silent && link.silent(BDC) && this.now() - this.lastWake >= WAKE_MS) { this.lastWake = this.now(); link.wake(BDC); }
            if (this.bdcIndex === null) {
                const id = await link.read(BDC, DID_SGBD_INDEX);
                if (id && id[0] === 0x62) { this.bdcIndex = hexOf(id.slice(3)).replace(/ /g, '').replace(/^0+(?=.{6})/, ''); this.log.info('wheel: BDC ' + this.bdcIndex); }
            }
            this.onReply(await link.read(BDC, this.did));
        } finally { this.polling = false; }
    }

    /** A D081 reply (or null / undefined when none came). Exposed for the tests. */
    onReply(uds) {
        if (!uds || !uds.length) return;                       // no answer: keep the state, try again
        const did = this.did, name = didHex(did);
        if (uds[0] === 0x7F) {
            if (this.supported !== true && this.didAt + 1 < DIDS.length) {
                this.log.info('wheel: BDC refused 22 ' + name + ' (7F 22 ' + hx(uds[2]) + '), trying ' + didHex(DIDS[this.didAt + 1]));
                this.didAt++;
                this.idle = null; this.bytes = null;
                return;
            }
            this.supported = false;
            this.note = 'This BDC does not report the steering-wheel buttons (NRC ' + hx(uds[2]) + ')';
            this.log.warn('wheel: BDC refused 22 ' + name + ' (7F 22 ' + hx(uds[2]) + ') - Cancel gesture unavailable');
            return;
        }
        if (uds[0] !== 0x62 || uds[1] !== (did >> 8) || uds[2] !== (did & 0xFF)) return;
        if (this.supported !== true) this.log.info('wheel: BDC reports the MFL keys in ' + name + (KNOWN[did] ? ' (Cancel byte known)' : ' (Cancel byte to be learned)'));
        this.supported = true;
        const bytes = uds.slice(3), now = this.now();
        if (!this.bytes || hexOf(bytes) !== hexOf(this.bytes)) this.log.info('wheel ' + name + ' ' + hexOf(bytes));
        this.bytes = bytes;
        if (!this.idle) { this.idle = bytes.slice(); this.log.info('wheel: idle ' + name + ' ' + hexOf(bytes)); return; }
        if (this.mode === 'learn') this._learn(bytes, now);
        else if (this.mode === 'on' || this.mode === 'flap') this._hold(bytes, now);
    }

    _diff(bytes) { const out = []; bytes.forEach((b, i) => { if (b !== this.idle[i]) out.push([i, b]); }); return out; }

    _learn(bytes, now) {
        const diff = this._diff(bytes), key = formatSignature(diff);
        const L = this.learn;
        if (!L || !L.heldAt) {
            // waiting for one change held LEARN_HOLD_MS
            if (!diff.length) { this.learn = null; this.note = 'Hold Cancel about 3 s, then release'; return; }
            if (!L || L.key !== key) { this.learn = { key, candidate: diff, since: now, heldAt: 0 }; return; }
            if (now - L.since >= LEARN_HOLD_MS) { L.heldAt = now; this.note = 'Got it · now release Cancel'; this.log.info('wheel: learn candidate ' + key); }
            return;
        }
        // held: the fields that go back to idle on release are the button
        const back = L.candidate.filter((p) => bytes[p[0]] === this.idle[p[0]]);
        if (back.length) {
            const latched = L.candidate.filter((p) => back.indexOf(p) < 0);
            this.log.info('wheel: learned Cancel = ' + formatSignature(back) + (latched.length ? ' (latched, left out: ' + formatSignature(latched) + ')' : ''));
            this.settings.set(SIGNATURE, didHex(this.did) + ':' + formatSignature(back));
            // (to the xDrive switch with xDrive on, else to the exhaust flap's shortcut)
            this.settings.set(SETTING, this.armed() ? 'on' : 'flap');   // resets learn / idle through onChange
            this.note = 'Cancel learned · hold Cancel ' + this.holdMs / 1000 + ' s: ' + this.action;
        } else if (now - L.heldAt >= LEARN_RELEASE_MS) {
            this.log.warn('wheel: learn failed - ' + L.key + ' did not go back after release (a latch, not the button)');
            this.learn = null;
            this.note = 'Not learned: that value stays after release · try again';
        }
    }

    _hold(bytes, now) {
        const sig = this.signature;
        const down = !!sig && sig.every((p) => bytes[p[0]] === p[1]);
        if (!down) { this.downAt = 0; return; }
        if (!this.downAt) { this.downAt = now; this.log.info('wheel: Cancel down'); }
        if (now < this.blockedUntil || this.firedFor === this.downAt) return;
        if (now - this.downAt >= this.holdMs) {
            this.firedFor = this.downAt;
            this.blockedUntil = now + REARM_MS;
            this.log.info('wheel: Cancel held ' + (now - this.downAt) + ' ms -> ' + this.action);
            const fire = this.mode === 'flap' ? this.fireFlap : this.fire;
            Promise.resolve().then(() => fire()).catch((e) => this.log.error('wheel fire', e));
        }
    }

    /** Kept for main.js: the hold is finished by the poll replies, nothing to do per frame. */
    tick() {}

    /** For the screen. */
    view() {
        const sig = this.signature;
        let text;
        if (this.supported === false) text = this.note;
        else if (this.mode === 'off') text = 'Cancel gesture off (Settings)';
        else if (this.paused) text = this.mode === 'flap' ? 'Cancel hold waits for: ignition on' : 'Cancel hold waits for: ignition on, car stationary';
        else if (this.mode === 'learn') text = this.note || 'Learn: hold Cancel about 3 s, then release';
        else if (this.supported === null) text = 'Looking for the steering-wheel buttons in the BDC...';
        else if (!sig) text = 'Cancel not learned yet · Settings > Steering wheel: hold Cancel > Learn';
        else if (this.downAt) text = 'Cancel held ' + Math.min(this.holdMs / 1000, Math.floor((this.now() - this.downAt) / 1000)) + ' / ' + (this.holdMs / 1000) + ' s';
        else text = this.note || (this.mode === 'flap' ? 'Hold Cancel ' + this.holdMs / 1000 + ' s: exhaust flap open / back' : 'Hold Cancel ' + this.holdMs / 1000 + ' s: xDrive off / back on');
        return { mode: this.mode, learned: !!sig, text, bdc: this.bdcIndex, did: didHex(this.did), raw: this.bytes ? hexOf(this.bytes) : null };
    }
}

module.exports = { CancelHold, parseSignature, parseStored, formatSignature, HOLD_MS, HOLDS, POLL_MS, DIDS };
