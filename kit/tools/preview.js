'use strict';
/**
 * preview.js - run a built app on the PC with a stubbed head unit and save
 * what it draws as PNGs (no VM needed for visual work).
 *
 *   node kit/tools/preview.js dist/car_vitals [outDir] [clicks...] [--set key=value ...] [--gpu FILE]
 *
 * clicks = component names to "press" between frames, e.g. BTN_PAGE BTN_PAGE;
 * also wait=<seconds>, render (draw a frame now) and frames=<n> (n frames at 60 a second, in
 * real time, so demo data and animations move as on the car: with --gpu and mgu-renderd --raw
 * that is a 60 fps video).
 * tab=<n> opens page n, settings the drawn settings; knob=<d>, press, tilt=<N|S|E|W> are the iDrive controller,
 * tap=<x>,<y> a finger on the page (page coordinates), key=<key> the page's target of that key.
 * Demo data is forced on. Each image the app pushes is written as
 * <outDir>/<component>-<n>.png.
 * --gpu FILE: also write what the GPU renderer would get (full-screen layout: header, slim bar) to FILE;
 * render it with  mgu-renderd --replay FILE --out frame.pam  (last frame).
 */
const fs = require('fs');
const path = require('path');
const { headUnit } = require('./hu-stub');

const stage = path.resolve(process.argv[2] || 'dist/car_vitals');
const localePath = path.join(stage, 'source', 'javascript', 'kit', 'locale.json');
const previewLanguage = JSON.parse(fs.readFileSync(localePath, 'utf8')).language || 'en';
console.log('[preview] UI language: ' + previewLanguage + ' | stage: ' + stage);
if (previewLanguage === 'en') {
    const python = process.platform === 'win32' ? 'python' : 'python3';
    console.log('[preview] Korean preview: rebuild first with ' + python +
        ' kit/tools/build.py --language ko --preview-only ' + path.basename(stage));
}
const args = process.argv.slice(3);
// outDir is optional: a first argument that is an option, a step or a component name (BTN_PAGE, SET_THEME) is not it
const out = path.resolve(args[0] && !args[0].startsWith('--') && !/^(wait=|frames=|tab=|knob=|tilt=|tap=|key=|(?:render|press|settings)$|[A-Z][A-Z0-9]*_)/.test(args[0]) ? args.shift() : 'preview');
const sets = {};
const clicks = [];
for (let i = 0; i < args.length; i++) {
    if (args[i] === '--gpu') process.env.MGU_RENDERD_FILE = path.resolve(args[++i]);
    else if (args[i] === '--set') { const q = args[++i], k = q.split('=')[0], v = q.slice(k.length + 1); sets[k] = /^[[{]/.test(v) ? JSON.parse(v) : isNaN(Number(v)) ? (v === 'true' ? true : v === 'false' ? false : v) : Number(v); }
    else clicks.push(args[i]);
}
fs.mkdirSync(out, { recursive: true });

let frame = 0;
const hu = headUnit(stage, {
    dataDir: out, fresh: true, sets,
    image: async (name, cv) => {
        const f = path.join(out, `${name.toLowerCase()}-${frame++}.png`);
        fs.writeFileSync(f, Buffer.isBuffer(cv) ? cv : cv.png());
        console.log('frame', f);
    },
});
const { handlers, loopFn, WIDGETS } = hu;
const renderWidgets = async () => {
    if (!hu.widgetFn) return;
    for (const i of WIDGETS) {
        const cv = await hu.widgetFn(i);
        if (cv) { const f = path.join(out, `widget_${i.big ? 'big' : 'small'}-${frame++}.png`); fs.writeFileSync(f, cv.png()); console.log('frame', f); }
    }
};
hu.start();

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let knob = 0;
/** one step of the controller, then at rest */
function turn(o) {
    knob = (knob + (o.knob || 0) + 65536) % 65536;
    const rest = { frontRotaryEncoderOperation: knob, frontRotaryEncoderPushButton: 0, frontRotaryEncoderDeflection: 0 };
    if (!hu.display.ccuLast) hu.display._ccu(Object.assign({}, rest, { frontRotaryEncoderOperation: (knob - (o.knob || 0) + 65536) % 65536 }));
    hu.display._ccu(Object.assign({}, rest, o));
    hu.display._ccu(rest);
}
function settingsSheet() {
    const sh = require(path.join(hu.kitDir, 'sheet')).listSheet(hu.settings, null, { version: hu.spec.version, extra: () => hu.settingsRows });
    sh.settings = true;
    return sh;
}
setTimeout(async () => {
    for (const c of clicks) {
        // wait=<seconds> pauses (demo data keeps running); render forces a frame
        if (/^wait=/.test(c)) { await new Promise((r) => setTimeout(r, Number(c.slice(5)) * 1000)); continue; }
        if (c === 'render') { await loopFn(); await renderWidgets(); continue; }
        const d = hu.display, own = /^(tab|knob|tilt|tap|key)=(.*)$/.exec(c);
        if (c === 'settings') { d.openSheet(settingsSheet()); await pause(300); continue; }
        if (own || c === 'press') {
            if (c === 'press') turn({ frontRotaryEncoderPushButton: 1 });
            else if (own[1] === 'tab') d._openTab(Number(own[2]));
            else if (own[1] === 'knob') turn({ knob: Number(own[2]) });
            else if (own[1] === 'tilt') turn({ frontRotaryEncoderDeflection: { N: 1, E: 4, S: 7, W: 10 }[own[2]] });
            else if (own[1] === 'key') { const q = (d.pageTargets || []).find((x) => x.key === own[2]); if (q) await q.run(); else console.warn('no target', own[2], (d.pageTargets || []).map((x) => x.key).join(' ')); }
            else { const [x, y] = own[2].split(',').map(Number); d._touch(1, x, y); d._touch(3, x, y); }
            await pause(300);
            continue;
        }
        if (/^frames=/.test(c)) {
            const n = Number(c.slice(7)), t0 = Date.now();
            for (let i = 0; i < n; i++) {
                await loopFn();
                await new Promise((r) => setTimeout(r, Math.max(0, t0 + (i + 1) * 1000 / 60 - Date.now())));
            }
            continue;
        }
        if (!handlers[c]) { console.warn('no handler', c); continue; }
        await handlers[c]({ row: 0 });
        await new Promise((r) => setTimeout(r, 300));
    }
    setTimeout(() => process.exit(0), 500);
}, 1500);
