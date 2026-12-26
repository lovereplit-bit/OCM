// Мост приложения: все 62 метода Bridge из MainActivity.kt, платформа Windows.
// Синхронные методы возвращают значение, долгие запускают работу и шлют события
// через emit() — контракт UI ровно тот же, что на андроиде.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

class Bridge {
  constructor(ctx) {
    this.ctx = ctx;
    // ctx: { prefs, paths, server, net, tts, asr, notifier, openapp, localModel,
    //        uiPort, uiDir, previewDir, respDir, mediaDir, assetsDir,
    //        appVersion, appCode, emit, hideWindow, setTheme, getWin, pickDialogs,
    //        coreVersion(), checkOpenAppTrigger stuff... }
  }

  // ---- состояние и аккаунт ----

  state() {
    const { prefs, server, paths } = this.ctx;
    const uid = prefs.get('uid');
    return JSON.stringify({
      version: this.ctx.appVersion,
      code: this.ctx.appCode,
      user: prefs.get('email'),
      name: prefs.get('name'),
      guest: prefs.get('guest') === '1',
      ...(prefs.get('guest') === '1' ? { pw: prefs.get('guestpw') } : {}),
      googleConfigured: false, // Google OAuth на ПК не настроен: кнопка скрыта, гостевой фолбэк как на андроиде без секрета
      installed: true, // корневая ФС не нужна: opencode работает нативно
      core: this.ctx.coreVersion(),
      online: this.ctx.isOnline(),
      perms: { notifications: true, microphone: true, files: true, install: true, battery: true },
      flags: flagsOf(prefs),
      ready: server.state.ready,
    });
  }

  signIn() {
    // без Google-клиента: гостевой профиль вместо шеринга «local»
    const { prefs } = this.ctx;
    if (!prefs.get('uid') || prefs.get('guest') === '1') require('./prefs').randomGuest(prefs);
    this.ctx.emit('signin', { ok: true, fallback: true });
  }

  signInGuest(fresh) {
    const { prefs } = this.ctx;
    const gu = prefs.get('guestuid');
    if (fresh) require('./prefs').randomGuest(prefs);
    else if (gu) {
      prefs.put('uid', gu);
      prefs.put('email', prefs.get('guestemail'));
      prefs.put('name', prefs.get('guestname'));
      prefs.put('guest', '1');
    } else require('./prefs').randomGuest(prefs);
    this.ctx.emit('signin', { ok: true, guest: true });
  }

  signInEmail(email) {
    const e = String(email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) {
      this.ctx.emit('signin', { ok: false, error: 'Некорректный email' });
      return;
    }
    const { prefs, sha256hex } = this.ctx;
    prefs.put('uid', sha256hex(e).slice(0, 24));
    prefs.put('email', e);
    prefs.put('name', e.split('@')[0]);
    prefs.put('guest', '');
    prefs.put('guestpw', '');
    this.ctx.emit('signin', { ok: true });
  }

  signOut() {
    const { prefs, net, server } = this.ctx;
    net.sseStop();
    server.stopLoop();
    prefs.put('email', '');
    prefs.put('name', '');
    this.ctx.emit('signedout', {});
  }

  // ---- запуск окружения ----

  install() {
    // распаковывать нечего: ядро в комплекте. Окружение создаётся в start().
    setImmediate(() => this.ctx.emit('install', { done: true }));
  }

  resetInstall() {
    this.install();
  }

  start() {
    const { server, prefs } = this.ctx;
    const uid = require('./prefs').ensureUid(prefs);
    server.state.error = null;
    if (server.state.ready) {
      this.ctx.emit('ready', {});
      return;
    }
    if (!server.running) server.runLoop(uid).catch(() => {});
    else server.lastUid = uid;
  }

  restartServer() {
    const { server } = this.ctx;
    server.state.ready = false;
    this.ctx.emit('server', { ready: false });
    server.restart().catch(() => {});
  }

  resetConfig() {
    const { server, prefs, paths } = this.ctx;
    const { sanitizeConfig } = require('./runtime-env');
    const uid = prefs.get('uid');
    if (uid) sanitizeConfig(uid, paths, true);
    this.restartServer();
  }

  readLog() {
    try {
      const log = fs.readFileSync(this.ctx.logFile, 'utf8');
      return log.slice(-60000);
    } catch { return ''; }
  }

  // ---- конфиг ядра (как cfgFile() в MainActivity) ----

  _cfgFile() {
    const { prefs, paths } = this.ctx;
    const uid = require('./prefs').ensureUid(prefs);
    const dir = path.join(paths.home(uid), '.config', 'opencode');
    fs.mkdirSync(dir, { recursive: true });
    const jsonc = path.join(dir, 'opencode.jsonc');
    const json = path.join(dir, 'opencode.json');
    if (fs.existsSync(jsonc)) {
      if (!fs.existsSync(json)) { try { fs.copyFileSync(jsonc, json); } catch {} }
      try { fs.rmSync(jsonc); } catch {}
    }
    return json;
  }

  cfgRead() {
    try { return fs.readFileSync(this._cfgFile(), 'utf8'); } catch { return ''; }
  }

  cfgWrite(text) {
    try {
      fs.writeFileSync(this._cfgFile(), String(text ?? ''));
      return { ok: true };
    } catch (e) { return { ok: false, err: e.message || 'failed' }; }
  }

  // ---- файлы (пути как их видит агент) ----

  ls(p) { return JSON.stringify(this.ctx.paths.ls(require('./prefs').ensureUid(this.ctx.prefs), p)); }

  fs(op, p, arg) {
    return JSON.stringify(this.ctx.paths.fsOp(require('./prefs').ensureUid(this.ctx.prefs), op, p, arg));
  }

  readText(p) {
    return JSON.stringify(this.ctx.paths.readText(require('./prefs').ensureUid(this.ctx.prefs), p));
  }

  writeText(p, text) {
    return JSON.stringify(this.ctx.paths.writeText(require('./prefs').ensureUid(this.ctx.prefs), p, text));
  }

  // ---- сеть ----

  http(id, method, p, body) {
    this.ctx.net.request(require('./prefs').ensureUid(this.ctx.prefs), id, method, p, body == null ? '' : String(body));
  }

  extHttp(id, method, url, headersJson, body) {
    this.ctx.net.extRequest(id, method, url, headersJson, body == null ? '' : String(body));
  }

  drop(id) { this.ctx.net.drop(id); }
  sseStart() { this.ctx.net.sseStart(); }
  sseStop() { this.ctx.net.sseStop(); }
  wsOpen(id, p) { this.ctx.net.wsOpen(require('./prefs').ensureUid(this.ctx.prefs), id, p); }
  wsSend(id, text) { this.ctx.net.wsSend(id, text); }
  wsClose(id) { this.ctx.net.wsClose(id); }

  isOnline() { return this.ctx.isOnline(); }

  // ---- буфер обмена / ссылки / приложения ----

  copy(text) {
    try { this.ctx.clipboardWrite(String(text ?? '')); } catch {}
  }

  pasteText() {
    try { return this.ctx.clipboardRead() || ''; } catch { return ''; }
  }

  share(text) {
    // на ПК «поделиться» = буфер обмена + уведомление (шринка Windows из приложения не вызывается)
    try {
      this.ctx.clipboardWrite(String(text ?? '').slice(0, 400000));
      this.ctx.notifier.event('done', 'Liry Code', 'Скопировано в буфер обмена');
    } catch {}
  }

  openLink(url) {
    const u = String(url || '');
    if (/^(https?|tg):\/\//i.test(u)) {
      try { require('electron').shell.openExternal(u); } catch {}
    }
  }

  openApp(target) {
    return this.ctx.openapp.launch(target);
  }

  // ---- медиа: кэш / сохранение / предпросмотр ----

  preparePreview(p) {
    const { prefs, paths, previewDir, uiPort } = this.ctx;
    const uid = require('./prefs').ensureUid(prefs);
    const rel = require('./previews').prepareWebPreview(uid, paths, previewDir, p);
    return 'http://127.0.0.1:' + uiPort + rel;
  }

  cacheMediaImage(id, src, filename) {
    setImmediate(() => this._cacheMedia(id, src, filename));
  }

  async _cacheMedia(id, src, filename) {
    try {
      const { bytes, mime } = await this.ctx.resolveImagePayload(src);
      fs.mkdirSync(this.ctx.mediaDir, { recursive: true });
      const name = cleanImageName(filename || 'image_' + Date.now(), mime);
      const out = path.join(this.ctx.mediaDir, name);
      fs.writeFileSync(out, bytes);
      this.ctx.emit('media_cached', {
        id, ok: true, path: out, name,
        url: '/_media/?path=' + encodeURIComponent(out),
      });
    } catch (e) {
      this.ctx.emit('media_cached', { id, ok: false, error: e.message || 'cache failed' });
    }
  }

  saveMediaImage(src, filename) {
    setImmediate(async () => {
      try {
        const { bytes, mime } = await this.ctx.resolveImagePayload(src);
        const downloads = path.join(os.homedir(), 'Downloads', 'Liry Code');
        fs.mkdirSync(downloads, { recursive: true });
        const name = cleanImageName(filename || 'opencode_' + Date.now(), mime);
        fs.writeFileSync(path.join(downloads, name), bytes);
        this.ctx.emit('media_saved', { ok: true, name });
      } catch (e) {
        this.ctx.emit('media_saved', { ok: false, error: e.message || 'save failed' });
      }
    });
  }

  shareImage(src, filename) {
    setImmediate(async () => {
      try {
        const { bytes, mime } = await this.ctx.resolveImagePayload(src);
        const dir = path.join(os.homedir(), 'Downloads', 'Liry Code');
        fs.mkdirSync(dir, { recursive: true });
        const name = cleanImageName(filename || 'opencode_share', mime);
        const file = path.join(dir, name);
        fs.writeFileSync(file, bytes);
        const { spawn } = require('child_process');
        spawn('explorer.exe', ['/select,', file], { detached: true, stdio: 'ignore' }).unref();
      } catch (e) {
        this.ctx.toast && this.ctx.toast(e.message || 'Share failed');
      }
    });
  }

  // ---- выбор файлов (диалоги Windows вместо SAF) ----

  pickFile(kind, dir) {
    this.ctx.pickDialogs.pickFile(kind, dir || '');
  }

  pickPath() {
    this.ctx.pickDialogs.pickPath();
  }

  // ---- разрешения / флаги / тема / окно ----

  grant(kind) {
    // на ПК разрешения выдаются сразу; перечитываем и сообщаем UI
    setImmediate(() => this.ctx.emit('perms', {}));
  }

  setFlag(key, value) {
    const { FLAG_KEYS } = require('./prefs');
    if (FLAG_KEYS.includes(key)) this.ctx.prefs.putFlag(key, Boolean(value));
  }

  setVoiceChatActive(active) {
    this.ctx.notifier.setVoiceChatActive(Boolean(active));
  }

  testSound(kind) {
    this.ctx.notifier.beep(String(kind || ''));
  }

  notify(kind, title, text) {
    this.ctx.notifier.event(String(kind || ''), String(title || ''), String(text || ''));
  }

  insets() { return JSON.stringify({ t: 0, b: 0, l: 0, r: 0, kb: 0 }); }

  setImmersive(on) {
    // полноэкранных системных панелей на ПК нет; запоминаем предпочтение
    this.ctx.prefs.put('immersive', on ? '1' : '0');
  }

  immersiveOn() { return this.ctx.prefs.get('immersive', '1') === '1'; }

  setTheme(dark) {
    this.ctx.setNativeTheme(Boolean(dark));
  }

  minimize() {
    this.ctx.hideWindow();
  }

  // ---- голос ----

  ttsSelect(id) { this.ctx.tts.selectVoice(String(id || '')); return true; }
  ttsStatus() { return JSON.stringify(this.ctx.tts.ttsStatus()); }
  ttsPrepare() { this.ctx.tts.prepare().catch(() => {}); }
  ttsSpeak(text, speed) { return this.ctx.tts.speak(text, Number(speed) || 1); }
  ttsStop() { this.ctx.tts.stop(); }
  ttsDelete() { this.ctx.tts.delete().catch(() => {}); }

  startVoiceInput(lang) {
    this.ctx.asr.startVoiceInput(String(lang || 'ru')).catch((e) => {
      this.ctx.emit('voice_error', { message: e.message || String(e) });
    });
  }
  stopVoiceInput() { this.ctx.asr.stopVoiceInput(); }
  cancelVoiceInput() { this.ctx.asr.cancelVoiceInput(); }

  // ---- локальные модели ----

  localModel(id) {
    const idStr = String(id || '');
    const m = /^(hf|sdhf):([A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}):([A-Za-z0-9][A-Za-z0-9._-]{0,119}\.(?:gguf|safetensors)):([0-9a-f]{64})$/.exec(idStr);
    if (!m && !['stop', 'coder', 'qwen', 'sd'].includes(idStr)) return;
    if (idStr === 'stop') { this.ctx.localModel.stop(); return; }
    const kind = m ? m[1] : idStr;
    const extra = m ? [m[2], m[3], m[4]] : [];
    this.ctx.localModel.run(idStr, kind, extra).catch(() => {});
  }

  // ---- обновления ----

  checkUpdates() {
    setImmediate(async () => {
      const o = {};
      try {
        const a = await require('./updater').latestApp();
        if (a && a.code > this.ctx.appCode) o.app = { name: a.name, file: a.file };
      } catch (e) { o.error = e.message || 'offline'; }
      try {
        const t = await require('./updater').latestCore();
        if (t && t !== this.ctx.coreVersion()) o.core = t;
      } catch (e) { if (!o.error) o.error = e.message || 'offline'; }
      this.ctx.emit('update', o);
    });
  }

  applyAppUpdate() {
    setImmediate(async () => {
      try {
        const { latestApp, fetchTo } = require('./updater');
        const a = await latestApp();
        if (!a) throw new Error('No release found');
        const dst = path.join(os.tmpdir(), a.file || 'liry-update.exe');
        await fetchTo(a.url, dst, (pct) => this.ctx.emit('update', { pct, what: 'app' }));
        this.ctx.emit('update', { pct: 100, what: 'app' });
        const { spawn } = require('child_process');
        spawn(dst, [], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        require('electron').app.quit();
      } catch (e) {
        this.ctx.emit('update', { error: e.message || 'failed' });
      }
    });
  }

  applyCoreUpdate() {
    setImmediate(async () => {
      try {
        const { latestCore, fetchTo } = require('./updater');
        const tag = await latestCore();
        if (!tag) throw new Error('No 1.x release found');
        const dir = path.join(require('electron').app.getPath('userData'), 'core-update');
        fs.mkdirSync(dir, { recursive: true });
        const zip = path.join(dir, 'opencode.zip');
        await fetchTo('https://github.com/anomalyco/opencode/releases/download/' + tag + '/opencode-windows-x64.zip', zip,
          (pct) => this.ctx.emit('update', { pct, what: 'core' }));
        const { execFileSync } = require('child_process');
        execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'),
          ['-xf', zip, '-C', dir], { windowsHide: true, timeout: 600000 });
        fs.rmSync(zip, { force: true });
        const bin = path.join(dir, 'opencode.exe');
        if (!fs.existsSync(bin)) throw new Error('opencode.exe не найден в архиве');
        this.ctx.prefs.put('coreTag', tag);
        this.ctx.prefs.put('corePath', bin);
        this.ctx.emit('update', { coreDone: tag });
        this.restartServer();
      } catch (e) {
        this.ctx.emit('update', { error: e.message || 'failed' });
      }
    });
  }
}

function flagsOf(prefs) {
  const { FLAG_KEYS } = require('./prefs');
  const o = {};
  for (const k of FLAG_KEYS) o[k] = prefs.flag(k, k !== 'noseccomp');
  return o;
}

function cleanImageName(rawName, mime) {
  const base = String(rawName || '').replace(/[^A-Za-z0-9._-]/g, '_') || 'ocm_' + Date.now();
  const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : mime.includes('gif') ? 'gif'
    : mime.includes('svg') ? 'svg' : mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : 'png';
  return /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(base) ? base : base + '.' + ext;
}

module.exports = { Bridge };
