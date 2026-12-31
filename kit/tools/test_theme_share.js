'use strict';
// One colour theme for every app (kit/runtime/theme_share.js): the theme picked last in any app reaches the others, those
// closed at the time too, also after a restart of the head unit; an app without the setting is left alone. No SDK or car:
//   node kit/tools/test_theme_share.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KIT = path.join(__dirname, '..', 'runtime');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-share-')), shm = path.join(tmp, 'tmp');
fs.mkdirSync(shm); process.env.MGU_THEME_DIR = shm;
const { ThemeShare, withSwitch } = require(path.join(KIT, 'theme_share')), { ids, theme, THEMES } = require(path.join(KIT, 'themes'));
// the real Settings class, cut out of mgu.js as hu-stub.js does
const cls = fs.readFileSync(path.join(KIT, 'mgu.js'), 'utf8').replace(/\r\n/g, '\n').match(/class Settings[\s\S]*?\n}\n/)[0];
const SCHEMA = [{ key: 'theme', label: 'Colour theme', type: 'choice', default: 'm_tricolour', options: ids().map((x) => [x, x]) }, { key: 'a', type: 'bool', default: false }];
const OFFERED = withSwitch(SCHEMA);
let clock = 1000, n = 0;
const on = [];
function app(id, schema) {
    const d = path.join(tmp, id); if (!fs.existsSync(d)) fs.mkdirSync(d);
    const { Settings } = new Function('fs', 'path', 'DATA_DIR', 'log', cls + '\nreturn { Settings };')(fs, path, d, console);
    const s = new Settings(schema || OFFERED), heard = [];
    s.onChange((k, v) => heard.push(k + '=' + v));
    const share = new ThemeShare(id, s, { ids: ids(), now: () => clock }).start();
    on.push(share);
    return { s, share, heard, saved: () => JSON.parse(fs.readFileSync(path.join(d, 'settings.json'), 'utf8')) };
}
const t = (name, fn) => { fn(); n++; console.log('ok   ' + name); };
const restart = () => { on.splice(0).forEach((x) => x.close()); fs.readdirSync(shm).forEach((f) => fs.unlinkSync(path.join(shm, f))); };

t('every theme names itself', () => ids().forEach((i) => assert.strictEqual(theme(i).id, i)) || assert.ok(THEMES.ice));
let a = app('a'), b = app('b'), c;
t('nothing picked: nothing shared', () => { a.share.look(); b.share.look(); assert.deepStrictEqual([fs.readdirSync(shm).length, b.heard.length], [0, 0]); });
t('off by default, right after the theme: a theme picked stays in its app', () => {
    assert.deepStrictEqual(OFFERED.map((s) => s.key), ['theme', 'themeAll', 'a']); assert.strictEqual(withSwitch([SCHEMA[1]]).length, 1); assert.strictEqual(withSwitch(OFFERED), OFFERED);
    a.s.set('theme', 'amber', 'user'); b.share.look(); assert.deepStrictEqual([fs.readdirSync(shm).length, b.s.get('theme')], [0, 'm_tricolour']);
});
t('switched on in one: on in the others, with its theme', () => { a.s.set('themeAll', true, 'user'); b.share.look(); assert.deepStrictEqual([b.s.get('themeAll'), b.s.get('theme')], [true, 'amber']); clock++; b.heard.length = 0; });
t('picked in one, the other has it, once, and keeps it', () => {
    a.s.set('theme', 'ice', 'user'); b.share.look(); b.share.look();
    assert.deepStrictEqual([b.s.get('theme'), b.heard, b.saved().theme], ['ice', ['theme=ice'], 'ice']);
    assert.strictEqual(b.s.history().length, 0, 'not a change of this app\'s own');
});
t('the newest wins, also with the clock back', () => { clock = 5; b.s.set('theme', 'amber', 'user'); a.share.look(); assert.strictEqual(a.s.get('theme'), 'amber'); });
t('an app closed then has it when it opens', () => { c = app('c'); assert.strictEqual(c.s.get('theme'), 'amber'); });
t('the head unit restarted: one app that starts brings it to one that never had it', () => { restart(); clock = 2000; a = app('a'); const d = app('d'); assert.strictEqual(d.s.get('theme'), 'amber'); });
t('settings undone or reset here: that theme goes out', () => {
    a.s.set('theme', 'm_red', 'user'); a.s.restore(0); b = app('b'); assert.deepStrictEqual([a.s.get('theme'), b.s.get('theme')], ['amber', 'amber']);
    a.s.resetDefaults(); b.share.look(); assert.deepStrictEqual([b.s.get('themeAll'), b.s.get('theme')], [false, 'amber'], 'switched off: each keeps its own');
    a.s.set('themeAll', true, 'user'); b.share.look(); assert.strictEqual(b.s.get('theme'), 'm_tricolour');
});
t('other settings do not touch it, nor a broken or unknown file', () => {
    const at = a.share.at(); a.s.set('a', true, 'user'); assert.strictEqual(a.share.at(), at);
    fs.writeFileSync(path.join(shm, 'mgu-theme-x.json'), '{"id":"pink","at":9e15,"all":true}'); fs.writeFileSync(path.join(shm, 'mgu-theme-y.json'), '{"id":');
    a.share.look(); assert.strictEqual(a.s.get('theme'), 'm_tricolour');
});
t('an app without the setting is left alone', () => { const g = app('game', [SCHEMA[1]]); g.share.look(); assert.ok(!('theme' in g.s.values) && !fs.existsSync(path.join(shm, 'mgu-theme-game.json'))); });
on.forEach((x) => x.close());
console.log('theme share: ' + n + ' checks, all passed');
