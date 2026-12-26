// Порт пути модели Runtime.kt: агент и UI видят /root и /sdcard, как на андроиде,
// реальный диск Windows спрятан за отображением. /root — приватный профильный
// home (аналог filesDir/users/<uid>/home), /sdcard — настоящий профиль Windows.
'use strict';
const path = require('path');
const fs = require('fs');

const GUEST_ROOTS = ['/root', '/sdcard', '/storage/emulated/0'];

function normalizeGuest(guest) {
  const p = path.posix.normalize('/' + String(guest || '/').replace(/\\/g, '/'));
  return p === '/' ? '/' : p.replace(/\/+$/, '') || '/';
}

class Paths {
  constructor(userData, userHome) {
    this.userData = userData;   // %APPDATA%/Liry Code
    this.userHome = userHome;   // C:\Users\<user> — это /sdcard
  }

  usersDir() { return path.join(this.userData, 'users'); }

  home(uid) { return path.join(this.usersDir(), uid || 'local', 'home'); }

  rootfs(uid) { return path.join(this.usersDir(), uid || 'local', 'rootfs'); }

  /** Каждому профилю — своя папка медиа/логов/ответов, как cacheDir+filesDir на андроиде. */
  filesDir(uid) { return path.join(this.userData, 'users', uid || 'local', 'files'); }
  cacheDir(uid) { return path.join(this.userData, 'users', uid || 'local', 'cache'); }

  /** Гость → реальный файл. Точный порт Runtime.hostPath. */
  hostPath(uid, guest) {
    const g = normalizeGuest(guest);
    const home = this.home(uid);
    if (g === '/root' || g.startsWith('/root/')) {
      const rel = g.slice('/root'.length).replace(/^\//, '');
      return path.join(home, rel);
    }
    if (g === '/sdcard' || g.startsWith('/sdcard/')) {
      return path.join(this.userHome, g.slice('/sdcard'.length).replace(/^\//, ''));
    }
    if (g === '/storage/emulated/0' || g.startsWith('/storage/emulated/0/')) {
      return path.join(this.userHome, g.slice('/storage/emulated/0'.length).replace(/^\//, ''));
    }
    return path.join(this.rootfs(uid), g.replace(/^\//, ''));
  }

  /**
   * Принимает путь в любом виде: гостевой (/root, /sdcard) или настоящий Windows
   * (агент на ПК работает с настоящими путями и упоминает их в ответах).
   */
  resolveAny(uid, p) {
    const s = String(p || '').trim();
    if (/^[a-zA-Z]:[\\/]/.test(s)) return path.resolve(s);
    return this.hostPath(uid, s);
  }

  /** Обратное отображение для файлов, выбранных в диалогах и пришедших от агента. */
  guestPath(uid, real) {
    if (!real) return null;
    let r;
    try { r = fs.realpathSync(real); } catch { r = path.resolve(real); }
    const norm = (x) => x.replace(/\//g, path.sep);
    const home = norm(this.home(uid));
    const sd = norm(this.userHome);
    if (r === home || r.startsWith(home + path.sep)) {
      const rel = r.slice(home.length).split(path.sep).join('/');
      return '/root' + (rel ? '/' + rel.replace(/^\//, '') : '');
    }
    if (r === sd || r.startsWith(sd + path.sep)) {
      const rel = r.slice(sd.length).split(path.sep).join('/');
      return '/sdcard' + (rel ? '/' + rel.replace(/^\//, '') : '');
    }
    return null;
  }

  /** True, если реальный путь разрешено отдавать в UI/медиа (аналог allowedRoots из MainActivity). */
  isAllowedReal(uid, real) {
    let r;
    try { r = fs.realpathSync(real); } catch { return false; }
    const roots = [this.filesDir(uid), this.cacheDir(uid), this.home(uid), this.rootfs(uid), this.userHome, this.userData];
    return roots.some((root) => r === root || r.startsWith(root + path.sep));
  }

  ls(uid, guest) {
    const dir = this.resolveAny(uid, guest);
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return { ok: false, err: 'Cannot read ' + guest }; }
    const items = entries
      .map((e) => {
        let size = 0;
        try { size = e.isDirectory() ? 0 : fs.statSync(path.join(dir, e.name)).size; } catch {}
        return { name: e.name, dir: e.isDirectory(), size };
      })
      .sort((a, b) => (a.dir === b.dir ? a.name.toLowerCase().localeCompare(b.name.toLowerCase()) : a.dir ? -1 : 1));
    return { ok: true, path: normalizeGuest(guest), items };
  }

  fsOp(uid, op, guest, arg) {
    const f = this.resolveAny(uid, guest);
    try {
      if (op === 'mkdir') { fs.mkdirSync(f, { recursive: true }); return { ok: true }; }
      if (op === 'create') { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.closeSync(fs.openSync(f, 'a')); return { ok: true }; }
      if (op === 'rename') {
        const dst = String(arg || '').startsWith('/') || /^[a-zA-Z]:[\\/]/.test(String(arg || '')) ? this.resolveAny(uid, arg) : path.join(path.dirname(f), arg);
        fs.renameSync(f, dst);
        return { ok: true };
      }
      if (op === 'delete') { fs.rmSync(f, { recursive: true, force: true }); return { ok: true }; }
      return { ok: false, err: 'Unknown operation' };
    } catch (e) {
      return { ok: false, err: e.message || String(e) };
    }
  }

  readText(uid, guest) {
    const f = this.resolveAny(uid, guest);
    try {
      const st = fs.statSync(f);
      if (!st.isFile()) return { ok: false, err: 'Not a file' };
      if (st.size > 2_000_000) return { ok: false, err: 'File is too large' };
      return { ok: true, text: fs.readFileSync(f, 'utf8') };
    } catch (e) {
      return { ok: false, err: e.message || 'failed' };
    }
  }

  writeText(uid, guest, text) {
    const f = this.resolveAny(uid, guest);
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, String(text ?? ''));
      return { ok: true };
    } catch (e) {
      return { ok: false, err: e.message || 'failed' };
    }
  }

  /** Подменяет гостевые пути в query-параметрах (/root, /sdcard → реальные). */
  translateUrl(uid, rawPath) {
    const i = rawPath.indexOf('?');
    if (i < 0) return rawPath;
    const base = rawPath.slice(0, i);
    const qs = new URLSearchParams(rawPath.slice(i + 1));
    for (const key of ['directory', 'path', 'query']) {
      const v = qs.get(key);
      if (!v) continue;
      const g = normalizeGuest(v);
      if (GUEST_ROOTS.some((r) => g === r || g.startsWith(r + '/'))) {
        qs.set(key, this.hostPath(uid, g));
      }
    }
    return base + '?' + qs.toString();
  }

  /** POST /pty: {cwd:'/root/x'} → реальный cwd. */
  translateBody(uid, pathName, body) {
    if (pathName !== '/pty' || !body) return body;
    try {
      const obj = JSON.parse(body);
      if (obj && typeof obj.cwd === 'string' && obj.cwd) {
        obj.cwd = this.hostPath(uid, obj.cwd);
        return JSON.stringify(obj);
      }
    } catch {}
    return body;
  }

  /** Гостевой путь, если строка похожа на него (для /find/file?query=). */
  looksGuest(v) {
    const g = normalizeGuest(v);
    return GUEST_ROOTS.some((r) => g === r || g.startsWith(r + '/'));
  }
}

module.exports = { Paths, normalizeGuest, GUEST_ROOTS };
