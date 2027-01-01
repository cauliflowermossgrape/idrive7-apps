'use strict';
// Settings > App theme (kit/runtime/design.js): every app offers it, Classic by default; the settings go over to the other
// theme while they are open; the Modern theme's own settings are not offered in Classic; the theme is shared with the other
// apps only where that is switched on. No SDK or car:  node kit/tools/test_app_theme.js
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const ROOT = path.join(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'app-theme-')), shm = path.join(tmp, 'tmp');
fs.mkdirSync(shm); process.env.MGU_THEME_DIR = shm;
const D = require(path.join(KIT, 'design')), { ThemeShare, withSwitch } = require(path.join(KIT, 'theme_share')), themes = require(path.join(KIT, 'themes'));
const { listSheet } = require(path.join(KIT, 'sheet')), { Recorder } = require(path.join(KIT, 'record'));
const cls = fs.readFileSync(path.join(KIT, 'mgu.js'), 'utf8').replace(/\r\n/g, '\n').match(/class Settings[\s\S]*?\n}\n/)[0];
const git = require('child_process').spawnSync('git', ['ls-files', 'apps/*/app.json'], { cwd: ROOT, encoding: 'utf8' });
const APPS = (git.status === 0 && git.stdout.trim() ? git.stdout.trim().split('\n') : fs.readdirSync(path.join(ROOT, 'apps')).map((a) => 'apps/' + a + '/app.json')).map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')));
const shares = [];
function open(id, schema) {
    const d = path.join(tmp, id); if (!fs.existsSync(d)) fs.mkdirSync(d);
    const { Settings } = new Function('fs', 'path', 'DATA_DIR', 'log', cls + '\nreturn { Settings };')(fs, path, d, console);
    const s = new Settings(withSwitch(schema)), share = new ThemeShare(id, s, { ids: themes.ids() }).start();
    shares.push(share);
    return { s, share };
}
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok   ' + name); };
const draw = (sh) => { const r = new Recorder(1600, 520, {}); return sh.draw(r, themes.THEMES.m_tricolour); };

APPS.forEach((spec) => t(spec.title + ': App theme first, Classic by default; its settings in both themes, changed with them open', () => {
    const { s } = open(spec.id, spec.settings);
    D.set(s.get(D.KEY)); s.onChange((k, v) => { if (k === D.KEY) D.set(v); });
    assert.deepStrictEqual([spec.settings[0].key, spec.settings[0].type, s.get(D.KEY), D.modern()], [D.KEY, 'choice', 'classic', false]);
    assert.strictEqual(new Set(spec.settings.map((x) => x.key)).size, spec.settings.length, 'no key twice');
    const sh = listSheet(s, null, {}), names = () => sh.rows().map((x) => x.label);
    draw(sh); const classic = names();
    assert.ok(classic.indexOf('More pages and data') < 0 && classic.indexOf('Same theme in all apps') >= 0);
    sh.focus = names().indexOf('App theme'); sh.onClose = 'kept';
    s.set(D.KEY, 'modern', 'user'); draw(sh);
    assert.deepStrictEqual([D.modern(), names()[sh.focus], sh.onClose], [true, 'App theme', 'kept']);
    // every setting of Classic is offered in Modern too, there or in a group, whatever switches it on
    const keys = (modern) => { D.set(modern ? 'modern' : 'classic'); return D.ordered(s.schema).filter((x) => !x.hidden).map((x) => x.key); };
    const M = keys(true); keys(false).forEach((k) => assert.ok(M.indexOf(k) >= 0, k));
    D.set('modern');
    for (let i = 0; i < sh.rows().length; i++) { sh.focus = i; draw(sh); }
    s.set(D.KEY, 'classic', 'user'); draw(sh);
    assert.deepStrictEqual([names(), sh.rows()[sh.focus].label], [classic, 'App theme']);
}));
t('shared with the other apps only where switched on, with its colours', () => {
    const two = APPS.filter((a) => a.settings.some((x) => x.key === 'theme')).slice(0, 2), a = open(two[0].id + '2', two[0].settings), b = open(two[1].id + '2', two[1].settings);
    a.s.set(D.KEY, 'modern', 'user'); b.share.look(); assert.strictEqual(b.s.get(D.KEY), 'classic');
    a.s.set('themeAll', true, 'user'); b.share.look(); assert.deepStrictEqual([b.s.get(D.KEY), b.s.get('themeAll')], ['modern', true]);
    b.s.set(D.KEY, 'classic', 'user'); a.share.look(); assert.strictEqual(a.s.get(D.KEY), 'classic');
    a.s.set('theme', 'ice', 'user'); b.share.look(); assert.strictEqual(b.s.get('theme'), 'ice');
});
shares.forEach((x) => x.close());
console.log('app theme: ' + n + ' checks, all passed');
