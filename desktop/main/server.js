// Порт Runtime.startServer + OpenCodeService.runLoop: держит `opencode serve`
// живым, с ретраями, журналом и честными сообщениями об ошибках.
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

class ServerState extends EventEmitter {
  constructor() {
    super();
    this.port = 0;
    this.password = '';
    this.ready = false;
    this.error = null;
  }
}

class Server extends EventEmitter {
  /**
   * @param ctx { prefs, paths, assetsDir, corePath(), logFile }
   * corePath() — путь к opencode.exe (bundled или обновлённый в userData).
   */
  constructor(ctx) {
    super();
    this.ctx = ctx;
    this.state = new ServerState();
    this.proc = null;
    this.stopping = false;
    this.running = false;
    this.attempt = 0;
    this.logStream = null;
    this.lastUid = null;
  }

  /** Стабильный порт на установку: localStorage WebView привязан к origin. */
  async stablePort() {
    const saved = parseInt(this.ctx.prefs.get('port'), 10);
    if (saved && (await portFree(saved))) return saved;
    const p = await pickFreePort();
    this.ctx.prefs.put('port', String(p));
    return p;
  }

  stablePassword() {
    let pw = this.ctx.prefs.get('pw');
    if (!pw) {
      pw = require('crypto').randomBytes(24).toString('hex');
      this.ctx.prefs.put('pw', pw);
    }
    return pw;
  }

  basic() {
    return 'Basic ' + Buffer.from('opencode:' + this.state.password).toString('base64');
  }

  async runLoop(uid) {
    this.stopping = false;
    this.running = true;
    this.lastUid = uid;
    while (!this.stopping && this.attempt < 4) {
      const t0 = Date.now();
      await this.stopActiveServer();
      const port = await this.stablePort();
      const pw = this.stablePassword();
      // два неудачных старта подряд → ретраи без наших агентов (как plain на андроиде)
      const plain = this.attempt >= 1;
      this.state.ready = false;
      this.state.error = null;
      let proc;
      try {
        proc = this.startServer(uid, port, pw, plain);
      } catch (e) {
        this.state.error = e.message || String(e);
        this.emit('state');
        break;
      }
      this.proc = proc;
      const logFile = this.ctx.logFile;
      try {
        if (this.logStream) { try { this.logStream.end(); } catch {} }
        this.logStream = fs.createWriteStream(logFile, { flags: 'w' });
        proc.stdout.on('data', (d) => { try { this.logStream.write(d); } catch {} });
        proc.stderr.on('data', (d) => { try { this.logStream.write(d); } catch {} });
      } catch {}
      // первый запуск может идти дольше минуты: пока процесс жив, не убиваем его
      const ok = await waitReady(port, pw, 180_000, proc);
      if (ok) {
        this.state.port = port;
        this.state.password = pw;
        this.state.error = null;
        this.state.ready = true;
        this.emit('state');
        await new Promise((resolve) => {
          proc.once('exit', resolve);
        });
        this.state.ready = false;
        this.emit('state');
      } else {
        if (proc.exitCode === null && !proc.killed) {
          // живой, но не ответил за 3 минуты
          this.state.error = 'Ядро не ответило за отведённое время';
        } else {
          const code = proc.exitCode ?? -1;
          const tail = logTail(logFile, 8);
          this.state.error = 'Ядро завершилось с ошибкой (' + code + ')' + (tail ? ':\n' + tail : '');
          // sanitize ломаной конфигурации без удаления валидных провайдеров
          const { sanitizeConfig } = require('./runtime-env');
          sanitizeConfig(uid, this.ctx.paths);
        }
        try { proc.kill(); } catch {}
        this.emit('state');
      }
      this.attempt = ok && (Date.now() - t0 > 60_000) ? 0 : this.attempt + 1;
    }
    if (!this.stopping && !this.state.ready && !this.state.error) {
      const tail = logTail(this.ctx.logFile, 8);
      this.state.error = 'Не удалось запустить сервер' + (tail ? ':\n' + tail : '');
      this.emit('state');
    }
    this.running = false;
  }

  startServer(uid, port, password, plain) {
    const { ensureDefaults } = require('./runtime-env');
    ensureDefaults(uid, this.ctx.paths, this.ctx.assetsDir, { plain });
    const exe = this.ctx.corePath();
    if (!fs.existsSync(exe)) throw new Error('Не найдено ядро opencode: ' + exe);
    const home = this.ctx.paths.home(uid);
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(path.join(home, 'bin'), { recursive: true });
    const env = {
      ...process.env,
      // профильный home: конфиг, auth.json, сессии и кэш ядра живут здесь
      HOME: home,
      USERPROFILE: home,
      HOMEDRIVE: '',
      HOMEPATH: '',
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'),
      XDG_CACHE_HOME: path.join(home, '.cache'),
      TMPDIR: path.join(home, 'tmp'),
      TMP: path.join(home, 'tmp'),
      TEMP: path.join(home, 'tmp'),
      PATH: path.join(home, 'bin') + path.delimiter + (process.env.PATH || ''),
      LANG: 'ru_RU.UTF-8',
      TERM: 'xterm-256color',
      OPENCODE_SERVER_USERNAME: 'opencode',
      OPENCODE_SERVER_PASSWORD: password,
      OPENCODE_DISABLE_AUTOUPDATE: '1', // остаёмся на 1.x: без upgrade --major за спиной
      OPENCODE_DISABLE_PRUNE: '1',
      DISABLE_TELEMETRY: '1',
      DO_NOT_TRACK: '1',
    };
    delete env.HOMEDRIVE;
    delete env.HOMEPATH;
    const proc = spawn(exe, ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
      cwd: home,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.on('error', (e) => {
      this.state.error = e.message || String(e);
      this.state.ready = false;
      this.emit('state');
    });
    return proc;
  }

  async stopActiveServer() {
    const p = this.proc;
    if (!p) return;
    this.proc = null;
    try {
      if (p.exitCode === null) {
        p.kill();
        const died = await Promise.race([
          new Promise((res) => p.once('exit', res)),
          new Promise((res) => setTimeout(res, 1500)),
        ]);
        if (died === undefined) {
          // процесс ещё жив — добиваем дерево процессов
          try { spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }); } catch {}
        }
      }
    } catch {}
  }

  async restart(uid) {
    await this.stopLoop();
    this.lastUid = uid || this.lastUid;
    this.runLoop(this.lastUid);
  }

  async stopLoop() {
    this.stopping = true;
    await this.stopActiveServer();
  }

  disposeRunningInstance() {
    if (!this.state.ready || this.state.port <= 0) return;
    fetch('http://127.0.0.1:' + this.state.port + '/instance/dispose', {
      method: 'POST',
      headers: { Authorization: this.basic(), 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(4000),
    }).then(() => fetch('http://127.0.0.1:' + this.state.port + '/config/providers', {
      headers: { Authorization: this.basic() }, signal: AbortSignal.timeout(5000),
    })).catch(() => {});
  }
}

function logTail(file, n) {
  try {
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
    return lines.slice(-n).join('\n');
  } catch { return ''; }
}

function portFree(port) {
  return new Promise((res) => {
    const s = net.createServer();
    s.once('error', () => res(false));
    s.once('listening', () => s.close(() => res(true)));
    s.listen(port, '127.0.0.1');
  });
}

function pickFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.once('error', rej);
    s.once('listening', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
    s.listen(0, '127.0.0.1');
  });
}

/** /global/health опрос: любой ответ 200..499 значит «жив» (как waitReady в Runtime.kt). */
async function waitReady(port, password, timeoutMs, proc) {
  const end = Date.now() + timeoutMs;
  const auth = 'Basic ' + Buffer.from('opencode:' + password).toString('base64');
  while (Date.now() < end) {
    if (proc && proc.exitCode !== null) return false;
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/global/health', {
        headers: { Authorization: auth },
        signal: AbortSignal.timeout(1500),
      });
      if (r.status >= 200 && r.status < 500) return true;
    } catch {}
    await new Promise((res) => setTimeout(res, 500));
  }
  return false;
}

module.exports = { Server, ServerState, waitReady, pickFreePort };
