const { app, BrowserWindow, ipcMain, protocol, net, shell, dialog, clipboard, Notification, Menu, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { randomUUID } = require('crypto');
const { pathToFileURL } = require('url');
const createCore = require('./core');
const { createUpdates } = require('./updates');
const { createLocal } = require('./local');
const installAgents = require('./agents');
const pkg = require('../package.json');
const build = Number(pkg.liryBuild || 0);
const portable = process.env.PORTABLE_EXECUTABLE_FILE;
const createFiles = require('./files');

protocol.registerSchemesAsPrivileged([{ scheme: 'liry', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
if (process.env.LIRY_USERDATA) app.setPath('userData', process.env.LIRY_USERDATA);

const DEV_UI = path.join(__dirname, '..', '..', 'app', 'src', 'main', 'assets', 'ui');
const UI = app.isPackaged ? path.join(process.resourcesPath, 'ui') : DEV_UI;
const SHELL = path.join(__dirname, '..', 'ui');
const exe = process.platform === 'win32' ? 'opencode.exe' : 'opencode';
const platformName = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux';
function corePath() {
  if (process.env.LIRY_CORE) return process.env.LIRY_CORE;
  if (app.isPackaged) return path.join(process.resourcesPath, 'bin', exe);
  return path.join(__dirname, '..', 'node_modules', `opencode-${platformName}-${process.arch}`, 'bin', exe);
}
const VENDOR = {
  'vendor/marked.js': 'marked/lib/marked.umd.js',
  'vendor/purify.js': 'dompurify/dist/purify.min.js',
  'vendor/hljs.js': '@highlightjs/cdn-assets/highlight.min.js',
  'vendor/xterm.js': '@xterm/xterm/lib/xterm.js',
  'vendor/xterm.css': '@xterm/xterm/css/xterm.css',
  'vendor/addon-fit.js': '@xterm/addon-fit/lib/addon-fit.js',
};

let local, updates;
let win = null, core = null, files = null, previewRoot = null, dirs = null, flags = {};
const emit = (name, data) => { if (win && !win.isDestroyed()) win.webContents.send('liry:event', name, data || {}); };

function setup() {
  const base = app.getPath('userData');
  const projects = process.env.LIRY_PROJECTS || path.join(os.homedir(), 'Liry Projects');
  dirs = {
    config: path.join(base, 'core', 'config'), data: path.join(base, 'core', 'data'), state: path.join(base, 'core', 'state'),
    cache: path.join(base, 'core', 'cache'), attachments: path.join(base, 'attachments'), projects,
  };
  const request = (url, opts) => net.fetch(url, opts);
  installAgents(dirs.config);
  local = createLocal({ dir: path.join(base, 'models'), emit, request,
    engines: app.isPackaged ? path.join(process.resourcesPath, 'engines') :
      process.env.LIRY_ENGINES || path.join(__dirname, '..', 'engines') });
  updates = createUpdates({ build, portable, enabled: app.isPackaged && process.platform === 'win32' && build > 0,
    folder: path.join(base, 'updates'), emit, request, quit: () => app.quit() });
  core = createCore({ binary: corePath(), dirs, emit, log: path.join(base, 'server.log') });
  files = createFiles({ configHome: dirs.config, dataHome: dirs.data, cache: dirs.cache, projects, attachments: dirs.attachments });
  try { flags = JSON.parse(fs.readFileSync(path.join(base, 'flags.json'), 'utf8')); } catch (_) {}
}

function indexHtml() {
  let html = fs.readFileSync(path.join(UI, 'index.html'), 'utf8');
  html = html.replace('frame-src \'self\'', 'frame-src \'self\' liry:')
    .replace('<script src="js/gate.js"></script>', '<script src="desktop/bridge.js"></script>')
    .replace('</head>', '<link rel="stylesheet" href="desktop/desktop.css">\n</head>')
    .replace('<script src="js/app.js"></script>', '<script src="desktop/features.js"></script>\n<script src="desktop/voice.js"></script>\n<script src="desktop/shell.js"></script>\n<script src="js/app.js"></script>');
  return html.replace('<html lang="ru"', '<html class="desktop" lang="ru"');
}

const inside = (root, p) => p === root || p.startsWith(root + path.sep);
function serve(root, rel) {
  const f = path.join(root, rel);
  if (!inside(root, f) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return new Response('not found', { status: 404 });
  return net.fetch(pathToFileURL(f).toString());
}
const images = new Map();
function imageUrl(p) {
  const file = files.real(p);
  if (!/\.(?:png|jpe?g|gif|webp|bmp|avif|ico)$/i.test(file)) return '';
  for (const [url, f] of images) if (f === file) return url;
  const url = 'liry://app/media/' + randomUUID();
  if (images.size >= 1000) images.delete(images.keys().next().value);
  images.set(url, file);
  return url;
}
function handleProtocol() {
  protocol.handle('liry', (req) => {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (images.has(req.url)) return net.fetch(pathToFileURL(images.get(req.url)).toString());
    if (url.host === 'preview') return previewRoot ? serve(previewRoot, rel || 'index.html') : new Response('', { status: 404 });
    if (!rel || rel === 'index.html') return new Response(indexHtml(), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    if (VENDOR[rel]) return net.fetch(pathToFileURL(require.resolve.paths('marked').map((d) => path.join(d, VENDOR[rel])).find((p) => fs.existsSync(p))).toString());
    if (rel.startsWith('desktop/')) return serve(SHELL, rel.slice(8));
    return serve(UI, rel);
  });
}

function preparePreview(p) {
  let target = files.real(p && p !== '.' ? p : '/root/projects');
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return '';
  previewRoot = path.dirname(target);
  return 'liry://preview/' + encodeURIComponent(path.basename(target));
}

async function mediaBytes(src) {
  if (images.has(src)) return fs.promises.readFile(images.get(src));
  const m = /^data:[^;,]*(;base64)?,([\s\S]*)$/.exec(src);
  if (m) return m[1] ? Buffer.from(m[2], 'base64') : Buffer.from(decodeURIComponent(m[2]));
  if (/^https?:/i.test(src)) { const r = await net.fetch(src); if (!r.ok) throw new Error('HTTP ' + r.status); return Buffer.from(await r.arrayBuffer()); }
  return fs.readFileSync(files.real(src.replace(/^file:\/\//, '')));
}

const state = () => JSON.stringify({
  version: pkg.version, code: build, portable: !!portable, user: 'local', name: os.userInfo().username, guest: false, installed: true, desktop: true,
  core: pkg.devDependencies?.['opencode-ai'] || pkg.coreVersion, online: net.isOnline(), ready: core.isReady(), flags,
  perms: { microphone: true, notifications: true, files: true, install: true, battery: true },
});

function configFile() {
  // Real config file is lirycode.json; the core reads it via OPENCODE_CONFIG.
  // Legacy opencode.json/jsonc is migrated once and removed so the core does
  // not merge a stale global config back in.
  const dir = files.real('/root/.config/opencode');
  const file = path.join(dir, 'lirycode.json');
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const legacyName of ['opencode.json', 'opencode.jsonc']) {
      const legacy = path.join(dir, legacyName);
      if (fs.existsSync(legacy)) {
        if (!fs.existsSync(file) || fs.statSync(file).size === 0) fs.copyFileSync(legacy, file);
        fs.unlinkSync(legacy);
      }
    }
    if (fs.existsSync(file)) {
      const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (obj && typeof obj.$schema === 'string' && obj.$schema.includes('opencode.ai')) {
        delete obj.$schema;
        fs.writeFileSync(file, JSON.stringify(obj, null, 2));
      }
    }
  } catch (_) {}
  return file;
}

const SYNC = {
  imageUrl,
  paths: () => ({ home: os.homedir(), projects: dirs.projects, memory: Math.floor(os.totalmem() / 1048576) }),
  state,
  ls: (p) => JSON.stringify(files.ls(p)),
  fs: (op, p, arg) => JSON.stringify(files.fs(op, p, arg)),
  readText: (p) => JSON.stringify(files.readText(p)),
  writeText: (p, t) => JSON.stringify(files.writeText(p, t)),
  cfgRead: () => { const r = files.readText(configFile()); return r.ok ? r.text : ''; },
  cfgWrite: (t) => JSON.stringify(files.writeText(configFile(), t)),
  readLog: () => { try { return fs.readFileSync(path.join(app.getPath('userData'), 'server.log'), 'utf8').slice(-60000); } catch (_) { return ''; } },
  preparePreview: (p) => { try { return preparePreview(p); } catch { return ''; } },
  isOnline: () => net.isOnline(),
  pasteText: () => clipboard.readText(),
  stat: (p) => { try { const st = fs.statSync(p); return { dir: st.isDirectory(), size: st.size }; } catch (_) { return null; } },
};

const unfocused = () => win && !win.isDestroyed() && !win.isFocused();
function notify(title, text, kind = 'done', test = false) {
  if ((!test && flags['snd_' + kind] === false) || !Notification.isSupported()) return;
  const n = new Notification({ title, body: text || '' });
  n.on('click', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  n.show();
}
const children = new Set();
function watchEvents(raw) {
  try {
    const e = JSON.parse(raw).payload || {};
    const info = e.properties && e.properties.info;
    if (e.type === 'session.created' && info && info.parentID) children.add(info.id);
    if (e.type === 'session.idle' && unfocused() && !children.has(e.properties.sessionID)) notify('Liry Code', 'Задача завершена');
    if (e.type === 'permission.asked' && unfocused()) notify('Liry Code', 'Лири ждёт твоего разрешения', 'action');
    if (e.type === 'question.asked' && unfocused()) notify('Liry Code', 'Лири ждёт ответа', 'action');
  } catch (_) {}
}

async function extHttp(id, method, url, headersJson, body) {
  const out = { id };
  try {
    if (!/^https?:\/\//i.test(url)) throw new Error('Только http и https');
    const headers = headersJson ? JSON.parse(headersJson) : {};
    const has = ['POST', 'PUT', 'PATCH'].includes(method);
    if (has && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json; charset=utf-8';
    const r = await net.fetch(url, { method, headers, body: has ? body : undefined, signal: AbortSignal.timeout(90000) });
    Object.assign(out, { status: r.status, ok: r.ok, ct: r.headers.get('content-type') || '', body: await r.text() });
  } catch (e) { Object.assign(out, { ok: false, status: 0, err: e.message }); }
  emit('exthttp', out);
}

const SEND = {
  start: () => core.start(),
  install: () => emit('install', { done: true }),
  restartServer: () => core.restart(),
  resetConfig: () => {
    const f = configFile();
    if (fs.existsSync(f)) fs.renameSync(f, f + '.bak-' + Date.now());
    return core.restart();
  },
  http: async (id, method, url, body) => emit('http', Object.assign({ id }, await core.request(method, url, body))),
  extHttp,
  drop: () => {},
  sseStart: () => core.sseStart(watchEvents),
  sseStop: () => core.sseStop(),
  wsOpen: (id, url) => core.wsOpen(id, url),
  wsSend: (id, text) => core.wsSend(id, text),
  wsClose: (id) => core.wsClose(id),
  copy: (t) => clipboard.writeText(String(t)),
  share: (t) => { clipboard.writeText(String(t)); emit('toast', { text: 'Скопировано' }); },
  openLink: (u) => { if (/^(https?|mailto|tg):/i.test(u)) shell.openExternal(u); },
  openFolder: (p) => { try { shell.openPath(files.real(p)); } catch (_) {} },
  showItem: (p) => { try { shell.showItemInFolder(files.real(p)); } catch (_) {} },
  notify: (kind, title, text) => { if (unfocused()) notify(title, text, kind); },
  testSound: kind => notify('Liry Code', 'Проверка уведомлений', kind, true),
  localModel: id => local.start(id),
  cancelVoice: () => local.cancelVoice(),
  minimize: () => win.minimize(),
  setFlag: (key, value) => { flags[key] = value; fs.writeFileSync(path.join(app.getPath('userData'), 'flags.json'), JSON.stringify(flags)); },
  setTheme: (dark) => {
    if (!win) return;
    win.setBackgroundColor(dark ? '#050505' : '#ffffff');
    if (process.platform !== 'darwin') try { win.setTitleBarOverlay({ color: '#00000000', symbolColor: dark ? '#f5f5f5' : '#111114', height: 40 }); } catch (_) {}
  },
  pickFile: async (kind, dir) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'] });
    if (r.canceled) return;
    const dest = { skill: '/root/.config/opencode/skills', plugin: '/root/.config/opencode/plugin', agent: '/root/.config/opencode/agents', command: '/root/.config/opencode/commands', rules: '/root/.config/opencode', project: dir }[kind] || dir || '/root/.config/opencode';
    try { emit('picked', { ok: true, kind, file: files.importInto(r.filePaths[0], dest, kind) }); }
    catch (e) { emit('picked', { ok: false, error: e.message }); }
  },
  pickPath: async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
    for (const p of r.filePaths || []) emit('picked_path', { ok: true, path: p, name: path.basename(p), size: fs.statSync(p).size });
  },
  saveMediaImage: async (src, filename) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('pictures'), path.basename(filename || 'image.png')) });
    if (r.canceled) return;
    try { fs.writeFileSync(r.filePath, await mediaBytes(src)); emit('toast', { text: 'Сохранено' }); }
    catch (e) { emit('toast', { text: 'Не удалось сохранить: ' + e.message }); }
  },
  shareImage: async (src) => {
    try { clipboard.writeImage(nativeImage.createFromBuffer(await mediaBytes(src))); emit('toast', { text: 'Картинка скопирована' }); }
    catch (e) { emit('toast', { text: 'Не удалось скопировать: ' + e.message }); }
  },
};

const INVOKE = {
  update: action => updates(action),
  transcribe: (samples, lang) => local.transcribe(samples, lang),
  localImage: (alias, text) => local.render(alias, text),
  removeModel: id => local.remove(id),
  importModel: async kind => {
    const extensions = kind === 'image' ? ['gguf', 'safetensors'] : ['gguf'];
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Модель', extensions }] });
    return r.canceled ? null : local.importFile(r.filePaths[0], kind);
  },
  findFiles: (dir, query, filesOnly, limit) => files.find(dir, query, filesOnly, limit),
  pickFolder: async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? '' : r.filePaths[0];
  },
};

const fromApp = (e) => e.senderFrame && e.senderFrame === win.webContents.mainFrame && e.senderFrame.url.startsWith('liry://app/');
ipcMain.on('liry:sync', (e, name, args) => {
  try { e.returnValue = fromApp(e) && Object.hasOwn(SYNC, name) ? SYNC[name](...args) : null; }
  catch (err) { e.returnValue = JSON.stringify({ ok: false, err: err.message }); }
});
ipcMain.on('liry:send', (e, name, args) => {
  if (!fromApp(e) || !Object.hasOwn(SEND, name)) return;
  Promise.resolve().then(() => SEND[name](...args)).catch((err) => console.error(name, err));
});
ipcMain.handle('liry:invoke', (e, name, args) => (fromApp(e) && Object.hasOwn(INVOKE, name) ? INVOKE[name](...args) : null));

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 840, minWidth: 900, minHeight: 600, backgroundColor: '#ffffff', title: 'Liry Code', show: false,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? undefined : { color: '#00000000', symbolColor: '#111114', height: 40 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  win.once('ready-to-show', () => win.show());
  const wc = win.webContents;
  wc.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(permission === 'media' && contents === wc && details.isMainFrame &&
      details.requestingUrl.startsWith('liry://app/') && details.mediaTypes?.every(type => type === 'audio'));
  });
  wc.on('did-start-navigation', (_event, _url, inPlace, main) => {
    if (main && !inPlace) { local.stop(); local.cancelVoice(); }
  });
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (!url.startsWith('liry://app/')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  wc.on('context-menu', (_e, p) => {
    if (!p.isEditable && !p.selectionText) return;
    Menu.buildFromTemplate(p.isEditable
      ? [{ role: 'cut', label: 'Вырезать' }, { role: 'copy', label: 'Копировать' }, { role: 'paste', label: 'Вставить' }, { type: 'separator' }, { role: 'selectAll', label: 'Выделить всё' }]
      : [{ role: 'copy', label: 'Копировать' }]).popup({ window: win });
  });
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta)) return;
    if (input.key === '=' || input.key === '+') wc.setZoomLevel(Math.min(3, wc.getZoomLevel() + 0.5));
    else if (input.key === '-') wc.setZoomLevel(Math.max(-2, wc.getZoomLevel() - 0.5));
    else if (input.key === '0') wc.setZoomLevel(0);
    else return;
    e.preventDefault();
  });
  win.loadURL('liry://app/index.html');
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    if (process.platform === 'win32') app.setAppUserModelId('app.lirycode.desktop');
    setup(); handleProtocol(); createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { if (core) core.stop(); local?.stop(); local?.cancelVoice(); });
}
