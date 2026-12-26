'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Paths, normalizeGuest } = require('../main/paths.js');

function mkPaths() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'liry-paths-'));
  const home = 'C:\\Users\\testuser';
  return { p: new Paths(userData, home), userData, home };
}

test('hostPath: /root → профильный home', () => {
  const { p, userData } = mkPaths();
  assert.strictEqual(p.hostPath('u1', '/root'), path.join(userData, 'users', 'u1', 'home'));
  assert.strictEqual(p.hostPath('u1', '/root/project/a.txt'), path.join(userData, 'users', 'u1', 'home', 'project', 'a.txt'));
});

test('hostPath: /sdcard и /storage/emulated/0 → профиль Windows', () => {
  const { p, home } = mkPaths();
  assert.strictEqual(p.hostPath('u1', '/sdcard/Download/x.pdf'), path.join(home, 'Download', 'x.pdf'));
  assert.strictEqual(p.hostPath('u1', '/storage/emulated/0/DCIM/a.jpg'), path.join(home, 'DCIM', 'a.jpg'));
});

test('hostPath: прочие пути уходят в rootfs-каталог (паритет Runtime.kt)', () => {
  const { p, userData } = mkPaths();
  assert.strictEqual(p.hostPath('u1', '/tmp/x'), path.join(userData, 'users', 'u1', 'rootfs', 'tmp', 'x'));
});

test('normalizeGuest срезает хвостовые слэши и ../', () => {
  assert.strictEqual(normalizeGuest('/root/foo/../bar/'), '/root/bar');
  assert.strictEqual(normalizeGuest(''), '/');
});

test('translateUrl меняет directory/path/query, но не прочие параметры', () => {
  const { p } = mkPaths();
  const u = 'u1';
  const out = p.translateUrl(u, '/file?path=/root/a.txt&x=1&directory=/root');
  assert.ok(out.startsWith('/file?'));
  const qs = new URLSearchParams(out.slice(out.indexOf('?') + 1));
  assert.strictEqual(qs.get('path'), p.hostPath(u, '/root/a.txt'));
  assert.strictEqual(qs.get('directory'), p.hostPath(u, '/root'));
  assert.strictEqual(qs.get('x'), '1');
});

test('translateUrl не трогает реальный Windows-путь', () => {
  const { p } = mkPaths();
  const winPath = 'C:\\Users\\testuser\\x';
  const out = p.translateUrl('u1', '/file?path=' + encodeURIComponent(winPath));
  const qs = new URLSearchParams(out.slice(out.indexOf('?') + 1));
  assert.strictEqual(qs.get('path'), winPath);
});

test('translateBody подменяет cwd у POST /pty', () => {
  const { p } = mkPaths();
  const body = JSON.stringify({ cwd: '/root/proj', title: 'shell' });
  const out = JSON.parse(p.translateBody('u1', '/pty', body));
  assert.strictEqual(out.cwd, p.hostPath('u1', '/root/proj'));
  assert.strictEqual(out.title, 'shell');
  const other = p.translateBody('u1', '/session', body);
  assert.strictEqual(other, body);
});

test('guestPath обратное отображение и ls/fs на живой папке', () => {
  const { p, userData } = mkPaths();
  const dir = path.join(userData, 'users', 'u1', 'home', 'proj');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hi');
  assert.strictEqual(p.guestPath('u1', dir), '/root/proj');
  const ls = p.ls('u1', '/root/proj');
  assert.ok(ls.ok);
  assert.strictEqual(ls.items[0].name, 'a.txt');
  assert.strictEqual(p.fsOp('u1', 'delete', '/root/proj/a.txt', '').ok, true);
  assert.strictEqual(p.readText('u1', '/root/proj/a.txt').ok, false);
  const w = p.writeText('u1', '/root/proj/b.txt', 'new');
  assert.strictEqual(w.ok, true);
  assert.strictEqual(p.readText('u1', '/root/proj/b.txt').text, 'new');
});

test('readText не отдаёт файл больше 2 МБ (паритет лимита)', () => {
  const { p, userData } = mkPaths();
  const big = path.join(userData, 'users', 'u1', 'home', 'big.bin');
  fs.mkdirSync(path.dirname(big), { recursive: true });
  fs.writeFileSync(big, Buffer.alloc(2_100_000));
  const r = p.readText('u1', '/root/big.bin');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.err, 'File is too large');
});
