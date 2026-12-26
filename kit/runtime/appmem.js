'use strict';
/**
 * Who holds the head unit's memory for apps (#331), for the log. The platform's controller adds up every app, BMW's own
 * too: at 1000 MB in all (MEMORY_LOW) MainApp stops apps, at 1200 MB (MEMORY_OUT) the controller closes them until the
 * sum fits, whichever app grew. An app closed so was often a small one: its own numbers say nothing, the list does.
 *
 * Read from /proc (every process whose command line runs an app's script; helpers it started count with it, by user).
 * Synchronous and small: it runs while the app is being closed. Never throws; '' where nothing can be read.
 */
const fs = require('fs');
const path = require('path');

const MB = (kb) => Math.round(kb / 1024);
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return ''; } };
const field = (s, k) => { const m = new RegExp('^' + k + ':\\s*(\\d+)', 'm').exec(s); return m ? Number(m[1]) : null; };

/** [{ id, uid, kb }], the largest first. proc: /proc (tests: a folder made like it). */
function apps(proc) {
    const root = proc || '/proc', byUid = {}, kbOf = {};
    let pids = [];
    try { pids = fs.readdirSync(root).filter((n) => /^\d+$/.test(n)); } catch (e) { return []; }
    pids.forEach((pid) => {
        const st = read(path.join(root, pid, 'status')), uid = field(st, 'Uid'), kb = field(st, 'VmRSS');
        if (uid === null || kb === null) return;
        kbOf[uid] = (kbOf[uid] || 0) + kb;
        const m = /(\/[^\0]*\/oap_(\d+))\/source\/[^\0]*\.js/.exec(read(path.join(root, pid, 'cmdline')));
        if (m && !byUid[uid]) byUid[uid] = m[1];
    });
    return Object.keys(byUid).map((uid) => {
        let id = null;
        try { id = JSON.parse(read(path.join(byUid[uid], 'source', 'package.json'))).name; } catch (e) { /* not ours to read */ }
        return { id: typeof id === 'string' && id ? id.slice(0, 40) : path.basename(byUid[uid]), uid: Number(uid), kb: kbOf[uid] };
    }).sort((a, b) => b.kb - a.kb);
}

/** One line for the log: "9 apps, 812 MB: redline 113, weather 98, ..." (rss: shared pages counted in each), or ''. */
function line(proc) {
    const a = apps(proc);
    if (!a.length) return '';
    return a.length + ' app' + (a.length === 1 ? '' : 's') + ', ' + MB(a.reduce((n, x) => n + x.kb, 0)) + ' MB: ' + a.map((x) => x.id + ' ' + MB(x.kb)).join(', ');
}

module.exports = { apps, line };
