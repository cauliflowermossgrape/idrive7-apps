'use strict';
// kit/runtime/appmem.js (#331): which apps hold the memory, from a folder made like /proc
const fs = require('fs'), os = require('os'), path = require('path');
const M = require('../runtime/appmem.js');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'appmem-')), oap = path.join(d, 'oap'), proc = path.join(d, 'proc');
const mk = (p) => p.split(path.sep).reduce((a, x) => { const n = a + path.sep + x; if (!fs.existsSync(n)) fs.mkdirSync(n); return n; }, '');
const p = (pid, uid, kb, argv) => {
    const f = path.join(proc, String(pid)); mk(f.slice(1));
    fs.writeFileSync(path.join(f, 'status'), 'Name:\tx\nUid:\t' + uid + '\t' + uid + '\n' + (kb === null ? '' : 'VmHWM:\t  999999 kB\nVmRSS:\t  ' + kb + ' kB\n'));
    fs.writeFileSync(path.join(f, 'cmdline'), argv.join('\0') + '\0');
};
const app = (uid, name) => { const s = path.join(oap, 'oap_' + uid, 'source'); mk(s.slice(1)); if (name) fs.writeFileSync(path.join(s, 'package.json'), JSON.stringify({ name: name })); return s + '/javascript/app.js'; };
mk(proc.slice(1));
p(10, 12214, 100 * 1024, ['/usr/bin/node', '--max_old_space_size=192', app(12214, 'redline'), '--VIN', 'WBATEST0000000000']);
p(11, 12214, 13 * 1024, ['/data/helper']);
p(12, 12220, 240 * 1024, ['/usr/bin/node', app(12220, 'weather')]);
p(13, 12230, 50 * 1024, ['/usr/bin/node', app(12230, null)]);
p(14, 0, 900 * 1024, ['/usr/bin/HmiMain3D']);
p(15, 0, null, ['kworker']);
fs.writeFileSync(path.join(proc, 'mounts'), '');
const l = M.line(proc);
ok(l === '3 apps, 403 MB: weather 240, redline 113, oap_12230 50', 'the apps, largest first, a helper counted with its app, a name we cannot read by its user: ' + l);
ok(l.indexOf('WBA') < 0, 'nothing else of the command line (the VIN) in the log');
ok(M.line(path.join(d, 'none')) === '' && M.apps(path.join(d, 'none')).length === 0, 'no /proc: nothing, no error');
ok(typeof M.line() === 'string', 'the real /proc read without an error');
console.log(fails ? fails + ' failed' : 'all ok');
process.exit(fails ? 1 : 0);
