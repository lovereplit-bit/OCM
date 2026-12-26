// Liry Code для Windows x64. Главный процесс: окно UI, локальный UI-сервер,
// ядро opencode, мост, голос, уведомления, обновления. Порт MainActivity.kt +
// OpenCodeService.kt + Net.kt + Tts.kt + Notifier.kt + Updater.kt.
'use strict';
const { app, BrowserWindow, ipcMain, dialog, clipboard, nativeTheme, Tray, Menu, session } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');

app.setName('Liry Code');

// ---- журнал запуска: без него молчаливая смерть процесса не отладить ----
function logFile() {
  try { return path.join(app.getPath('userData'), 'startup.log'); }
  catch { return path.join(process.env.APPDATA || process.env.TEMP || '.', 'Liry Code startup.log'); }
}
function logLine(m) {
  try { fs.appendFileSync(logFile(), new Date().toISOString() + ' ' + m + '\n'); } catch {}
}
function fatalBox(e) {
  const text = String((e && e.stack) || e).slice(0, 3000);
  try { dialog.showErrorBox('Liry Code: ошибка запуска', text); } catch {}
}
process.on('uncaughtException', (e) => { logLine('uncaught: ' + ((e && e.stack) || e)); fatalBox(e); });
process.on('unhandledRejection', (e) => { logLine('rejection: ' + ((e && e.stack) || e)); fatalBox(e); });
logLine('--- process start (pid ' + process.pid + ') ---');

if (!app.requestSingleInstanceLock()) {
  // уже запущено: не молчим, а показываем существующее окно (см. second-instance)
  logLine('another instance holds the lock, quitting');
  app.quit();
  return;
}

// ---- контекст (создаётся после ready, когда известны пути) ----
let ctx = null;
let win = null;
let tray = null;
let gateKey = '';
let lastReady = false;
let lastErr = null;

const UI_METHODS = [
  'applyAppUpdate', 'applyCoreUpdate', 'cacheMediaImage', 'cancelVoiceInput', 'cfgRead',
  'cfgWrite', 'checkUpdates', 'copy', 'drop', 'extHttp', 'fs', 'grant', 'http',
  'immersiveOn', 'insets', 'install', 'isOnline', 'localModel', 'ls', 'minimize',
  'notify', 'openApp', 'openLink', 'pasteText', 'pickFile', 'pickPath', 'preparePreview',
  'readLog', 'readText', 'resetConfig', 'resetInstall', 'restartServer', 'saveMediaImage',
  'setFlag', 'setImmersive', 'setTheme', 'setVoiceChatActive', 'share', 'shareImage',
  'signIn', 'signInEmail', 'signInGuest', 'signOut', 'sseStart', 'sseStop', 'start',
  'startVoiceInput', 'state', 'stopVoiceInput', 'testSound', 'ttsDelete', 'ttsPrepare',
  'ttsSelect', 'ttsSpeak', 'ttsStatus', 'ttsStop', 'writeText', 'wsClose', 'wsOpen', 'wsSend',
];

function emit(name, data) {
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('oc-event', name, data || {}); } catch {}
  }
}

function isOnline() {
  return new Promise((resolve) => {
    const s = http.request({ host: '1.1.1.1', port: 53, method: 'GET', timeout: 2000 }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.on('timeout', () => { s.destroy(); resolve(false); });
    s.end();
  });
}

function isOnlineSync() {
  // синхронный мост не ждёт сеть: последний известный результат
  return ctx && ctx.onlineKnown !== undefined ? ctx.onlineKnown : true;
}

setInterval(() => {
  isOnline().then((v) => { if (ctx) ctx.onlineKnown = v; });
}, 5000).unref();

function corePath() {
  const updated = ctx.prefs.get('corePath');
  if (updated && fs.existsSync(updated)) return updated;
  const bundled = path.join(process.resourcesPath || path.join(__dirname, '..', 'core'), 'core', 'opencode.exe');
  if (fs.existsSync(bundled)) return bundled;
  return path.join(__dirname, '..', 'core', 'opencode.exe');
}

function coreVersion() {
  const updated = ctx.prefs.get('corePath');
  if (updated && fs.existsSync(updated)) return ctx.prefs.get('coreTag') || '';
  const f = path.join(process.resourcesPath || path.join(__dirname, '..', 'core'), 'core', 'version');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; }
}

async function createWindow() {
  const { Prefs } = require('./prefs');
  const { Paths } = require('./paths');
  const { Net } = require('./net');
  const { Server } = require('./server');
  const { UiServer } = require('./ui-server');
  const { Bridge } = require('./bridge');
  const { Tts } = require('./tts');
  const { Asr } = require('./asr');
  const { Notifier } = require('./notifier');
  const { OpenApp } = require('./openapp');
  const { LocalModel } = require('./localmodel');

  const userData = app.getPath('userData');
  const prefs = new Prefs(userData);
  const paths = new Paths(userData, app.getPath('home'));
  const uid = () => {
    const { ensureUid } = require('./prefs');
    return ensureUid(prefs);
  };

  const usersFiles = path.join(paths.filesDir(uid()));
  const respDir = path.join(paths.cacheDir(uid()), 'resp');
  const previewDir = path.join(paths.cacheDir(uid()), 'preview');
  const mediaDir = path.join(paths.filesDir(uid()), 'media');
  for (const d of [respDir, previewDir, mediaDir]) fs.mkdirSync(d, { recursive: true });

  const uiDir = fs.existsSync(path.join(process.resourcesPath || '', 'ui'))
    ? path.join(process.resourcesPath, 'ui')
    : path.join(__dirname, '..', '..', 'app', 'src', 'main', 'assets', 'ui');

  const net = new Net();
  net.setRespDir(respDir);
  net.translate = (u, rawPath, body) => {
    let p = paths.translateUrl(u, rawPath);
    if (body) body = paths.translateBody(u, p.split('?')[0], body) || body;
    return { path: p, body };
  };

  const server = new Server({
    prefs,
    paths,
    assetsDir: path.join(process.resourcesPath || __dirname, ''),
    corePath,
    logFile: path.join(usersFiles, 'server.log'),
  });

  const ui = new UiServer({
    uiDir,
    paths,
    getUid: uid,
    previewDir,
    respDir,
    resolveMedia: (u, rawPath) => {
      const clean = String(rawPath || '').trim().replace(/^file:\/\//, '');
      if (!clean) return null;
      // путь может быть и гостевым (/root/...), и настоящим Windows (файл из media-кэша)
      const candidates = /^[a-zA-Z]:[\\/]/.test(clean) ? [clean] : [paths.hostPath(u, clean)];
      for (const file of candidates) {
        try {
          if (!paths.isAllowedReal(u, file)) continue;
          const st = fs.statSync(file);
          if (!st.isFile() || st.size <= 0 || st.size > 30_000_000) continue;
          const ext = path.extname(file).slice(1).toLowerCase();
          const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml' }[ext];
          if (!mime) continue;
          return { file, mime };
        } catch {}
      }
      return null;
    },
  });
  const uiPort = await ui.start();
  logLine('ui server up on 127.0.0.1:' + uiPort + ' (uiDir: ' + uiDir + ')');

  const tts = new Tts(emit);
  tts.sendToRenderer = (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); };

  const asr = new Asr(emit, (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); });

  const notifier = new Notifier(prefs, (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); }, () => {
    if (win) { win.show(); win.focus(); }
  });

  const openapp = new OpenApp(paths, uid, (t) => {
    try { emit('toast', { text: t }); } catch {}
  });
  openapp.on('openpreview', (target) => {
    const url = bridge.preparePreview(target);
    emit('preview', { path: target, url });
  });

  const localModel = new LocalModel(paths, uid);
  localModel.on('local_model', (ev) => emit('local_model', ev));

  const toast = (text) => emit('toast', { text });

  const pickDialogs = {
    async pickFile(kind, dir) {
      const r = await dialog.showOpenDialog(win, { properties: ['openFile'] });
      if (r.canceled || !r.filePaths.length) return;
      try {
        const src = r.filePaths[0];
        let name = path.basename(src).replace(/[^A-Za-z0-9._-]/g, '_');
        const u = uid();
        const cfg = path.join(paths.home(u), '.config', 'opencode');
        const destMap = {
          rules: path.join(cfg, 'AGENTS.md'),
          project: path.join(paths.hostPath(u, dir || '/root'), 'AGENTS.md'),
          plugin: path.join(cfg, 'plugins', name),
          skill: path.join(cfg, 'skills', name),
        };
        let dest = destMap[kind];
        if (!dest) {
          if (!name.endsWith('.md')) name += '.md';
          dest = path.join(cfg, kind === 'command' ? 'commands' : 'agents', name);
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
        emit('picked', { ok: true, file: path.basename(dest), kind });
      } catch (e) {
        emit('picked', { ok: false, error: e.message || 'failed' });
      }
    },
    async pickPath() {
      const r = await dialog.showOpenDialog(win, { properties: ['openFile'] });
      if (r.canceled || !r.filePaths.length) return;
      try {
        const real = r.filePaths[0];
        const name = path.basename(real);
        const size = fs.statSync(real).size;
        if (size > 200 * 1024 * 1024) {
          emit('picked_path', { ok: false, error: 'File is larger than 200 MB' });
          return;
        }
        // агент на ПК работает с настоящими путями: отдаём их как есть
        emit('picked_path', { ok: true, path: real, name, size, copied: false });
      } catch (e) {
        emit('picked_path', { ok: false, error: e.message || 'failed' });
      }
    },
  };

  const resolveImagePayload = async (src) => {
    const s = String(src || '').trim();
    if (s.startsWith('data:image/')) {
      const comma = s.indexOf(',');
      if (comma <= 5) throw new Error('Invalid data URL');
      const meta = s.slice(5, comma);
      const mime = (meta.split(';')[0] || 'image/png');
      const b64 = s.slice(comma + 1).replace(/\s+/g, '');
      return { bytes: Buffer.from(b64, 'base64'), mime };
    }
    if (s.startsWith('http://') || s.startsWith('https://')) {
      const r = await fetch(s, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      const ct = (r.headers.get('content-type') || 'image/png').split(';')[0].trim().toLowerCase();
      return { bytes: buf, mime: ct.startsWith('image/') ? ct : 'image/png' };
    }
    // локальный файл: настоящий Windows-путь или гостевой (/root/...)
    let file = s;
    if (s.startsWith('/_media/')) {
      try { file = new URL(s, 'http://127.0.0.1').searchParams.get('path') || ''; } catch { file = ''; }
    }
    const u = uid();
    const candidates = /^[a-zA-Z]:[\\/]/.test(file) ? [file] : [paths.hostPath(u, file)];
    for (const resolved of candidates) {
      try {
        if (!paths.isAllowedReal(u, resolved)) continue;
        const st = fs.statSync(resolved);
        if (!st.isFile()) continue;
        const ext = path.extname(resolved).slice(1).toLowerCase();
        const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml' }[ext] || 'image/png';
        return { bytes: fs.readFileSync(resolved), mime };
      } catch {}
    }
    throw new Error('Image file not accessible');
  };

  const bridge = new Bridge({
    prefs,
    paths,
    server,
    net,
    tts,
    asr,
    notifier,
    openapp,
    localModel,
    uiPort,
    previewDir,
    respDir,
    mediaDir,
    assetsDir: uiDir,
    appVersion: app.getVersion(),
    appCode: parseInt(process.env.LIRY_BUILD_CODE || '0', 10),
    emit,
    hideWindow: () => { if (win) win.hide(); },
    setNativeTheme: (dark) => {
      nativeTheme.themeSource = dark ? 'dark' : 'light';
      if (win) {
        try { win.setTitleBarOverlay({ color: dark ? '#0d0d10' : '#f3f3f6' }); } catch {}
      }
    },
    clipboardWrite: (t) => clipboard.writeText(t),
    clipboardRead: () => clipboard.readText(),
    pickDialogs,
    resolveImagePayload,
    toast,
    isOnline: () => isOnlineSync(),
    coreVersion,
    logFile: path.join(usersFiles, 'server.log'),
  });
  ctx.bridge = bridge;

  net.on('http', (o) => emit('http', o));
  net.on('exthttp', (o) => emit('exthttp', o));
  net.on('event', (n, d) => emit(n, d));
  // события ядра для уведомлений (порт OpenCodeService.startWatcher/onEvent)
  net.on('event', (n, d) => {
    if (n !== 'sse' || d.t !== 'data') return;
    onCoreEvent(d.d);
  });

  server.on('state', () => {}); // реальное оповещение — watch() ниже

  // ---- окно ----
  logLine('creating BrowserWindow');
  const dark0 = prefs.get('darkTheme', '0') === '1';
  nativeTheme.themeSource = dark0 ? 'dark' : 'light';
  const bounds = prefs.data['win:bounds'] || {};
  win = new BrowserWindow({
    width: bounds.width || 1180,
    height: bounds.height || 780,
    x: bounds.x,
    y: bounds.y,
    minWidth: 480,
    minHeight: 360,
    backgroundColor: dark0 ? '#0d0d10' : '#f3f3f6',
    title: 'Liry Code',
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'win32' ? 'hidden' : 'default',
    titleBarOverlay: process.platform === 'win32' ? { color: dark0 ? '#0d0d10' : '#f3f3f6', symbolColor: dark0 ? '#e4e4e7' : '#18181b' } : undefined,
    icon: path.join(process.resourcesPath || __dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  Menu.setApplicationMenu(null);
  if (bounds.maximized) win.maximize();
  win.loadURL('http://127.0.0.1:' + uiPort + '/index.html');
  logLine('window created, loading ui');
  win.webContents.on('did-finish-load', () => logLine('ui loaded ok'));
  win.webContents.on('did-fail-load', (_e, code, desc, url) => logLine('ui load failed: ' + code + ' ' + desc + ' ' + url));
  win.webContents.on('render-process-gone', (_e, d) => logLine('renderer gone: ' + JSON.stringify(d)));
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 2) logLine('renderer[' + level + '] ' + message + ' (' + sourceId + ':' + line + ')');
  });

  win.on('resized', saveBounds);
  win.on('moved', saveBounds);
  win.on('maximize', saveBounds);
  win.on('focus', () => emit('perms', {})); // как onResume на андроиде
  function saveBounds() {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    prefs.data['win:bounds'] = { width: b.width, height: b.height, x: b.x, y: b.y, maximized: win.isMaximized() };
  }

  // микрофон: спрашиваем систему один раз, потом разрешаем тихо
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(permission === 'media' || permission === 'notifications' || permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => (
    permission === 'media' || permission === 'notifications' || permission === 'clipboard-read' || permission === 'clipboard-sanitized-write'
  ));

  // чужие ссылки — в системный браузер (порт shouldOverrideUrlLoading)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith('http://127.0.0.1')) {
      try { require('electron').shell.openExternal(url); } catch {}
    }
    return { action: 'deny' };
  });

  win.on('close', (e) => {
    if (app.isQuitting) return;
    // закрытие сворачивает в трей, сервер продолжает работать (аналог фоновой службы)
    e.preventDefault();
    win.hide();
  });

  // ---- трей ----
  const iconPath = path.join(process.resourcesPath || __dirname, 'icon.png');
  try {
    tray = new Tray(fs.existsSync(iconPath) ? iconPath : path.join(uiDir, 'desktop.webp'));
    tray.setToolTip('Liry Code');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Открыть Liry Code', click: () => { win.show(); win.focus(); } },
      { label: 'Свернуть в трей', click: () => win && win.hide() },
      { type: 'separator' },
      { label: 'Выход', click: () => { app.isQuitting = true; app.quit(); } },
    ]));
    tray.on('click', () => { win.show(); win.focus(); });
  } catch {}

  // ---- IPC ----
  ipcMain.on('ocg:claim', (e) => {
    gateKey = Math.random().toString(36) + Date.now().toString(36);
    e.returnValue = { key: gateKey, methods: UI_METHODS };
  });
  ipcMain.on('ocg:run', (e, { key, name, args }) => {
    let out = {};
    if (!gateKey || key !== gateKey) { e.returnValue = {}; return; }
    try {
      const fn = bridge[name];
      if (typeof fn !== 'function') { e.returnValue = {}; return; }
      const list = JSON.parse(args || '[]');
      const vals = list.map((v) => (v === null || v === undefined ? '' : v));
      const result = fn.apply(bridge, vals);
      out = { v: result === undefined ? null : result };
    } catch (err) {
      console.error('bridge call failed: ' + name, err);
      out = {};
    }
    e.returnValue = out;
  });
  ipcMain.on('voice:pcm', (_e, b64) => {
    if (asr.active) asr.pcm(b64);
    if (tts.bargeOn) tts.bargeFrame(b64);
  });
  ipcMain.on('tts:started', (_e, { gen, id }) => tts.rendererStarted(gen, id));
  ipcMain.on('tts:done', () => tts.rendererStopped());

  ctx = { prefs, paths, net, server, ui, tts, asr, notifier, openapp, localModel, bridge, uiPort, uiDir, respDir, previewDir, mediaDir, logFile: path.join(usersFiles, 'server.log') };
  ctx.onlineKnown = true;

  startWatching(server);
  openapp.startPolling();
  isOnline().then((v) => { ctx.onlineKnown = v; });
  logLine('boot complete');
}

function ctxBase() { return {}; }// порт MainActivity.watch(): рассказываем UI о состоянии сервера
function startWatching(server) {
  setInterval(() => {
    const r = server.state.ready;
    if (r !== lastReady) {
      lastReady = r;
      emit('server', { ready: r });
      if (r) emit('ready', {});
    }
    const e = !r ? server.state.error : null;
    if (!r && e && e !== lastErr) { lastErr = e; emit('boot', { error: e }); }
    if (e === null) lastErr = null;
  }, 1000);
}

// порт OpenCodeService.onEvent: события ядра → уведомления
const hidden = new Set();
const quotaRe = /quota|usage.?limit|rate.?limit|limit\s+reached|insufficient|exceeded|credit|\b429\b/i;
let lastIdle = 0;
function onCoreEvent(json) {
  if (ctx.notifier.voiceChatActive) return;
  let root;
  try { root = JSON.parse(json); } catch { return; }
  const o = root.payload || root;
  const type = o.type || '';
  const props = o.properties || {};
  const info = props.info || {};
  if (info.title && String(info.title).startsWith('OCM:')) hidden.add(info.id);
  if (props.sessionID && hidden.has(props.sessionID)) return;
  if (type === 'session.idle') {
    const now = Date.now();
    if (now - lastIdle > 3000) {
      lastIdle = now;
      ctx.notifier.event('done', 'Задача завершена', 'Лири завершила работу.');
    }
  } else if (type === 'question.asked' || (type.startsWith('permission.') && (type.endsWith('updated') || type.endsWith('asked')))) {
    ctx.notifier.event('action', 'Требуется действие', 'Лири ждёт вашего ответа или подтверждения.');
  } else if (type === 'session.error' && quotaRe.test(JSON.stringify(o).slice(0, 4000))) {
    ctx.notifier.event('quota', 'Квота исчерпана', 'Лимит модели исчерпан. Подключите свой ключ или войдите в аккаунт.');
  }
}

app.on('second-instance', () => {
  logLine('second-instance: showing the window');
  if (win) { win.show(); win.focus(); }
});

app.whenReady().then(() => {
  logLine('app ready, creating window');
  return createWindow();
}).catch((e) => {
  logLine('createWindow failed: ' + ((e && e.stack) || e));
  fatalBox(e);
  app.quit();
});

app.on('before-quit', () => {
  app.isQuitting = true;
});

app.on('window-all-closed', () => {
  // остаёмся в трее; выходим только через трей
  if (app.isQuitting) {
    try { ctx.server.stopLoop(); } catch {}
    try { ctx.net.closeAll(); } catch {}
    try { ctx.asr.dispose(); } catch {}
    try { ctx.localModel.stop(); } catch {}
    app.quit();
  }
});
