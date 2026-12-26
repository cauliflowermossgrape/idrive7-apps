'use strict';
// kit/runtime/wheel.js: the steering wheel's roller and menu button for an app's own menu (discussion #190):
// the car's values (names or numbers) to { menu, steps, press }, holding through the renderer client.
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const W = require(path.join(ROOT, 'kit', 'runtime', 'wheel.js'));
const { RenderClient } = require(path.join(ROOT, 'kit', 'runtime', 'renderd.js'));
let fails = 0, n = 0;
const ok = (c, what) => { n++; if (!c) { fails++; console.log('FAIL ' + what); } };
const log = { info() {}, warn() {}, error() {} };

ok(W.pressed('TASTER_GEDRUECKT') === true && W.pressed('KEINE_AKTION') === false && W.pressed('SIGNAL_UNGUELTIG') === null, 'the menu button by name');
ok(W.pressed('RAENDELRAD_GEDRUECKT') === true && W.pressed('INIT__S__KEINE_BETAETIGUNG') === false, 'the roller press by name');
ok(W.pressed(1) === true && W.pressed(0) === false && W.pressed(3) === null, 'and by number');
ok(W.steps(127) === 0 && W.steps(129) === 2 && W.steps(125) === -2 && W.steps(255) === null, 'steps: from the rest (127), 255 invalid');

// the wheel's messages through a fake signals.watch
let fields = null, iface = null;
const signals = { watch: (i, inst, f) => { iface = i; fields = f; return Promise.resolve({}); } };
const display = { wheeling: false, wheel(on) { this.wheeling = on; }, wheelAvailable: () => true };
const w = W.create(display, signals, log);
const got = [];
w.onInput((e) => got.push(e));
ok(iface === W.IFACE && fields, 'onInput watches SteeringWheelPushButton');
fields.statusRotarySteps({ operationStepsKnurlSteeringWheel: 128 });
fields.statusRotarySteps({ operationStepsKnurlSteeringWheel: 127 });
fields.statusRotaryPress({ operationPushButtonKnurlSteeringWheel: 'RAENDELRAD_GEDRUECKT' });
fields.statusSpecialFunctionButton({ operationPushButtonSpecialFunction: 'TASTER_GEDRUECKT' });
fields.statusSpecialFunctionButton({ operationPushButtonSpecialFunction: 'SIGNAL_UNGUELTIG' });
ok(got.length === 4, 'one event per valid message (' + got.length + ')');
ok(got[0].steps === 1 && got[1].steps === 0 && got[2].press === true && got[2].steps === 0 && got[3].menu === true, 'steps, then the press, then the menu button: ' + JSON.stringify(got));
w.hold(true);
ok(display.wheeling === true && w.available() === true, 'hold(true) goes to the display');
w.hold(false);
ok(display.wheeling === false, 'hold(false)');

// the renderer client: X_WHEEL (0x4d520006) on, repeated, off; the capability bit
const sent = [];
const rc = new RenderClient('t', log, { native: true });
rc.native = true; rc.connected = true;
rc._write = (b) => { sent.push([b.readUInt32LE(0), b.readUInt32LE(8)]); return true; };
rc.wheel(true);
ok(sent.length === 1 && sent[0][0] === 0x4d520006 && sent[0][1] === 1, 'X_WHEEL 1');
setTimeout(() => {
    ok(sent.length >= 2 && sent[sent.length - 1][1] === 1, 'repeated while held (' + sent.length + ')');
    rc.wheel(false);
    ok(sent[sent.length - 1][0] === 0x4d520006 && sent[sent.length - 1][1] === 0, 'X_WHEEL 0 at once');
    const k = sent.length;
    setTimeout(() => {
        ok(sent.length === k, 'nothing after letting go');
        const ready = Buffer.alloc(8 + 12); ready.writeUInt32LE(0x4d520101, 0); ready.writeUInt32LE(12, 4); ready.writeUInt32LE(64, 16);
        rc._data(ready);
        ok(rc.info && rc.info.wheel === true && rc.info.controller === false, 'READY caps 64: info.wheel');
        console.log('wheel: ' + n + ' checks, ' + fails + ' failed');
        process.exit(fails ? 1 : 0);
    }, 600);
}, 1100);
