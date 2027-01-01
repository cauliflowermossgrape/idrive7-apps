'use strict';
/**
 * mgu.js - the MGU App Kit runtime. Sits on top of BMW's oap-sdk and gives an
 * app everything it needs in a few calls:
 *
 *   const mgu = require('./kit/mgu');
 *   mgu.run({
 *     async start(ctx) {
 *       ctx.ui.onClick('BTN_RESET', () => ...);
 *       ctx.loop('MAIN', 4, async () => ctx.ui.image('MAIN_GFX', canvas));
 *     },
 *   });
 *
 * ctx = { app, ui, settings, log, theme(), signals, spec, dataDir }
 *
 * The screens / component names come from the app's app.json (see
 * kit/tools/build.py, which generates the RHMI layout from it). Every screen
 * is a real RHMI state rendered by the head unit's own HMI; graphics are PNGs
 * the app draws (canvas.js) and hands to the HMI as resources.
 */
const fs = require('fs');
const path = require('path');
const { OnlineApp, logging } = require('oap-sdk');
const themes = require('./themes');
const design = require('./design');
const { ThemeShare, withSwitch } = require('./theme_share');
const { Display } = require('./display');
const { HmiText } = require('./hmi-text');
const { getLanguage, followsHmi } = require('./i18n');
const { listSheet } = require('./sheet');
const { qrLogSheet } = require('./qrlog');
const { SafeBoot, settingNamed } = require('./safeboot');
const { Panic } = require('./panic');
const kitpages = require('./kitpages');

const sdkLog = logging.getSDKLogger();
const SPEC = JSON.parse(fs.readFileSync(path.join(__dirname, 'app-spec.json'), 'utf8'));

/* ---------------- paths ---------------- */
// cwd of an OAP app is oap_<uid>/data; source is oap_<uid>/source
const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
const DATA_DIR = fs.existsSync(path.join(APP_ROOT, 'data')) ? path.join(APP_ROOT, 'data') : process.cwd();
const RHMI_RES = path.join(APP_ROOT, 'rhmiData', 'resources');
// the car's time zone (carclock.js): set before the app's first Date, from where it was kept
const carclock = require('./carclock');
carclock.init(DATA_DIR);

/* ---------------- logging: SDK logger (DLT) + small rotating file ---------------- */
const LOG_FILE = path.join(DATA_DIR, SPEC.id + '.log');
const RUN_TAG = Date.now().toString(36);
// Drawn frames (the HMI screens' images without the GPU renderer, the home-screen widgets) are written to RAM, not to the
// eMMC: /tmp is tmpfs (one mount for every process), and the HMI takes a frame from there as from the app's resource
// folder, as long as it can read it (the folder and the files world-readable; mode 0770 gets RESOURCE_ERROR). Up to 4
// rotating files an image, so this stays a few hundred KB. A head unit that refuses one: the resource folder again.
const FRAME_DIR = path.join('/tmp', 'mgu-frames-' + SPEC.id + '-' + (process.getuid ? process.getuid() : 0));
let frameRam = null;                    // null: not tried yet; true: frames in FRAME_DIR; false: in the resource folder
// drop drawn frames left by earlier runs
try { fs.readdirSync(RHMI_RES).filter((f) => /^dyn_/.test(f)).forEach((f) => { try { fs.unlinkSync(path.join(RHMI_RES, f)); } catch (e) {} }); } catch (e) {}
try { fs.readdirSync(FRAME_DIR).forEach((f) => { try { fs.unlinkSync(path.join(FRAME_DIR, f)); } catch (e) {} }); } catch (e) {}
/** Write a frame's PNG (file: its name in the resource folder); returns the path to hand to the HMI. */
function writeFrame(file, png) {
    if (frameRam !== false) {
        try {
            if (frameRam === null) {
                try { fs.mkdirSync(FRAME_DIR, 0o755); } catch (e) { if (e.code !== 'EEXIST') throw e; }    // (node 8: no recursive)
                fs.chmodSync(FRAME_DIR, 0o755);
            }
            const ram = path.join(FRAME_DIR, path.basename(file));
            fs.writeFileSync(ram + '.tmp', png);
            fs.chmodSync(ram + '.tmp', 0o644);
            fs.renameSync(ram + '.tmp', ram);
            if (frameRam === null) fileLog('INFO', 'frames: in RAM (' + FRAME_DIR + ')');
            frameRam = true;
            return ram;
        } catch (e) {
            frameRam = false;
            fileLog('WARN', 'frames: not in RAM (' + (e && e.message || e) + '): written to the resource folder');
        }
    }
    fs.writeFileSync(file + '.tmp', png);
    fs.renameSync(file + '.tmp', file);
    return file;
}
/** The HMI refused a frame: one from RAM sends the next ones to the resource folder. */
function frameRefused(file, e) {
    if (frameRam && file.indexOf(FRAME_DIR + '/') === 0) {
        frameRam = false;
        fileLog('WARN', 'frames: the HMI refused one from RAM (' + (e && e.message || e) + '): written to the resource folder from now on');
    }
}
function fileLog(level, msg) {
    try {
        const st = fs.existsSync(LOG_FILE) ? fs.statSync(LOG_FILE) : null;
        if (st && st.size > 256 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
        fs.appendFileSync(LOG_FILE, new Date().toISOString() + ' ' + level + ' ' + msg + '\n');
    } catch (e) { /* data dir not writable (host preview) */ }
}
// The SDK can swallow the first RHMI resource error and fail later with a misleading
// null entry-point factory. Preserve the original warnings/errors in the app log.
['warn', 'error'].forEach((level) => {
    const original = sdkLog[level];
    sdkLog[level] = (...args) => {
        const message = args.map((x) => x && x.stack || String(x)).join(' ');
        if (message.indexOf(SPEC.id + ': ') !== 0) fileLog('SDK_' + level.toUpperCase(), message);
        return original.apply(sdkLog, args);
    };
});
// ...and the SDK's info lines that say why it did not create the app's screens (a CONFIG_STATE start, a
// resource error, or a newer SDK's "conditionalLoading rhmiLoadingEnabled skipping loading": issue #39)
{
    const original = sdkLog.info;
    sdkLog.info = (...args) => {
        const message = args.map((x) => x && x.stack || String(x)).join(' ');
        if (/conditionalLoading|_createRhmiApplication/.test(message) && message.indexOf(SPEC.id + ': ') !== 0) fileLog('SDK_INFO', message);
        return original.apply(sdkLog, args);
    };
}
const log = {};
['error', 'warn', 'info', 'debug'].forEach((lvl) => {
    log[lvl] = (...a) => {
        const msg = a.map((x) => (x && x.stack) ? x.stack : (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ');
        try { sdkLog[lvl](SPEC.id + ': ' + msg); } catch (e) {}
        if (lvl !== 'debug' || process.env.MGU_DEBUG) fileLog(lvl.toUpperCase(), msg);
    };
});

// crashes otherwise only reach DLT; keep the reason next to the app's log (and with the start marker: safeboot.js)
let safeBoot = null;
process.on('uncaughtException', (e) => { fileLog('FATAL', 'uncaught: ' + (e && e.stack || e)); if (safeBoot) safeBoot.fail(e); process.exit(1); });
// the app's memory in MB: rss, the JS heap used / held, and outside the heap (Buffers: pictures, frames)
const memNow = () => { const m = process.memoryUsage(), mb = (x) => Math.round((x || 0) / 1048576); return 'rss=' + mb(m.rss) + 'MB heap=' + mb(m.heapUsed) + '/' + mb(m.heapTotal) + 'MB external=' + mb(m.external) + 'MB'; };
process.on('exit', (code) => fileLog(code ? 'FATAL' : 'INFO', 'exit code ' + code + ' ' + memNow()));

/* ---------------- settings (persisted in data/settings.json) ---------------- */
class Settings {
    /**
     * Write a file whole or not at all: a temp file renamed over it (a reader or a power cut never sees half).
     * In the class: hu-stub.js and test_runtime.js run this class on its own, cut from this file.
     */
    static writeWhole(file, text) {
        const tmp = file + '.' + process.pid + '.tmp';
        fs.writeFileSync(tmp, text);
        fs.renameSync(tmp, file);
    }

    /**
     * opts.memoryOnly (safe mode): the defaults in memory only, the saved file neither read nor written (it stays as
     * it is for the next normal start).
     */
    constructor(schema, opts) {
        this.schema = schema || [];
        this.file = path.join(DATA_DIR, 'settings.json');
        // the settings as they were before each change, newest first (Settings history, a change undone in one tap)
        this.histFile = path.join(DATA_DIR, 'settings-history.json');
        this.memoryOnly = !!(opts && opts.memoryOnly);
        this.values = {};
        this.listeners = [];
        for (const s of this.schema) this.values[s.key] = s.default;
        if (this.memoryOnly) return;
        try { Object.assign(this.values, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch (e) {}
        // "aliases": { old value: new value } - a value saved before the setting's values were renamed
        for (const s of this.schema) {
            if (s.aliases && Object.prototype.hasOwnProperty.call(s.aliases, this.values[s.key])) this.values[s.key] = s.aliases[this.values[s.key]];
        }
        // one-time move of saved settings to the new default theme (M Tricolour); later choices are kept
        const th = this.item('theme');
        if (th && this.values._themeV !== 2) {
            const saved = fs.existsSync(this.file);
            this.values._themeV = 2;            // (a fresh install has the default: the mark is saved with its first setting)
            if (saved) {
                this.values.theme = th.default;
                try { Settings.writeWhole(this.file, JSON.stringify(this.values, null, 1)); } catch (e) { /* read-only */ }
            }
        }
        // a setting with "reset": n in app.json goes back to its default once when n changes
        // (a new default reaches cars that saved the old one); later choices are kept
        let changed = false;
        for (const it of this.schema) {
            const mark = '_reset_' + it.key;
            if (it.reset && this.values[mark] !== it.reset) { this.values[it.key] = it.default; this.values[mark] = it.reset; changed = true; }
        }
        if (changed && fs.existsSync(this.file)) try { Settings.writeWhole(this.file, JSON.stringify(this.values, null, 1)); } catch (e) { /* read-only */ }
    }
    get(key) { return this.values[key]; }
    /** Leave memory-only (safe mode, started normally again): the saved settings back. */
    load() {
        this.memoryOnly = false;
        try { Object.assign(this.values, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch (e) {}
    }
    /**
     * by: who made the change, for Settings history: 'user' (a settings screen), 'app' (the app itself, e.g. a value
     * it learned; the default), 'rollback', 'reset' or 'safe'. The settings as they were go to the history first.
     */
    set(key, value, by) {
        const from = this.values[key];
        if (from !== value) this._remember([{ key, from, to: value }], by || 'app');
        this.values[key] = value;
        this._save();
        this.listeners.forEach((fn) => { try { fn(key, value); } catch (e) { log.error(e); } });
    }
    _save() {
        if (this.memoryOnly) return;
        try { Settings.writeWhole(this.file, JSON.stringify(this.values, null, 1)); } catch (e) { log.warn('settings save: ' + e); }
    }
    /**
     * The settings before each change, newest first, at most 10: { at, by, changes: [{ key, from, to }], before }.
     * The app changing the same setting again within 10 minutes stays one entry (a learned value would else push
     * the user's own changes out).
     */
    history() {
        if (this._hist) return this._hist;
        try { this._hist = JSON.parse(fs.readFileSync(this.histFile, 'utf8')); } catch (e) { this._hist = []; }
        if (!Array.isArray(this._hist)) this._hist = [];
        return this._hist;
    }
    _remember(changes, by) {
        if (this.memoryOnly) return;
        const h = this.history(), now = Date.now(), last = h[0];
        const one = changes.length === 1 && changes[0].key;
        if (by === 'app' && one && last && last.by === 'app' && last.changes.length === 1 && last.changes[0].key === one && now - last.at < 600000) {
            last.changes[0].to = changes[0].to;     // (its "from" and "before" stay those of the first change)
            last.at = now;
        } else {
            h.unshift({ at: now, by, changes, before: JSON.parse(JSON.stringify(this.values)) });
            h.splice(10);
        }
        try { Settings.writeWhole(this.histFile, JSON.stringify(h)); } catch (e) { log.warn('settings history: ' + e); }
    }
    /** Every setting to `values` at once (a rollback, a reset), the settings before it kept in the history first. */
    _replace(values, by) {
        const keys = {};
        Object.keys(this.values).concat(Object.keys(values)).forEach((k) => { if (k.charAt(0) !== '_') keys[k] = 1; });
        const changes = Object.keys(keys).filter((k) => JSON.stringify(this.values[k]) !== JSON.stringify(values[k]))
            .map((k) => ({ key: k, from: this.values[k], to: values[k] }));
        if (!changes.length) return changes;
        this._remember(changes, by);
        this.values = JSON.parse(JSON.stringify(values));
        this._save();
        changes.forEach((c) => this.listeners.forEach((fn) => { try { fn(c.key, this.values[c.key]); } catch (e) { log.error(e); } }));
        return changes;
    }
    /** Back to the settings as they were before history entry i (itself kept, so it can be undone). */
    restore(i) {
        const e = this.history()[i];
        return e ? this._replace(e.before, 'rollback') : [];
    }
    /** Every setting to its default (the kit's own marks kept). */
    resetDefaults(by) {
        const v = {};
        Object.keys(this.values).forEach((k) => { if (k.charAt(0) === '_') v[k] = this.values[k]; });
        this.schema.forEach((s) => { v[s.key] = s.default; });
        return this._replace(v, by || 'reset');
    }
    onChange(fn) { this.listeners.push(fn); }
    item(key) { return this.schema.find((s) => s.key === key); }
    /**
     * Whether a setting is offered: not "hidden", and its "when" holds - { key: value or [values] }, each other
     * setting at one of them (e.g. "when": { "diagPage": true }, "when": { "torqueUnit": "kgm" }). Its value
     * stays as it is while it is not offered.
     */
    shown(s) {
        if (!s || s.hidden) return false;
        return !s.when || Object.keys(s.when).every((k) => [].concat(s.when[k]).indexOf(this.values[k]) >= 0);
    }
    /**
     * The text of a number setting's value. "labels": a value's own text (e.g. 0 = "Auto"). "unitBy" + "units":
     * the value is kept in "unit" and shown in the unit another setting chose (kit/tools/build.py names them all
     * in the HMI's drop-down), e.g.
     *   "unit": "kW", "unitBy": "powerUnit", "units": { "hp": { "unit": "hp", "mul": 1.34102 } }
     *   "unit": "°C", "unitBy": "tempUnit", "units": { "f": { "unit": "°F", "mul": 1.8, "add": 32 } }
     */
    numberText(s, v) {
        if (s.labels && s.labels[String(v)] !== undefined) return s.labels[String(v)];
        const u = s.unitBy && s.units ? s.units[this.values[s.unitBy]] : null;
        if (u && typeof v === 'number') return Math.round(v * (u.mul || 1) + (u.add || 0)) + ' ' + u.unit;
        return String(v) + (s.unit ? ' ' + s.unit : '');
    }
    /** Human text for the current value of a setting. */
    display(key) {
        const s = this.item(key), v = this.values[key];
        if (!s) return String(v);
        if (s.type === 'choice') { const o = (s.options || []).find((x) => x[0] === v); return o ? o[1] : String(v); }
        if (s.type === 'number') return this.numberText(s, v) + (s.markDefault && v === s.default ? ' (default)' : '');
        if (s.type === 'bool') return v ? 'On' : 'Off';
        return String(v);
    }
    /** Advance a choice/number setting to its next value (wraps). */
    cycle(key, by) {
        const s = this.item(key);
        if (!s) return;
        if (s.type === 'bool') return this.set(key, !this.values[key], by);
        const list = s.type === 'choice' ? s.options.map((o) => o[0]) : (s.steps || []);
        if (!list.length) return;
        const i = list.indexOf(this.values[key]);
        this.set(key, list[(i + 1) % list.length], by);
    }
}

/* iDrive 7 cells -> iDrive 8's on a button (LT_Button_MediaEntry_1Row; kit/tools/build.py CELLS8) */
const CELLS8 = { Text: 'PrimaryText', Text1stRow: 'PrimaryText', Text1stCol: 'PrimaryText', Text2ndRow: 'FrequencyText', Text2ndCol: 'FrequencyText' };

/* ---------------- UI wrapper ---------------- */
class Ui {
    constructor(app) {
        this.app = app;
        this.rhmi = app.rhmiApplication;
        this._img = Object.create(null);      // per-component dynamic image state
        this._visible = Object.create(null);  // stateName -> bool
        this._visHandlers = [];
        this._focus = Object.create(null);    // stateName -> false while a popup covers it
        this._focusHandlers = [];
        this.timing = { png: 0, push: 0 };    // ms spent encoding / handing images to the HMI
        this._cnText = new HmiText();
        this._translatedCells = followsHmi ? new Map() : null;
        // iDrive 8: the HMI installed the app's iDrive 8 description (kit/tools/build.py), known by its hidden
        // label. Its buttons are list rows with other cells (PrimaryText, FrequencyText), it has no drop-downs.
        this.id8 = !!(this.rhmi && this.rhmi.getByName && this.rhmi.getByName('KIT_HMI_ID8'));
        if (this.id8) log.info('ui: iDrive 8 screens');
    }
    /** The cell of a write on this HMI: on iDrive 8 an iDrive 7 cell name the component's row does not have as
     *  iDrive 8's (a button's Text is its PrimaryText; a label keeps Text). */
    _cell(c, cell) {
        if (!this.id8 || !CELLS8[cell]) return cell;
        const d = c && c._uiDescription, r = d && d.rows && d.rows[0];
        return r && Object.prototype.hasOwnProperty.call(r, cell) ? cell : CELLS8[cell];
    }
    comp(name) {
        const c = this.rhmi && this.rhmi.getByName(name);
        if (!c) log.warn('no RHMI component named ' + name);
        return c;
    }
    _try(what, p) {
        let timer;
        const slow = new Promise((res) => { timer = setTimeout(() => { log.warn(what + ': no answer from HMI after 4 s'); res(); }, 4000); });
        return Promise.race([Promise.resolve(p), slow]).catch((e) => log.warn(what + ': ' + e)).then((v) => { clearTimeout(timer); return v; });
    }

    text(name, text, row, cell) {
        const c = this.comp(name);
        if (c && !row && (!cell || cell === 'Text') && this.display) this.display.label(name, text);   // slim bar mirrors it
        return c ? this._writeText(c, name, row || 0, cell || 'Text', text) : Promise.resolve();
    }
    _writeText(component, name, row, cell, value) {
        const hmiCell = this._cell(component, cell);
        const write = () => this._cnText.set(component, name, row, hmiCell, value);
        const label = 'text ' + name + '.' + cell;
        if (!this._translatedCells) return this._try(label, write());
        const key = JSON.stringify([name, row, hmiCell]);
        const entry = this._translatedCells.get(key) || { pending: Promise.resolve() };
        entry.write = write;
        this._translatedCells.set(key, entry);
        return this._queueText(label, entry);
    }
    _queueText(label, entry) {
        // The Unicode bundle write may still be in flight when a newer value or language arrives.
        entry.pending = entry.pending.catch(() => {}).then(() => entry.write());
        return this._try(label, entry.pending);
    }
    refreshLanguage() {
        this.display.refreshLanguage();
        return Promise.all(Array.from(this._translatedCells, ([key, entry]) => this._queueText('translate ' + key, entry)));
    }
    /** Set several cells of one row: ui.cells('LIST', 3, { Text1stCol: 'a', Text2ndCol: 'b' }) */
    cells(name, row, obj) {
        const c = this.comp(name);
        if (!c) return Promise.resolve();
        return Promise.all(Object.keys(obj).map((k) => this._writeText(c, name, row, k, obj[k])));
    }
    /** Selected row of a drop-down menu. */
    selected(name, row) {
        const c = this.comp(name);
        return c ? this._try('selected ' + name, c.setValue('SelectedItem', row, 'UInt')) : Promise.resolve();
    }
    rows(name, n) { const c = this.comp(name); return c ? this._try('rows ' + name, c.setRowCount(n)) : Promise.resolve(); }
    visible(name, on) { const c = this.comp(name); return c ? this._try('visible ' + name, c.setProperty('Visible', on ? 1 : 0, 'UInt')) : Promise.resolve(); }
    enabled(name, on) { const c = this.comp(name); return c ? this._try('enabled ' + name, c.setProperty('Enabled', on ? 1 : 0, 'UInt')) : Promise.resolve(); }
    checked(name, on, row) {
        const c = this.comp(name);
        if (!c) return Promise.resolve();
        if (this.id8) return this._try('checked ' + name, this._cnText.set(c, name, row || 0, 'FrequencyText', on ? 'On' : 'Off'));
        // setValue creates the row if needed (setRowSelected only checks and fails)
        const p = c.setValue(row || 0, 'eParam_RowSelected', !!on, 'Bool');
        return this._try('checked ' + name, p);
    }
    /** Click handler; fn({ row, value }) */
    onClick(name, fn) {
        const c = this.comp(name);
        if (c) c.on('action', (ev) => { log.info('click ' + name); Promise.resolve().then(() => fn(ev || {})).catch((e) => log.error('click ' + name, e)); });
    }
    open(stateName) { return this._try('open ' + stateName, this.rhmi.openState(stateName)); }
    close(stateName) { return this._try('close ' + stateName, this.rhmi.closeState(stateName)); }
    isVisible(stateName) { return !!this._visible[stateName]; }
    /** false while an HMI popup covers the (visible) screen */
    hasFocus(stateName) { return this._focus[stateName] !== false; }
    onFocus(fn) { this._focusHandlers.push(fn); }
    _setFocus(stateName, on) {
        if (this.hasFocus(stateName) === on) return;
        this._focus[stateName] = on;
        log.info('state ' + stateName + (on ? ' has focus again' : ' covered by an HMI popup'));
        this._focusHandlers.forEach((fn) => { try { fn(stateName, on); } catch (e) { log.error(e); } });
    }
    /** forget what the HMI shows (the next image is pushed for sure) */
    _invalidate() { Object.keys(this._img).forEach((k) => { this._img[k].lastPx = null; }); }
    onVisible(fn) { this._visHandlers.push(fn); }
    _setVisible(stateName, on) {
        if (this._visible[stateName] === on) return;
        this._visible[stateName] = on;
        if (on) this._focus[stateName] = true;
        if (on) Object.keys(this._img).forEach((k) => { this._img[k].lastPx = null; });      // push the next frame for sure
        log.debug('state ' + stateName + (on ? ' visible' : ' hidden'));
        this._visHandlers.forEach((fn) => { try { fn(stateName, on); } catch (e) { log.error(e); } });
    }

    /**
     * Show a drawn image (canvas.js Canvas or PNG Buffer) in a graphic cell.
     * The PNG goes to rhmiData/resources (readable by the HMI through the
     * install ACLs), gets a resource handle from the app's ResourceBundle, and
     * an older handle is released.
     *
     * The HMI loads a new image after setValue has already returned. Releasing the previous
     * image right then made the screen blink black (~0.5 s) whenever loading was slow - mostly
     * the first minutes after the head unit starts. So the previous image stays until the next
     * frame is set (handles released two frames late), four files rotate so none is rewritten
     * while it may still be on screen or loading, and each file is written under a temporary
     * name and renamed into place, so the HMI never reads half a file.
     */
    image(name, img, cell) {
        if (this.display) return this.display.present(name, img, (n, cv) => this._image(n, cv, cell));
        return this._image(name, img, cell);
    }
    _image(name, img, cell) {
        const st = this._img[name] || (this._img[name] = { n: 0, live: [], busy: null, next: null });
        // coalesce: if a push is in flight, remember only the newest frame
        if (st.busy) { st.next = img; return st.busy; }
        const run = async (frame) => {
            const c = this.comp(name);
            if (!c) return;
            // a frame identical to the one on screen (parked car, steady values) is not encoded and
            // pushed again - that is most of a frame's cost. Re-sent every 5 s anyway, and after the
            // screen is opened again (_setVisible), in case the HMI dropped it.
            const px = Buffer.isBuffer(frame) ? null : Buffer.from(frame.d.buffer, frame.d.byteOffset, frame.d.length);
            if (px && st.shown && st.lastPx && Date.now() - st.lastPush < 5000 && px.equals(st.lastPx)) return;
            const rb = this.rhmi.getResourceBundle();
            // per-run file names: the HMI keeps state per resource path, so
            // names reused from an earlier run of the app get rejected
            let file = path.join(RHMI_RES, 'dyn_' + RUN_TAG + '_' + name.toLowerCase() + '_' + (st.n++ % 4) + '.png');
            const t0 = Date.now(), first = !st.shown;
            const png = Buffer.isBuffer(frame) ? frame : frame.png();
            const t1 = Date.now();
            file = writeFrame(file, png);
            if (first) log.info('image ' + name + ': png written ' + (Date.now() - t0) + ' ms');
            try { await rb.createResourceHandles([file]); } catch (e) { frameRefused(file, e); throw e; }
            const handle = rb.getResourceHandle(file);
            if (first) log.info('image ' + name + ': handle ' + JSON.stringify(handle));
            await c.setValue(0, cell || 'Graphic', handle, 'Asset');
            this.timing.png += t1 - t0; this.timing.push += Date.now() - t1;       // for the loop's log line
            if (px) { st.lastPx = Buffer.from(px); st.lastPush = Date.now(); }       // a copy: the canvas may be drawn on again
            if (first) { st.shown = true; log.info('image ' + name + ': shown after ' + (Date.now() - t0) + ' ms'); }
            // keep the image on screen and the one before it (the HMI may still show it while it
            // loads this one); release anything older
            st.live = st.live.filter((f) => f !== file).concat([file]);
            while (st.live.length > 2) {
                const old = st.live.shift();
                rb.destroyResourceHandles([old]).catch((e) => { if (!st.destroyWarned) { st.destroyWarned = true; log.warn('destroy handle: ' + e); } });
            }
        };
        st.busy = run(img).catch((e) => log.warn('image ' + name + ': ' + e)).then(() => {
            st.busy = null;
            if (st.next) { const n = st.next; st.next = null; return this._image(name, n, cell); }
        });
        return st.busy;
    }
}


/* ---------------- home-screen widget (app.json "startWidget") ----------------
 * How BMW's widgets work on this firmware (taken from MainApp and the Drive Recorder app):
 * the app ships rhmiDataStartWidget/ (kit/tools/build.py); MainApp finds it, offers the widget
 * in the home screen's widget list and, when one is placed, starts the app (if needed) and hands
 * it the widget's RHMI application (OnlineApp "startWidgetInitialized"). Each widget placed on the
 * home screen is a "spawn" of the one startWidget component: the app writes the layout's cells
 * per spawn (setValue(spawnId, cell, value, type)). widgetSize 1 = small, anything else = big.
 * The HMI's events (placed, removed, resized, shown, tapped) come through MainApp:
 * CREATE_START_WIDGET_RHMI_APP (with the events so far) and SEND_EVENTS later. The SDK the kit is
 * built with only knows the first, so patchStartWidgetEvents() adds the rest.
 */
function patchStartWidgetEvents(app) {
    const orig = app._createStartWidgetRhmiApplication;
    if (typeof orig !== 'function') { log.warn('widget: this SDK has no start widget support'); return; }
    const replay = (self, cfg, list) => {
        (list || []).forEach((ev) => {
            const c = self.startWidgetRhmiApplication && self.startWidgetRhmiApplication.getById(Number(ev.componentId));
            if (!c) return;
            if (cfg.components && cfg.components[ev.componentId]) Object.assign(c.spawnedInstances, cfg.components[ev.componentId]);
            const inst = (id) => (c.spawnedInstances[id] = c.spawnedInstances[id] || {});
            if (ev.type === 'created') { Object.assign(inst(ev.spawnId), { context: ev.context }, ev.widgetSize !== undefined ? { widgetSize: ev.widgetSize } : {}); c.emit('created', { spawnId: ev.spawnId, context: ev.context }); }
            else if (ev.type === 'resize') { inst(ev.spawnId).widgetSize = ev.widgetSize; c.emit('resize', { spawnId: ev.spawnId, widgetSize: ev.widgetSize }); }
            else if (ev.type === 'create') c.emit('create', { widgetSize: ev.widgetSize });
            else if (ev.type === 'action') c.emit('action', { spawnId: ev.spawnId, context: ev.context });
            else if (ev.type === 'visible') c.emit('visible', { spawnId: ev.spawnId, visible: ev.visible });
            else if (ev.type === 'abort' || ev.type === 'destroyed') { delete c.spawnedInstances[ev.spawnId]; c.emit(ev.type, { spawnId: ev.spawnId }); }
        });
    };
    app._createStartWidgetRhmiApplication = function (raw) {
        let cfg = null;
        try { cfg = JSON.parse(raw && raw.configData); } catch (e) { /* the SDK reports it */ }
        if (cfg && cfg.command === 'SEND_EVENTS') {
            // raw RHMI events, as the HMI sent them to MainApp: the component parses them itself
            const sw = this.startWidgetRhmiApplication;
            Object.keys(cfg.rhmiEvents || {}).forEach((id) => {
                const c = sw && sw.getById(Number(id));
                if (c) (cfg.rhmiEvents[id] || []).forEach((e) => { try { c.parseUserEvent(e); } catch (err) { log.warn('widget event: ' + err); } });
            });
            return Promise.resolve({});
        }
        return Promise.resolve(orig.call(this, raw)).then((r) => {
            if (cfg && Array.isArray(cfg.events)) replay(this, cfg, cfg.events);
            return r || {};
        });
    };
}

const WIDGET_CPU = 0.15;              // the share of the app's thread a widget's PNG frames may take (Widget.loop)
class Widget {
    constructor(spec) {
        this.spec = spec || {};
        this.widgetHmiText = getLanguage() === 'zh-CN' ? new HmiText() : null;
        this.comp = null;
        this.vis = Object.create(null);      // spawnId -> visible (unknown = true)
        this._img = Object.create(null);
        this._change = [];
        this._tap = [];
        this.timing = { png: 0, push: 0 };
    }
    get ready() { return !!this.comp; }
    /** Placed widgets: [{ spawnId, big, visible }]. */
    instances() {
        if (!this.comp) return [];
        return Object.keys(this.comp.spawnedInstances || {}).map((k) => {
            const i = this.comp.spawnedInstances[k] || {};
            return { spawnId: Number(k), big: i.widgetSize !== 1, size: i.widgetSize, visible: this.vis[k] !== false };
        });
    }
    /** A widget is on the home screen and showing. */
    active() { return this.instances().some((i) => i.visible); }
    onChange(fn) { this._change.push(fn); }
    onTap(fn) { this._tap.push(fn); }
    _changed(why) { log.info('widget ' + why + ': ' + JSON.stringify(this.instances())); this._change.forEach((fn) => { try { fn(why); } catch (e) { log.error(e); } }); }
    attach(rhmiApp) {
        const name = SPEC.id.toUpperCase() + '_WIDGET';
        const c = rhmiApp && rhmiApp.getByName(name);
        if (!c) { log.warn('widget: no component ' + name); return; }
        this.comp = c;
        c.on('created', (e) => { this.vis[e.spawnId] = true; this._static(e.spawnId); this._changed('placed'); });
        c.on('resize', (e) => { this._forget(e.spawnId); this._changed('resized'); });
        c.on('visible', (e) => { this.vis[e.spawnId] = !!e.visible; if (e.visible) this._forget(e.spawnId); this._changed(e.visible ? 'shown' : 'hidden'); });
        ['abort', 'destroyed'].forEach((n) => c.on(n, (e) => { delete this.vis[e.spawnId]; this._drop(e.spawnId); this._changed('removed'); }));
        c.on('action', (e) => { log.info('widget tapped (' + e.spawnId + ')'); this._tap.forEach((fn) => { try { fn(e); } catch (err) { log.error(err); } }); });
        this.instances().forEach((i) => this._static(i.spawnId));
        this._changed('ready');
    }
    _forget(spawnId) { const st = this._img[spawnId]; if (st) st.lastPx = null; }
    /** a removed widget: its handles and drawn frames go (RAM or resource folder) */
    _drop(spawnId) {
        const st = this._img[spawnId];
        delete this._img[spawnId];
        if (st && st.live.length && this.comp) this.comp.getResourceBundle().destroyResourceHandles(st.live).catch(() => {});
        for (let k = 0; k < 4; k++) {
            const f = 'dyn_' + RUN_TAG + '_w' + spawnId + '_' + k + '.png';
            [FRAME_DIR, RHMI_RES].forEach((d) => { try { fs.unlinkSync(path.join(d, f)); } catch (e) { /* not there */ } });
        }
    }
    /** The layout's fixed cells (app.json startWidget.cells), written once per placed widget. */
    _static(spawnId) {
        const cells = this.spec.cells || {};
        Object.keys(cells).forEach((k) => {
            const [value, type] = cells[k];
            this.set(spawnId, k, value, type);
        });
    }
    set(spawnId, cell, value, type) {
        if (!this.comp) return Promise.resolve();
        if ((type || 'Text') === 'Text') {
            if (this.widgetHmiText) {
                return Promise.resolve(this.widgetHmiText.set(this.comp, 'widget', Number(spawnId), cell, value))
                    .catch((e) => log.warn('widget ' + cell + ': ' + e));
            }
            value = widgetText(value);
        }
        return Promise.resolve(this.comp.setValue(Number(spawnId), cell, value, type || 'Text'))
            .catch((e) => log.warn('widget ' + cell + ': ' + e));
    }
    /** Show a drawn image (canvas.js Canvas) in a placed widget (cell: app.json startWidget.image). */
    image(spawnId, img) {
        const st = this._img[spawnId] || (this._img[spawnId] = { n: 0, live: [], busy: null, next: null });
        if (st.busy) { st.next = img; return st.busy; }
        const cell = this.spec.image || 'BackgroundImage1';
        const run = async (frame) => {
            if (!this.comp) return;
            const px = Buffer.from(frame.d.buffer, frame.d.byteOffset, frame.d.length);
            if (st.lastPx && Date.now() - st.lastPush < 5000 && px.equals(st.lastPx)) return;
            const rb = this.comp.getResourceBundle();
            let file = path.join(RHMI_RES, 'dyn_' + RUN_TAG + '_w' + spawnId + '_' + (st.n++ % 4) + '.png');
            const t0 = Date.now(), png = frame.png(), t1 = Date.now();
            file = writeFrame(file, png);
            try { await rb.createResourceHandles([file]); } catch (e) { frameRefused(file, e); throw e; }
            await this.comp.setValue(Number(spawnId), cell, rb.getResourceHandle(file), 'Asset');
            this.timing.png += t1 - t0; this.timing.push += Date.now() - t1; this.pngMs = t1 - t0;
            if (!st.lastPush) log.info('widget ' + spawnId + ': first image in ' + (Date.now() - t0) + ' ms');
            st.lastPx = Buffer.from(px); st.lastPush = Date.now();
            st.live = st.live.filter((f) => f !== file).concat([file]);
            while (st.live.length > 2) rb.destroyResourceHandles([st.live.shift()]).catch(() => {});
        };
        st.busy = run(img).catch((e) => log.warn('widget image ' + spawnId + ': ' + e)).then(() => {
            st.busy = null;
            if (st.next) { const n = st.next; st.next = null; return this.image(spawnId, n); }
        });
        return st.busy;
    }
    /**
     * Run draw(instance) -> Canvas for every widget on screen, about `fps` times a second
     * (only while one is showing). The images are pushed as they finish; a slow push skips frames.
     */
    loop(fps, draw) {
        let frames = 0;
        const tick = async () => {
            // every placed widget, shown or not: a visibility event the app missed must not leave one blank
            const list = this.instances();
            if (list.length) {
                for (const i of list) {
                    try { const cv = await draw(i); if (cv) this.image(i.spawnId, cv); } catch (e) { log.error('widget draw', e); }
                }
                if (++frames % 3 === 0 && typeof global.gc === 'function') { try { global.gc(); } catch (e) { /* ignore */ } }
                if (frames % 200 === 0) {
                    log.info('widget loop: png ' + Math.round(this.timing.png / 200) + ' ms, hmi ' + Math.round(this.timing.push / 200) + ' ms per frame');
                    this.timing.png = 0; this.timing.push = 0;
                }
            }
            // a frame's PNG is encoded on the app's own thread (75-100 ms on the head unit): at most WIDGET_CPU of the
            // time goes to it, so a widget that changes every frame does not hold up the app's reads and timers
            const want = 1000 / Math.max(1, typeof fps === 'function' ? fps() : fps);
            setTimeout(tick, list.length ? Math.max(want, (this.pngMs || 0) / WIDGET_CPU) : 1000);
        };
        setTimeout(tick, 0);
    }
}

/* ---------------- generic settings screen ---------------- */
// the app's own rows at the bottom of the settings where the kit draws them (ctx.settingsRow)
const settingsRows = [];
function wireSettings(ctx) {
    const { ui, settings } = ctx;
    // hidden settings (kept by the app itself, never on a screen) have no component to look up
    const schema = settings.schema.filter((s) => !s.hidden);
    // the settings screen, or an app's own menu screen that shows them ("settings": true)
    if (!schema.length || !schema.some((s) => ui.comp('SET_' + s.key.toUpperCase()))) return;
    // choice / number settings are drop-downs (kit/tools/build.py): their rows are the values in this order
    // (iDrive 8 has no drop-downs: there every setting is a row, label | value, a press steps to the next value)
    const values = (s) => (ui.id8 ? null : s.type === 'choice' ? (s.options || []).map((o) => o[0]) : s.type === 'number' ? s.steps || [] : null);
    const refresh = () => Promise.all(schema.map((s) => {
        const comp = 'SET_' + s.key.toUpperCase();
        if (!ui.comp(comp)) return null;
        // one another setting offers it ("when"): shown or not as that one is
        // (or this theme does not have it: design.js)
        const o = design.offered(s);
        if (s.when || o.when || (s.modern || {}).when) ui.visible(comp, settings.shown(o));
        if (s.type === 'bool' && !ui.id8) return Promise.all([ui.text(comp, s.label), ui.checked(comp, !!settings.get(s.key))]);
        if (values(s)) return ui.selected(comp, Math.max(0, values(s).indexOf(settings.get(s.key))));
        // other types: two-row buttons in the wide settings state, label above, value below
        return ui.cells(comp, 0, { Text1stRow: s.label, Text2ndRow: settings.display(s.key) });
    }));
    schema.forEach((s) => {
        const comp = 'SET_' + s.key.toUpperCase();
        if (!ui.comp(comp)) return;      // (the kit's own: not on the HMI's settings screen)
        if (values(s)) {
            // the chosen row of the drop-down (the HMI shows the selection itself)
            ui.onClick(comp, (ev) => {
                const v = values(s)[ev && ev.row];
                if (v !== undefined && v !== settings.get(s.key)) settings.set(s.key, v, 'user');
            });
        } else ui.onClick(comp, () => { settings.cycle(s.key, 'user'); return refresh(); });
    });
    // Settings: drawn over the page by the renderer (sheet.js) where the kit runs the screen,
    // else the HMI's settings screen. The HMI's screen shows the values chosen in either.
    settings.onChange(() => { if (!ctx.display.sheet) refresh(); });
    if (ui.comp('BTN_SETTINGS')) {
        ui.onClick('BTN_SETTINGS', () => {
            const d = ctx.display;
            if (d.sheet && d.sheet.settings) { d.closeSheet(); return null; }
            // every app's last row: its log as QR codes (qrlog.js), for an issue sent without SSH
            const qrRow = { label: 'QR log', value: 'The app\'s log as codes to photograph', open: () => qrLogSheet({ file: LOG_FILE, app: SPEC.id, version: SPEC.version }) };
            // (the kit's own rows: Stop all at the top, Settings history before the QR log; ctx.kitFirstRows / kitRows)
            const sh = listSheet(settings, null, { version: SPEC.version, first: ctx.kitFirstRows,
                extra: () => settingsRows.filter((r) => !r.when || r.when()).concat(ctx.kitRows ? ctx.kitRows() : [], [qrRow]) });
            sh.settings = true;
            sh.onClose = () => refresh();
            if (d.openSheet(sh)) return null;
            return refresh().then(() => ui.open('SETTINGS'));
        });
    }
    return refresh();
}

// widget text cells: ASCII only, as before the Chinese text support. A widget has its own string
// bundle, without the app's SID_CN_DYNAMIC slots, so non-ASCII text can't go through StringIds there.
function widgetText(s) {
    return String(s).replace(/°/g, '').replace(/[^\x20-\x7e]/g, '');
}

/* ---------------- run ---------------- */
async function run(impl) {
    try { return await runInner(impl); } catch (e) {
        // log only: no process.exit here. On the car an unexpected exit makes CorruptAppsHandler
        // wipe the app's data, and a second one uninstalls a custom app.
        fileLog('FATAL', 'start failed: ' + (e && e.stack || e));
        throw e;
    }
}
async function runInner(impl) {
    carclock.start(require('./signals'), log);
    const app = new OnlineApp();
    // start-up timing (#240): ms since Node started, on the lines that say where a start spends its time
    const upMs = () => Math.round(process.uptime() * 1000);
    log.info('starting ' + SPEC.id + ' ' + SPEC.version + ' (node up ' + upMs() + ' ms)');
    // interfaces this unit lacks, which the installer left out (app.json "_optional")
    try {
        const missing = JSON.parse(fs.readFileSync(path.join(__dirname, 'missing-interfaces.json'), 'utf8'));
        Object.keys(missing).forEach((i) => log.warn('this unit has no ' + i + ' - running without it: ' + missing[i]));
    } catch (e) { /* none missing */ }
    // lifecycle as BMW's M Laptimer does it: report ACTIVE as soon as the app
    // status channel is up (otherwise MainApp stops the app right after start),
    // report HMI visibility, and exit when MainApp asks us to shut down
    const active = () => Promise.resolve().then(() => app.registerActive())
        .then(() => log.info('registered active (' + upMs() + ' ms)')).catch((e) => log.warn('registerActive: ' + e));
    app.on('appStatusProxyReady', active);
    // MEMORY_OUT is all apps together over the head unit's limit, not this one over its own (that is
    // MEMORY_LIMIT_REACHED): who holds how much, for the log (#331)
    const appsMemory = () => { try { const l = require('./appmem.js').line(); if (l) log.info('apps\' memory: ' + l); } catch (e) { /* a log line only */ } };
    // (a stop MainApp asked for is no failed start for safe boot: CONFIG_STATE starts and quick sleeps end this way)
    // (its reason, as MainApp gives it: STOP_REQUEST, MEMORY_LIMIT_REACHED, CPU_LIMIT_REACHED or UNKNOWN, #331)
    app.on('shutdown', (p) => {
        const r = p && p.reason, why = r && typeof r === 'object' ? (r.name || JSON.stringify(r)) : r;
        log.info('shutdown requested by MainApp' + (why ? ' (' + why + (p.gracePeriod !== undefined ? ', grace ' + p.gracePeriod : '') + ')' : '') + ', ' + memNow());
        if (/MEMORY/.test(String(why))) appsMemory();
        if (safeBoot) safeBoot.stopped();
        setTimeout(() => process.exit(0), 200);
    });
    // home-screen widget: MainApp hands it over (now or whenever one is placed)
    const widget = new Widget(SPEC.startWidget);
    if (SPEC.startWidget) {
        patchStartWidgetEvents(app);
        app.on('startWidgetInitialized', (rhmiApp) => { log.info('widget initialized'); widget.attach(rhmiApp); });
    }
    await app.start();
    active();
    // the head unit's memory level for its apps (MEMORY_AVAILABLE / MEMORY_LOW / MEMORY_OUT), with ours at that moment:
    // iDrive 8 closed Redline with MEMORY_OUT at 106 MB, under its own allowance (#331). Logging only.
    try {
        const ocl = app._oapControllerListener, px = ocl && ocl.oapControllerSomeipProxy;
        if (px && px.memoryLevelChanged && px.memoryLevelChanged.subscribe) {
            px.memoryLevelChanged.subscribe((v) => {
                const lv = v && typeof v === 'object' ? (v.memory && v.memory.name) || v.memory || JSON.stringify(v) : v;
                log.info('memory level of the head unit\'s apps: ' + lv + ', ours ' + memNow());
                if (/LOW|OUT/.test(String(lv))) appsMemory();
            }).catch((e) => log.info('memory level: ' + (e && e.message || e)));
        }
    } catch (e) { log.info('memory level: ' + (e && e.message || e)); }
    // safe boot (safeboot.js): two failed starts in a row and this one is safe mode: no background work, the
    // settings' defaults in memory only, a page saying what failed
    safeBoot = new SafeBoot(DATA_DIR);
    const boot = safeBoot.begin();
    if (boot.safe) log.warn('safe mode: ' + boot.fails + ' failed starts in a row, the last ' + (boot.last && boot.last.step) + ': ' + (boot.last && boot.last.error));
    SPEC.settings = withSwitch(SPEC.settings);
    const settings = new Settings(SPEC.settings, { memoryOnly: boot.safe });
    // the app's theme (design.js): what it draws with from its first frame on
    design.set(settings.get(design.KEY));
    settings.onChange((k, v) => { if (k === design.KEY) design.set(v); });
    // one theme for every app, where switched on (theme_share.js): the one picked last, in any of them
    const shared = boot.safe ? null : new ThemeShare(SPEC.id, settings, { ids: themes.ids(), log }).start();
    // Stop all (panic.js): every app's work on the car stopped and given back, from any app's settings
    const panic = new Panic(SPEC.id), panicFns = [];
    const onPanic = (fn) => {
        panicFns.push(fn);
        if (panic.on) { try { fn(true, panic.by); } catch (e) { log.error('stop all', e); } }
    };
    panic.watch((on, by) => {
        log.warn(on ? 'Stop all (from ' + by + '): stopping' : 'Stop all ended (' + by + '): going on');
        panicFns.forEach((fn) => { try { fn(on, by); } catch (e) { log.error('stop all', e); } });
    });
    // the start got through: its start done (or the background running) and 30 s up without a crash
    const startedOk = () => { const t = setTimeout(() => { if (safeBoot.ok()) log.info('safe boot: start ok'); }, Number(process.env.MGU_SAFE_OK_MS) || 30000); if (t.unref) t.unref(); };
    // impl.background(bg): what the app does with or without its screens (app.json "autostart": true, an app the
    // platform starts by itself); bg = { app, log, settings, signals, spec, dataDir, onPanic }. What it returns is
    // ctx.background for impl.start.
    let background = null;
    const runBackground = async () => {
        if (!(impl && impl.background)) return;
        safeBoot.step('background');
        try {
            background = await impl.background({ app, log, settings, signals: require('./signals'), spec: SPEC, dataDir: DATA_DIR, onPanic });
        } catch (e) { safeBoot.fail(e); log.error('background start: ' + (e && e.stack || e)); }
    };
    if (!boot.safe) await runBackground();
    if (impl && impl.background && !app.rhmiApplication) {
        log.info('no screens for this start: running in the background');
        if (!boot.safe) startedOk();
        return;
    }
    if (!app.rhmiApplication) {
        // The SDK did not create the app's screens: nothing can be shown. Stay up (idle) rather than throw: a
        // crash makes CorruptAppsHandler wipe the app's data, and a second one uninstalls it (issue #39).
        log.error('the SDK created no RHMI application, so the app has no screens and does not start. ' +
            'Causes: the SDK config has rhmiLoadingEnabled off (an SDK extracted from a newer donor app; build.py ' +
            'turns it on - rebuild the app), a CONFIG_STATE start, or the HMI could not load the app\'s resources ' +
            '(see the SDK_ lines above). Idle until MainApp stops it.');
        return;
    }
    // resolved by the app's first ctx.loop: it can draw its page (startApp)
    let canDraw = null;
    const drawReady = new Promise((res) => { canDraw = res; });
    const ui = new Ui(app);
    const display = new Display(ui, log, SPEC, settings, () => themes.of(settings));
    ui.display = display;
    // (an app that draws only when its data changes draws again)
    settings.onChange((k) => { if (k === design.KEY) display.relaid(); });
    display.frontCcu(require('./signals'));
    const ctx = {
        app, ui, settings, log, spec: SPEC, dataDir: DATA_DIR, display, widget, background,
        signals: require('./signals'),
        /**
         * onPanic(fn): fn(true, by) when Stop all is pressed in any app (at once if it is on already), fn(false) when
         * it ends. An app that sends anything to the car stops it there and gives the car back as its own stop does,
         * and sends nothing more until fn(false).
         */
        onPanic,
        theme: () => themes.of(settings),
        /**
         * controller.grab(true): the iDrive controller's knob, press and tilt go to this app only
         * (the HMI stops moving its focus or opening its menus); BACK, MENU and the touchscreen
         * still work. Read the controller with signals (FrontCCU). Only while shown; release with
         * grab(false). Needs the GPU renderer and mgu-inputgate.so in the HMI (deploy-car.sh).
         */
        // onInput(fn): while grabbed, fn gets each controller event the HMI didn't (same fields
        // as FrontCCU.statusRotaryEncoderState, enums as numbers)
        controller: { grab(on) { display.grab(on); }, onInput(fn) { display.onCcu = fn; } },
        /**
         * wheel.hold(on), wheel.onInput(fn), wheel.available(): the steering wheel's right roller and menu button
         * for the app's own menu (on the HUD), the car's own list kept shut while held. See kit/runtime/wheel.js.
         */
        wheel: require('./wheel').create(display, require('./signals'), log),
        /**
         * onTab(fn): fn(i) when page tab i is tapped on the touchscreen (renderer with touch
         * routing), or pressed with the controller after turning onto it. Where the kit runs the
         * screen, fn(i, true) when that tap or press closed a sheet (Settings) over the page.
         */
        onTab(fn) { display.onTab = fn; },
        /** onTap(fn): fn(x, y) for a tap on the page (app drawing px), where the kit runs the screen. */
        onTap(fn) { display.onTap = fn; },
        /**
         * onTouch(fn): fn(phase, x, y) (1 down, 2 move, 3 up; app drawing px) where the kit runs the screen; true on the
         * down takes the whole gesture (its moves and its up come to fn, no tap or scroll follows), else the kit has it.
         */
        onTouch(fn) { display.onTouch = fn; },
        /**
         * settingsRow({ label, value, open, when }): (when(): only while it says so, e.g. in one theme) a row of the app's own at the very bottom of Settings, where the kit
         * draws them (the GPU renderer); value: text or () => text; open(): a sheet (sheet.js) shown in the settings'
         * place, its Back ('close') back to them. The HMI's own settings screen has no such row.
         */
        settingsRow(row) { if (row && row.label) settingsRows.push(row); },
        /** Show a sheet (sheet.js) over the page; false where it can't be (software path, other renderers). */
        sheet(sh) { return display.openSheet(sh); },
        /** hideButton(id, when): leave bar button id out where the kit runs the screen (its job is on the page there); when(): only in that theme. */
        hideButton(id, when) { display.hideButton(id, when); },
        /** showButton(id, when): bar button id only while when() says so (a button of one theme), also in the HMI's bar. */
        showButton(id, when) { display.showButton(id, when); },
        /**
         * onScroll(fn): fn(dy) scrolls a page drawn with cv.scroll = true by dy px (+ = further down), from a
         * finger dragged on it or the controller turned while on it; returns false when already at that end.
         * cv.scroll = { y, bar: { x, y, w, h } } for a list on the page (from y down) with its scroll bar: the
         * controller goes through the page's targets over y (its buttons) before the list, and shows it is on
         * the list with the bar in the colour of the selection (no frame round the page).
         */
        onScroll(fn) { display.onScroll = fn; },
        /**
         * onLayout(fn): fn() when where the frame goes changed (the renderer came or went, touch routing, the
         * layout setting): an app that draws only when its data changes draws again then.
         */
        onLayout(fn) { display.onLayout(fn); },
        /** The surface to draw one frame on (record.js Recorder, reused): pass it to ui.image. */
        canvas(w, h) { return display.canvas(w, h); },
        /**
         * Run fn while screen `stateName` is visible: once per screen refresh (up to 60 fps)
         * when the GPU renderer shows it, else about `fps` times a second.
         */
        loop(stateName, fps, fn) {
            canDraw();
            let timer = null, on = false, running = false, frames = 0, spent = 0;
            const gpuOn = () => display.active(stateName);
            const tick = async () => {
                timer = null;
                if (!on || running) return;
                running = true;
                const t0 = Date.now();
                let rest = 0;       // fn may say how long it has nothing to draw (ms): no 60 looks a second at a still page
                try { rest = await fn(); } catch (e) { log.error('loop ' + stateName, e); }
                running = false;
                const dt = Date.now() - t0;
                frames++; spent += dt;
                // software frames allocate image and PNG buffers; Node 8 frees them lazily, which lets
                // memory float up to the platform's limit (the app is then killed). Collect regularly.
                if (!gpuOn() && frames % 3 === 0 && typeof global.gc === 'function') { try { global.gc(); } catch (e) { /* ignore */ } }
                if (frames % (gpuOn() ? 600 : 100) === 0) {
                    const n = gpuOn() ? 600 : 100, tm = ui.timing, png = Math.round(tm.png / n), push = Math.round(tm.push / n), all = (spent / n).toFixed(1);
                    log.info('loop ' + stateName + ': ' + all + ' ms per frame in JS' + (gpuOn() ? ' (GPU renderer)' : ' (draw ' + Math.max(0, all - png - push) + ', png ' + png + ', hmi ' + push + '; asked for ' + fps + ' fps)'));
                    spent = 0; tm.png = 0; tm.push = 0;
                }
                schedule(dt, typeof rest === 'number' ? Math.min(250, rest) : 0);
            };
            const schedule = (dt, rest) => {
                if (!on || timer !== null || running) return;
                if (gpuOn()) {
                    // the renderer sends a tick when it can take the next frame; if this frame was
                    // not sent (unchanged), look again shortly
                    // (a tick normally follows a sent frame; 250 ms is the safety net if none comes)
                    timer = setTimeout(tick, display.gpu.waiting ? 250 : Math.max(16, rest || 0));
                } else timer = setTimeout(tick, Math.max(15, 1000 / fps - (dt || 0)));
            };
            display.onTick(() => {
                // a tick from the renderer, or the renderer went away (then back to the timer)
                if (!on || running) return;
                if (timer !== null) { clearTimeout(timer); timer = null; }
                if (gpuOn()) tick(); else schedule(0);
            });
            const set = (v) => {
                on = v;
                if (on && timer === null && !running) timer = setTimeout(tick, 0);
                if (!on && timer !== null) { clearTimeout(timer); timer = null; }
            };
            ui.onVisible((name, v) => { if (name === stateName) set(v); });
            if (ui.isVisible(stateName)) set(true);
            return {
                stop: () => set(false),
                kick: () => { if (on && !running) { if (timer !== null) clearTimeout(timer); timer = setTimeout(tick, 0); } },
            };
        },
    };

    // the kit's own settings rows: Stop all at the top, Settings history at the bottom (kitpages.js; the emulator's
    // hu-stub.js makes the same rows)
    // (in safe mode the history is the saved settings', not the defaults in memory)
    let disk = null;
    const saved = () => (boot.safe ? disk || (disk = new Settings(SPEC.settings)) : settings);
    const kr = kitpages.kitRows({ panic, saved });
    ctx.kitFirstRows = kr.first;
    ctx.kitRows = kr.rows;
    // the red Stop all strip over every frame while it is on (tap: resume)
    const image = ui.image.bind(ui);
    ui.image = (name, cv, cell) => {
        if (panic.on && cv && typeof cv.roundRect === 'function') kitpages.banner(cv, ctx.theme(), { by: panic.by, resume: () => panic.set(false) });
        return image(name, cv, cell);
    };

    // a separate SETTINGS state exists only when no menu screen shows the settings itself
    // ("settings": true, as in Doom: kit/tools/build.py builds no SETTINGS state then)
    const settingsScreen = !!(SPEC.settings && SPEC.settings.length) && !(SPEC.screens || []).some((s) => s.settings === true);
    // visibility of our states (pauses rendering when the user leaves); the HMI's settings screen too (the
    // drawn screen gives way to it: display.js)
    const tracked = (SPEC.screens || []).concat(settingsScreen ? [{ name: 'SETTINGS' }] : []);
    tracked.forEach((s) => {
        const st = ui.comp(s.name);
        if (st && st.on) st.on('visible', (ev) => ui._setVisible(s.name, !!(ev && ev.visible)));
        // a popup over the screen (options, warnings, calls) takes its focus: the display hides
        // the GPU overlay meanwhile, so the popup is never covered
        if (st && st.on) st.on('focus', (ev) => ui._setFocus(s.name, !(ev && ev.focus === false)));
    });
    if (shared) ui.onVisible((name, on) => { if (on) shared.look(); });
    ui.rhmi.on('applicationStackChanged', (stack) => {
        const shown = stack && Object.keys(stack).length > 0 && ('ROOT_APP' in stack);
        Promise.resolve().then(() => (shown ? app.registerHmiVisible() : app.unregisterHmiVisible()))
            .catch((e) => log.warn('hmi visible: ' + e));
        const open = [].concat.apply([], Object.keys(stack || {}).map((k) => stack[k] || []));
        tracked.forEach((s) => {
            const st = ui.comp(s.name);
            if (st) ui._setVisible(s.name, open.indexOf(st.getId ? st.getId() : -1) >= 0);
            // back in front (reopened after Home or another app): the HMI does not always say the
            // screen has its focus again, and without it the drawn screen stayed hidden
            if (st && shown && ui.isVisible(s.name)) ui._setFocus(s.name, true);
        });
    });

    // entry points (tiles): map them to the main screen once, up front, like
    // BMW's own apps do; a tap then only opens the mapped state
    const mainName = (SPEC.screens && SPEC.screens[0] && SPEC.screens[0].name) || 'MAIN';
    let entryUuids = [];
    try {
        const appDesc = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'rhmiData', 'application.json'), 'utf8'));
        entryUuids = ((appDesc.application && appDesc.application.entryPoints) || []).map((e) => e.uuid);
    } catch (e) { log.warn('no rhmiData/application.json: ' + e); }
    const mainState = ui.comp(mainName);
    // (asked now, not waited for: the screens and the app start go on meanwhile, a tap waits for its own)
    const mapped = {};
    entryUuids.forEach((uuid) => {
        mapped[uuid] = ui.rhmi.mapEntryState(uuid, mainState)
            .then(() => { mapped[uuid] = true; log.info('mapped entry ' + uuid + ' -> ' + mainName + ' (' + upMs() + ' ms)'); })
            .catch((e) => { mapped[uuid] = false; log.error('map entry state', e); });
    });
    let opening = null;
    // tries: right after a tap started the app the HMI can still refuse the state (INVALID_UUID /
    // INVALID_COMPONENTID) - then it is asked again, 0.8 s apart, instead of needing a second tap
    const openEntry = (uuid, tries) => {
        if (opening) return opening;   // MainApp can send the same tap twice
        let again = false;
        const m = mapped[uuid];
        const map = m === true ? Promise.resolve() : m && m.then ? m.then(() => (mapped[uuid] === true ? null : ui.rhmi.mapEntryState(uuid, mainState).then(() => { mapped[uuid] = true; })))
            : ui.rhmi.mapEntryState(uuid, mainState).then(() => { mapped[uuid] = true; });
        opening = map
            .then(() => (mainState && mainState.updateResources ? mainState.updateResources().catch(() => {}) : null))
            .then(() => ui.rhmi.openEntryState(uuid))
            .then(() => ui._setVisible(mainName, true))
            .catch((e) => {
                if ((tries || 1) > 1 && /INVALID/.test(String(e && e.message ? e.message : e) + ' ' + JSON.stringify(e || {}))) again = true;
                else log.error('open entry state', e);
            })
            .then(() => {
                opening = null;
                if (again) setTimeout(() => openEntry(uuid, tries - 1), 800);
            });
        return opening;
    };
    // a tap on the home-screen widget opens the app
    widget.onTap(() => { if (entryUuids[0]) openEntry(entryUuids[0]); });
    app.on('entryPointExecute', (uuid, reason, name) => {
        log.info('entry point ' + name + ' (' + reason + ')');
        openEntry(uuid);
    });

    // safe mode: the kit's page in the app's place (the first canvas screen), its actions also at the settings' top
    function startSafe() {
        const scr = (SPEC.screens || []).find((x) => x.kind === 'canvas');
        let on = true;
        const sheet = kitpages.safeSheet({
            title: SPEC.title || SPEC.id, fails: boot.fails, last: boot.last,
            setting: boot.last && settingNamed(boot.last.error, SPEC.settings),
            tryAgain: async () => {
                log.info('safe mode: started normally again by the user');
                on = false;
                safeBoot.retry();
                settings.load();
                await runBackground();
                await startApp();
                startedOk();
            },
            reset: () => saved().resetDefaults('safe').length,
            qr: () => qrLogSheet({ file: LOG_FILE, app: SPEC.id, version: SPEC.version }),
        });
        const first = ctx.kitFirstRows;
        ctx.kitFirstRows = () => (on ? [
            { label: 'Safe mode: Try normal start again', color: '#2fd27a', value: '', open: () => { sheet.focus = 0; sheet.press(); return null; } },
        ] : []).concat(first());
        if (!scr) return;
        ctx.loop(scr.name, 2, () => {
            if (!on) return null;
            const cv = ctx.canvas(1600, 520), t = ctx.theme();
            const targets = sheet.draw(cv, t) || [];
            kitpages.safeFrame(cv, t, SPEC.title || SPEC.id);
            targets.forEach((q, i) => { if (cv.target) cv.target(q.x, q.y, q.w, q.h, () => q.act(), 'kit-safe-' + i, 12); });
            return ui.image(scr.graphic || scr.name + '_GFX', cv);
        });
    }

    // never let a UI call that the HMI does not answer block the app start:
    // MainApp shows "loading app" until initialized() is called
    const step = (what, p, ms) => {
        let timer;
        return Promise.race([
            Promise.resolve(p).then(() => log.info(what + ' done (' + upMs() + ' ms)')),
            new Promise((res) => { timer = setTimeout(() => { log.warn(what + ' still pending after ' + ms + ' ms, continuing'); res(); }, ms); }),
        ]).catch((e) => log.error(what, e)).then(() => clearTimeout(timer));
    };
    // push every screen's rows to the HMI once (BMW apps do this via
    // updateResources before opening a state); until then the HMI has no rows
    // and lists render empty
    // (menu screens only: doing it on a canvas screen before its first image
    // makes every later createResourceHandles fail with INVALID_VALUE)
    await step('screen resources', Promise.all((SPEC.screens || []).filter((s) => s.kind !== 'canvas')
        .concat(settingsScreen ? [{ name: 'SETTINGS' }] : [])
        .map((s) => ui.comp(s.name)).filter((st) => st && st.updateResources)
        .map((st) => st.updateResources())), 4000);
    await step('settings screen', wireSettings(ctx), 3000);
    if (followsHmi && !boot.safe) {
        const { followDisplayLanguage } = require('./hmi-language');
        Promise.resolve().then(() => followDisplayLanguage(require('oap-sdk').someipBuilders, ui, log))
            .catch((e) => log.warn('HMI display language unavailable: ' + e));
    }
    // MainApp shows "Loading app" until initialized(): an app that can draw (its first ctx.loop) is ready for it then,
    // what its start still waits for (a car's units found, a first read) goes on while its page shows (#240)
    const startApp = () => {
        safeBoot.step('start');
        if (!(impl && impl.start)) return null;
        const started = Promise.resolve().then(() => impl.start(ctx)).catch((e) => { safeBoot.fail(e); throw e; });
        const drawable = drawReady.then(() => new Promise((res) => setTimeout(res, 0)))
            .then(() => log.info('app can draw (' + upMs() + ' ms): ready, its start goes on'));
        started.then(() => log.info('app start done (' + upMs() + ' ms)'), (e) => log.error('app start', e));
        return step('app start (until it can draw)', Promise.race([started.catch(() => {}), drawable]), 5000);
    };
    if (boot.safe) startSafe();
    else { await startApp(); startedOk(); }
    await app.initialized();
    log.info('initialized (start reason ' + app.startReason + ', ' + upMs() + ' ms)');
    // launched by a tile tap / bookmark: the execute event came before we
    // listened, so open the screen ourselves (M Laptimer does the same)
    const lastEntry = app.getLastExecutedEntryPointUuid && app.getLastExecutedEntryPointUuid();
    if (lastEntry && ['ENTRY_POINT', 'BOOKMARK', 'LUM'].indexOf(String(app.startReason)) >= 0) openEntry(lastEntry, 6);
    process.on('unhandledRejection', (e) => log.error('unhandled', e));
    return ctx;
}

module.exports = { run, log, Settings, SPEC };
