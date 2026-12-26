// Порт Net.kt: весь трафик UI ↔ локальный opencode-сервер идёт отсюда.
// UI не видит ни порт, ни пароль. Большие тела (>200KB) отдаются через /_resp/.
// port/basic/translate подключает index.js (server + paths).
'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
// ws грузим лениво: в юнит-тестах нативных сокетов нет
let WebSocket = null;
function getWs() {
  if (!WebSocket) WebSocket = require('ws');
  return WebSocket;
}

const READ_TIMEOUT_MS = 15 * 60 * 1000;      // 15 минут, как OkHttp readTimeout
const EXT_READ_TIMEOUT_MS = 90 * 1000;
const BIG_BODY = 200_000;

class Net extends EventEmitter {
  constructor() {
    super();
    this.sockets = new Map();   // id -> WebSocket
    this.sseGen = 0;
    this.sseAbort = null;
    this.respDir = null;
    this.port = 0;
    // translate(uid, rawPath, body) -> {path, body}: подмена /root и /sdcard
    this.translate = (_uid, p, body) => ({ path: p, body });
    this.basic = () => '';
  }

  setRespDir(dir) {
    this.respDir = dir;
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  }

  drop(id) {
    try { fs.rmSync(path.join(this.respDir, String(id).replace(/[\\/]/g, '')), { force: true }); } catch {}
  }

  _saveBig(id, bytes) {
    const f = path.join(this.respDir, id);
    fs.writeFileSync(f, bytes);
    return f;
  }

  /** Локальный сервер: Basic auth + трансляция гостевых путей. */
  request(uid, id, method, rawPath, body) {
    const t = this.translate(uid, rawPath, body);
    const needsBody = ['POST', 'PUT', 'PATCH'].includes(method.toUpperCase());
    const payload = needsBody ? (t.body === '' ? '{}' : t.body) : undefined;
    fetch('http://127.0.0.1:' + this.port + t.path, {
      method: method.toUpperCase(),
      headers: {
        Authorization: this.basic(),
        ...(needsBody ? { 'Content-Type': 'application/json' } : {}),
      },
      body: payload,
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    }).then(async (r) => {
      const o = { id, status: r.status, ct: r.headers.get('content-type') || '' };
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < BIG_BODY) o.body = buf.toString('utf8');
      else { this._saveBig(id, buf); o.file = true; }
      this.emit('http', o);
    }).catch((e) => {
      this.emit('http', { id, err: e.message || String(e) });
    });
  }

  /** Внешние запросы (хаб, образы, провайдеры): без авторизации, с редиректами. */
  extRequest(id, method, url, headersJson, body) {
    const headers = {};
    try {
      const h = JSON.parse(headersJson || '{}');
      for (const [k, v] of Object.entries(h)) if (k && v) headers[k] = v;
    } catch {}
    const m = (method || 'GET').toUpperCase();
    const needsBody = ['POST', 'PUT', 'PATCH'].includes(m);
    fetch(url, {
      method: m,
      headers,
      body: needsBody ? body : undefined,
      redirect: 'follow',
      signal: AbortSignal.timeout(EXT_READ_TIMEOUT_MS),
    }).then(async (r) => {
      const o = { id, status: r.status, ok: r.ok, ct: r.headers.get('content-type') || '' };
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < BIG_BODY) o.body = buf.toString('utf8');
      else { this._saveBig(id, buf); o.file = true; }
      this.emit('exthttp', o);
    }).catch((e) => {
      this.emit('exthttp', { id, ok: false, status: 0, err: e.message || String(e) });
    });
  }

  // ---- SSE /global/event, автопереподключение ----
  sseStart() {
    this.sseStop();
    const gen = ++this.sseGen;
    const loop = async () => {
      while (gen === this.sseGen) {
        try {
          const ctrl = new AbortController();
          this.sseAbort = ctrl;
          const r = await fetch('http://127.0.0.1:' + this.port + '/global/event', {
            headers: { Authorization: this.basic(), Accept: 'text/event-stream' },
            signal: ctrl.signal,
          });
          if (!r.ok) throw new Error('sse ' + r.status);
          this.emit('event', 'sse', { t: 'open' });
          const reader = r.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          while (gen === this.sseGen) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, i);
              buf = buf.slice(i + 1);
              if (line.startsWith('data:')) this.emit('event', 'sse', { t: 'data', d: line.slice(5).trim() });
            }
          }
        } catch {}
        if (gen === this.sseGen) {
          this.emit('event', 'sse', { t: 'close' });
          await new Promise((res) => setTimeout(res, 1500));
        }
      }
    };
    loop();
  }

  sseStop() {
    this.sseGen++;
    try { if (this.sseAbort) this.sseAbort.abort(); } catch {}
    this.sseAbort = null;
  }

  // ---- WebSocket (PTY-терминал) ----
  wsOpen(uid, id, rawPath) {
    this.wsClose(id);
    const t = this.translate(uid, rawPath, null);
    let ws;
    try {
      ws = new (getWs())('ws://127.0.0.1:' + this.port + t.path, { headers: { Authorization: this.basic() } });
    } catch (e) {
      this.emit('event', 'ws', { id, t: 'err', d: e.message });
      return;
    }
    const ev = (tt, d) => this.emit('event', 'ws', d === undefined ? { id, t: tt } : { id, t: tt, d });
    ws.on('open', () => ev('open'));
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const bytes = Buffer.from(data);
        if (bytes.length > 0 && bytes[0] === 0) return; // control frame, не вывод терминала
        ev('bin', bytes.toString('base64'));
      } else {
        ev('msg', data.toString('utf8'));
      }
    });
    ws.on('close', () => { if (this.sockets.get(id) === ws) this.sockets.delete(id); ev('close'); });
    ws.on('error', (e) => { if (this.sockets.get(id) === ws) this.sockets.delete(id); ev('err', e.message); });
    this.sockets.set(id, ws);
  }

  wsSend(id, text) {
    const ws = this.sockets.get(id);
    try { if (ws) ws.send(text); } catch {}
  }

  wsClose(id) {
    const ws = this.sockets.get(id);
    if (!ws) return;
    this.sockets.delete(id);
    try { ws.close(1000); } catch {}
  }

  closeAll() {
    for (const id of [...this.sockets.keys()]) this.wsClose(id);
    this.sseStop();
  }
}

module.exports = { Net, READ_TIMEOUT_MS };
