'use strict';
/* The settings drawn over an app's page (runtime/sheet.js): the controller, touch, and when it is drawn. */
const assert = require('assert');
process.env.MGU_APP_THEME = 'modern';
const { listSheet } = require('../runtime/sheet');
const { Recorder } = require('../runtime/record');
const { THEMES } = require('../runtime/themes');

const schema = [
    { key: 'layout', type: 'choice', label: 'Layout', options: [['a', 'Full'], ['b', 'Window']] },
    { key: 'sound', type: 'bool', label: 'Sound' },
    { key: 'edge', type: 'choice', label: 'Edge', options: Array.from({ length: 30 }, (_, i) => [i, i + ' px']) },
    { key: 'secret', type: 'bool', label: 'Secret', hidden: true },
    { key: 'grid', type: 'bool', label: 'Grid', group: 'Developer options' },
    { key: 'fps', type: 'bool', label: 'Rate', group: 'Developer options' },
    { key: 'late', type: 'bool', label: 'Late', group: 'Developer options' },
];
const v = { layout: 'a', sound: false, edge: 0, grid: false, fps: false, late: false };
let sets = 0;
const settings = {
    schema, get: (k) => v[k], set: (k, x) => { v[k] = x; sets += 1; }, cycle() {}, shown: (s) => !s.hidden,
    display: (k) => { const s = schema.find((q) => q.key === k); return (s.options.find((o) => o[0] === v[k]) || [])[1]; },
};
const theme = Array.isArray(THEMES) ? THEMES[0] : THEMES[Object.keys(THEMES)[0]];
const sh = listSheet(settings, null, { version: '1' });
const r = new Recorder(1600, 560, {});
const draw = () => { r.reset(); return sh.draw(r, theme); };
const settle = () => { let n = 0; do { draw(); n += 1; } while (sh.moving() && n < 100); return n; };
const turn = (n) => { for (let i = 0; i < Math.abs(n); i++) sh.move(n < 0 ? -1 : 1); };

draw();
assert.strictEqual(sh.moving(), false, 'nothing moves: nothing to draw');
assert.deepStrictEqual(sh.rows().map((x) => x.label), ['Layout', 'Sound', 'Edge', 'Developer options']);

// a value picked with the controller; the list of settings stays while it is open
sh.press();
assert.ok(sh.open && sh.sub === 0);
assert.strictEqual(sh.rows().length, 4, 'the settings stay beside the values');
turn(1); draw(); turn(5);
assert.strictEqual(sh.sub, 1, 'it stops at the last value');
sh.press();
assert.deepStrictEqual([v.layout, sh.open, sh.focus], ['b', null, 0]);
// picked again: not set again; Back leaves it as it was
sets = 0; sh.press(); sh.press(); sh.press(); turn(-9); assert.ok(sh.top()); sh.press();
assert.deepStrictEqual([sets, v.layout, sh.open, sh.focus], [0, 'b', null, 0]);

// a switch, a long list (it glides, then stands still)
turn(1); sh.press(); assert.strictEqual(v.sound, true);
turn(1); sh.press(); turn(25); draw();
assert.ok(sh.moving() && settle() < 60, 'glides to the value, and ends');
sh.press(); assert.strictEqual(v.edge, 25);

// a group: opened, left where it was opened
turn(1); settle(); sh.press(); draw();
assert.deepStrictEqual(sh.rows().map((x) => x.label), ['Grid', 'Rate', 'Late']);
sh.press(); assert.strictEqual(v.grid, true);
turn(-1); assert.strictEqual(sh.press(), null);
assert.deepStrictEqual([sh.group, sh.focus], [null, 3]);
turn(-9); assert.strictEqual(sh.press(), 'close');

// touch: a switch's row, a value beside the setting, Done
settle(); sh.focus = 0; let t = settle() && draw();
const left = t.filter((q) => q.x < 900 && q.h > 40), right = () => draw().filter((q) => q.x > 900);
left[1].act(); assert.strictEqual(v.sound, false);
right()[1].act(); assert.strictEqual(v.sound, true, 'On, beside the switch');
assert.strictEqual(right()[0].act(), 'close');
t = draw();
t.forEach((q) => assert.ok(q.x >= 0 && q.x + q.w <= 1600 && q.h >= 0, 'inside the page'));

// a finger scrolls the open list at once and it stays there
sh.focus = 2; sh.press(); settle(); sh.scroll(-300); assert.ok(sh.moving()); draw(); assert.ok(!sh.moving()); sh.release(); draw();
assert.ok(!sh.moving());
// closed while its list still glides: nothing left moving
turn(20); draw(); assert.ok(sh.moving()); sh.back(); settle(); assert.ok(!sh.moving());
console.log('settings sheet: ok');
