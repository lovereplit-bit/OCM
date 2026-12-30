const { spawn, spawnSync } = require('child_process');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

module.exports = function createCore({ binary, dirs, emit, log }) {
  let proc = null, port = 0, password = '', ready = false, starting = null, gen = 0;
  let sseGen = 0, sseReq = null;
  const sockets = new Map();
  const auth = () => 'Basic ' + Buffer.from('opencode:' + password).toString('base64');

  function request(method, url, body, timeout) {
    return new Promise((res) => {
      const payload = ['POST', 'PUT', 'PATCH'].includes(method) ? (body || '{}') : null;
      const headers = { Authorization: auth() };
      if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
      const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (r) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () => res({ status: r.statusCode, ct: r.headers['content-type'] || '', body: Buffer.concat(chunks).toString('utf8') }));
        r.on('error', (e) => res({ err: e.message }));
      });
      req.on('error', (e) => res({ err: e.message }));
      if (timeout) req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
      if (payload) req.write(payload);
      req.end();
    });
  }

  function kill() {
    const p = proc; proc = null; ready = false;
    if (!p || p.exitCode !== null) return;
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true });
    else { try { process.kill(-p.pid, 'SIGTERM'); } catch (_) { p.kill('SIGTERM'); } }
  }

  async function launch() {
    const my = ++gen;
    kill();
    const nextPort = await freePort();
    if (my !== gen) return;
    port = nextPort;
    password = crypto.randomBytes(24).toString('hex');
    for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
    if (!fs.existsSync(binary)) throw new Error('Не найдено ядро: ' + binary);
    const out = fs.openSync(log, 'w');
    const child = spawn(binary, ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
      cwd: dirs.projects, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', out, out],
      env: Object.assign({}, process.env, {
        XDG_CONFIG_HOME: dirs.config, XDG_DATA_HOME: dirs.data, XDG_STATE_HOME: dirs.state, XDG_CACHE_HOME: dirs.cache,
        OPENCODE_CONFIG: path.join(dirs.config, 'opencode', 'lirycode.json'),
        OPENCODE_SERVER_USERNAME: 'opencode', OPENCODE_SERVER_PASSWORD: password,
        OPENCODE_DISABLE_AUTOUPDATE: '1', DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1',
      }),
    });
    fs.closeSync(out);
    proc = child;
    let failed = '';
    child.on('error', (e) => { failed = e.message; });
    child.on('exit', (code) => {
      if (my !== gen) return;
      ready = false; proc = null;
      emit('server', { ready: false });
      emit('boot', { error: 'Ядро остановилось (код ' + code + ')' });
    });
    const end = Date.now() + 90000;
    while (Date.now() < end) {
      if (my !== gen) return;
      if (failed) throw new Error(failed);
      if (child.exitCode !== null) throw new Error('Ядро не запустилось, подробности в журнале');
      const r = await request('GET', '/global/health', null, 2500);
      if (my !== gen) return;
      if (r.status === 200) { ready = true; emit('server', { ready: true }); emit('ready', {}); return; }
      await new Promise((ok) => setTimeout(ok, 300));
    }
    throw new Error('Ядро не отвечает');
  }

  function start() {
    if (ready) { emit('ready', {}); return Promise.resolve(); }
    if (!starting) {
      const job = launch().catch((e) => {
        if (starting !== job) return;
        kill();
        emit('boot', { error: e.message });
      }).finally(() => { if (starting === job) starting = null; });
      starting = job;
    }
    return starting;
  }
  async function restart() {
    stop();
    emit('server', { ready: false });
    await start();
  }

  function sseStop() { sseGen++; if (sseReq) sseReq.destroy(); sseReq = null; }
  function sseStart(onEvent) {
    sseStop();
    const g = sseGen;
    const connect = () => {
      if (g !== sseGen) return;
      let closed = false;
      const again = () => {
        if (closed || g !== sseGen) return;
        closed = true;
        emit('sse', { t: 'close' });
        setTimeout(connect, 1500);
      };
      sseReq = http.get({ host: '127.0.0.1', port, path: '/global/event', headers: { Authorization: auth(), Accept: 'text/event-stream' } }, (r) => {
        if (g !== sseGen) { r.destroy(); return; }
        if (r.statusCode !== 200) { r.resume(); again(); return; }
        emit('sse', { t: 'open' });
        let buf = '';
        r.setEncoding('utf8');
        r.on('data', (c) => {
          if (g !== sseGen) return;
          buf += c;
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            if (!line.startsWith('data:')) continue;
            const d = line.slice(5).trim();
            emit('sse', { t: 'data', d });
            if (onEvent) onEvent(d);
          }
        });
        r.on('close', again);
      });
      sseReq.on('error', again);
    };
    connect();
  }

  function wsClose(id) { const s = sockets.get(id); sockets.delete(id); if (s) try { s.close(); } catch (_) {} }
  function wsOpen(id, url) {
    wsClose(id);
    const ws = new WebSocket('ws://127.0.0.1:' + port + url, { headers: { Authorization: auth() } });
    ws.binaryType = 'arraybuffer';
    sockets.set(id, ws);
    const ev = (t, d) => emit('ws', d === undefined ? { id, t } : { id, t, d });
    ws.onopen = () => ev('open');
    ws.onmessage = (m) => {
      if (typeof m.data === 'string') return ev('msg', m.data);
      const b = Buffer.from(m.data);
      if (b.length && b[0] !== 0) ev('bin', b.toString('base64'));
    };
    ws.onclose = () => { if (sockets.get(id) === ws) sockets.delete(id); ev('close'); };
    ws.onerror = (e) => ev('err', String((e && e.message) || 'ws'));
  }
  const wsSend = (id, text) => { const s = sockets.get(id); if (s && s.readyState === 1) s.send(text); };

  function stop() { gen++; starting = null; sseStop(); for (const id of [...sockets.keys()]) wsClose(id); kill(); }

  return { start, restart, stop, request, sseStart, sseStop, wsOpen, wsSend, wsClose, isReady: () => ready };
};

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.on('error', rej);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
});
module.exports.freePort = freePort;
