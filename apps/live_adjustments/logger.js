'use strict';
/**
 * logger.js - the Data Log page's recordings: the values chosen, as a table with a time column, in data/logs of the app.
 *
 *   const l = new Logger({ dir, log, now, space });      space(cb): cb(free MB of the disk, or null when not known)
 *   l.start([{ name, u, d }], demo)   null, or why not (a line for the page)
 *   l.row([number | null, ...])       one line, when a value changed since the last one or a second went by
 *   l.stop(why)                       also by itself: MAX_MS, MAX_MB, the disk nearly full, a write that fails
 *   l.list()                          the saved ones, newest first: { file, at, ms, rows, size, cols: [{ name, u, d, min, max }] }
 *   l.read(file)      { at, ms, cols, rows: [[ms, v | null, ...], ...] } of a saved one (phonelog.js)
 *   l.remove(file)
 *   l.toUsb(file, cb)                 a copy on the USB stick, in its folder EngineConfig; cb(line for the page, true when done)
 *
 * <YYYYMMDD-HHMMSS>.csv: "Time (s)","Engine speed (rpm)",...  then 0.000,812,...; a value not there is left empty.
 * Beside it a .json of the same name with what list() shows. Lines are written once a second, not one by one. The
 * last KEEP logs stay in the car: a new one that is saved takes the place of the oldest.
 */
const fs = require('fs');
const path = require('path');

const KEEP = 5, MAX_MS = 30 * 60000, MAX_MB = 3, FREE_MB = 100;
const FLUSH_MS = 1000, SPACE_MS = 15000, SAME_MS = 1000;
const NAME = /^(demo-)?\d{8}-\d{6}\.csv$/;
const MB = 1024 * 1024;
const USB_DIR = 'EngineConfig';

/** where a USB stick that can be written to is mounted, or null */
function usbStick(mounts) {
    let text = mounts;
    if (text === undefined) { try { text = fs.readFileSync('/proc/mounts', 'utf8'); } catch (e) { return null; } }
    const m = text.split('\n').map((l) => l.split(' ')).find((f) => /^\/media\/usb\d*$/.test(f[1] || '') && String(f[3]).split(',').indexOf('rw') >= 0);
    return m ? m[1] : null;
}

const two = (n) => (n < 10 ? '0' : '') + n;
const isNum = (v) => typeof v === 'number' && isFinite(v);
function stamp(ms) {
    const d = new Date(ms);
    return d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds());
}
/** toFixed without a minus on a zero */
const fixed = (v, d) => v.toFixed(d).replace(/^-(0(\.0*)?)$/, '$1');
const title = (c) => '"' + (c.name + (c.u ? ' (' + c.u + ')' : '')).replace(/"/g, '""') + '"';

class Logger {
    constructor(o) {
        this.dir = o.dir; this.log = o.log; this.now = o.now || Date.now; this.space = o.space || ((cb) => cb(null)); this.usb = o.usb || usbStick;
        this.cur = null; this.message = ''; this._list = null;
        this.free = null;
        this._look();
    }
    get on() { return !!this.cur; }

    _look() { this.space((mb) => { this.free = isNum(mb) ? mb : null; }); }

    start(cols, demo) {
        if (this.cur) return null;
        this.message = '';
        if (!cols.length) return (this.message = 'No values chosen');
        if (this.free !== null && this.free < FREE_MB) return (this.message = 'Not started: the head unit\'s storage is nearly full');
        const at = this.now(), file = (demo ? 'demo-' : '') + stamp(at) + '.csv';
        const head = ['"Time (s)"'].concat(cols.map(title)).join(',') + '\n';
        try {
            if (!fs.existsSync(this.dir)) fs.mkdirSync(this.dir);
            fs.writeFileSync(path.join(this.dir, file), head, { flag: 'wx' });
        } catch (e) {
            this.log.warn('log: ' + e);
            return (this.message = 'Not started: the file cannot be written');
        }
        this.cur = { file, at, rows: 0, size: head.length, buf: '', last: '', lastT: -1e9, flushT: at, spaceT: at,
            cols: cols.map((c) => ({ name: c.name, u: c.u || '', d: c.d || 0, min: null, max: null })) };
        this.log.info('log ' + file + ': started, ' + cols.length + ' values');
        return null;
    }

    row(values) {
        const c = this.cur;
        if (!c) return;
        const t = this.now(), ms = t - c.at;
        if (ms < 0) { this.stop('the clock was set back'); return; }
        const line = c.cols.map((col, i) => {
            const v = values[i];
            if (!isNum(v)) return '';
            if (col.min === null || v < col.min) col.min = v;
            if (col.max === null || v > col.max) col.max = v;
            return fixed(v, Math.min(4, col.d));
        }).join(',');
        if (/[^,]/.test(line) && (line !== c.last || t - c.lastT >= SAME_MS)) {
            c.last = line; c.lastT = t; c.rows++;
            c.buf += (ms / 1000).toFixed(3) + ',' + line + '\n';
        }
        if (t - c.flushT >= FLUSH_MS) this._flush(t);
        if (!this.cur) return;
        if (t - c.spaceT >= SPACE_MS) { c.spaceT = t; this._look(); }
        if (ms >= MAX_MS) this.stop('30 minutes is the longest');
        else if (c.size >= MAX_MB * MB) this.stop('the file is full');
        else if (this.free !== null && this.free < FREE_MB) this.stop('the head unit\'s storage is nearly full');
    }

    _flush(t) {
        const c = this.cur;
        c.flushT = t;
        if (!c.buf) return;
        const buf = c.buf;
        c.buf = '';
        try { fs.appendFileSync(path.join(this.dir, c.file), buf); c.size += buf.length; } catch (e) {
            this.log.warn('log ' + c.file + ': ' + e);
            this.stop('the file cannot be written');
        }
    }

    stop(why) {
        const c = this.cur;
        if (!c) return;
        const t = this.now();
        if (c.buf) { const buf = c.buf; c.buf = ''; try { fs.appendFileSync(path.join(this.dir, c.file), buf); c.size += buf.length; } catch (e) { this.log.warn('log ' + c.file + ': ' + e); } }
        this.cur = null; this._list = null;
        if (!c.rows) {                                  // nothing came: no log, and none of the old ones goes for it
            this.remove(c.file);
            this.message = 'No values from the engine unit';
            return;
        }
        const info = { at: c.at, ms: Math.max(0, t - c.at), rows: c.rows, cols: c.cols };
        try { fs.writeFileSync(path.join(this.dir, c.file.replace(/csv$/, 'json')), JSON.stringify(info)); } catch (e) { this.log.warn('log ' + c.file + ': ' + e); }
        this.list().slice(KEEP).forEach((x) => this.remove(x.file));
        this.message = why ? 'Stopped: ' + why : '';
        this.log.info('log ' + c.file + ': ' + c.rows + ' rows in ' + Math.round(info.ms / 1000) + ' s' + (why ? ', stopped: ' + why : ''));
    }

    list() {
        if (this._list) return this._list;
        let names = [];
        try { names = fs.readdirSync(this.dir).filter((f) => NAME.test(f)); } catch (e) { names = []; }
        const at = (f) => f.replace('demo-', '');
        return (this._list = names.filter((f) => !this.cur || f !== this.cur.file).sort((a, b) => (at(a) < at(b) ? 1 : -1)).map((file) => {
            let size = 0, info = null;
            try { size = fs.statSync(path.join(this.dir, file)).size; } catch (e) { size = 0; }
            try { info = JSON.parse(fs.readFileSync(path.join(this.dir, file.replace(/csv$/, 'json')), 'utf8')); } catch (e) { info = null; }     // (the unit switched off while it ran)
            const good = info && Array.isArray(info.cols);
            return { file, size, demo: /^demo-/.test(file), at: good ? info.at : null, ms: good ? info.ms : null, rows: good ? info.rows : null, cols: good ? info.cols : [] };
        }));
    }

    read(file) {
        const info = this.list().find((x) => x.file === file);
        if (!info || !NAME.test(file)) return null;
        let text;
        try { text = fs.readFileSync(path.join(this.dir, file), 'utf8'); } catch (e) { this.log.warn('log ' + file + ': ' + e); return null; }
        const lines = text.split('\n'), rows = [];
        for (let i = 1; i < lines.length; i++) {
            if (!lines[i]) continue;
            const f = lines[i].split(',');
            if (f.length !== info.cols.length + 1) continue;             // (a last line cut off)
            rows.push(f.map((x, k) => (k ? (x === '' ? null : Number(x)) : Math.round(Number(x) * 1000))));
        }
        return { at: info.at, ms: info.ms, cols: info.cols, rows };
    }

    toUsb(file, cb) {
        const say = (line, done) => { this.message = line; cb(line, !!done); };
        const fail = (e) => { this.log.warn('log ' + file + ' to USB: ' + e); say(e.code === 'ENOSPC' ? 'The USB stick is full' : 'The USB stick cannot be written to'); };
        if (!NAME.test(file) || (this.cur && this.cur.file === file)) return;
        const stick = this.usb();
        if (!stick) { say('No USB stick found'); return; }
        const dir = path.join(stick, USB_DIR), to = path.join(dir, file);
        fs.mkdir(dir, (e) => {
            if (e && e.code !== 'EEXIST') { fail(e); return; }
            fs.copyFile(path.join(this.dir, file), to, (e2) => {
                if (e2) { fail(e2); return; }
                // on the stick itself before it says so: it may be pulled out right after
                fs.open(to, 'r+', (e3, fd) => {
                    if (e3) { fail(e3); return; }
                    fs.fsync(fd, (e4) => fs.close(fd, () => {
                        if (e4) { fail(e4); return; }
                        this.log.info('log ' + file + ': copied to ' + dir);
                        say('Copied to the USB stick, folder ' + USB_DIR, true);
                    }));
                });
            });
        });
    }

    remove(file) {
        if (!NAME.test(file) || (this.cur && this.cur.file === file)) return;
        [file, file.replace(/csv$/, 'json')].forEach((f) => { try { fs.unlinkSync(path.join(this.dir, f)); } catch (e) { if (e.code !== 'ENOENT') this.log.warn('log ' + f + ': ' + e); } });
        this._list = null; this.message = '';
        this.log.info('log ' + file + ': deleted');
    }
}

module.exports = { Logger, usbStick, fixed, KEEP, MAX_MS, FREE_MB };
