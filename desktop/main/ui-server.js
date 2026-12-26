// UI-сервер: замена WebViewAssetLoader из MainActivity.kt. Тот же origin-схема:
// /assets/ui/... (статика), /_resp/<id> (большие тела HTTP), /_preview/... (веб-предпросмотр
// со storage-shim), /_media/?path= (кэш картинок). Порт не меняет ни одного пути.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const MIME = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'application/javascript',
  mjs: 'application/javascript', json: 'application/json', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  svg: 'image/svg+xml', ico: 'image/x-icon', woff2: 'font/woff2', woff: 'font/woff',
  ttf: 'font/ttf', mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4',
  webm: 'video/webm', wasm: 'application/wasm', txt: 'text/plain', md: 'text/plain',
  onnx: 'application/octet-stream',
};

// В изолированном предпросмотре localStorage может быть недоступен: подменяем памятью
// (порт withStorageShim из MainActivity.kt).
const STORAGE_SHIM = '<script>(function(){function m(){var d=Object.create(null);return{' +
  'getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},' +
  'removeItem:function(k){delete d[k]},clear:function(){d=Object.create(null)},' +
  'key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}};' +
  "['localStorage','sessionStorage'].forEach(function(n){try{window[n].length}catch(e){" +
  'try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(_){}}})})()</script>';

function injectShim(html) {
  const m = /<head(\s[^>]*)?>/i.exec(html) || /<!doctype[^>]*>/i.exec(html);
  const at = m ? m.index + m[0].length : 0;
  return html.slice(0, at) + STORAGE_SHIM + html.slice(at);
}

class UiServer {
  constructor(opts) {
    this.uiDir = opts.uiDir;        // каталог статики (resources/ui)
    this.paths = opts.paths;        // Paths
    this.getUid = opts.getUid;      // () => uid
    this.resolveMedia = opts.resolveMedia; // (uid, guestPath) => {file, mime} | null
    this.previewDir = opts.previewDir;
    this.respDir = opts.respDir;
    this.server = null;
    this.port = 0;
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.handle(req, res));
      this.server.on('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        resolve(this.port);
      });
    });
  }

  close() {
    try {
      this.server.closeAllConnections && this.server.closeAllConnections();
      this.server.closeIdleConnections && this.server.closeIdleConnections();
      this.server.close();
    } catch {}
  }

  static fileMime(file) {
    return MIME[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
  }

  handle(req, res) {
    const u = new URL(req.url, 'http://127.0.0.1');
    const send = (code, body, mime, extra = {}) => {
      res.writeHead(code, {
        'Content-Type': mime,
        'Access-Control-Allow-Origin': '*',
        ...extra,
      });
      res.end(body);
    };
    const sendFile = (file, extra = {}) => {
      const st = fs.statSync(file);
      const mime = UiServer.fileMime(file);
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': st.size,
        'Access-Control-Allow-Origin': '*',
        ...extra,
      });
      fs.createReadStream(file).pipe(res);
    };
    try {
      const p = decodeURIComponent(u.pathname);
      if (p === '/' || p === '/index.html') {
        const f = path.join(this.uiDir, 'index.html');
        if (fs.existsSync(f)) return sendFile(f, { 'Cache-Control': 'no-cache' });
        return send(404, 'index.html not found', 'text/plain');
      }
      if (p.startsWith('/assets/ui/')) {
        // статика UI: только внутри uiDir, без ../
        const rel = p.slice('/assets/ui/'.length);
        const f = path.resolve(this.uiDir, rel);
        if (!f.startsWith(path.resolve(this.uiDir) + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
          return send(404, 'not found', 'text/plain');
        }
        return sendFile(f, { 'Cache-Control': 'no-cache' });
      }
      if (p.startsWith('/_resp/')) {
        const id = p.slice('/_resp/'.length).replace(/[^a-zA-Z0-9._-]/g, '');
        const f = path.join(this.respDir, id);
        if (!id || !fs.existsSync(f)) return send(404, 'no body', 'text/plain');
        return sendFile(f);
      }
      if (p.startsWith('/_preview/')) {
        const rel = p.slice('/_preview/'.length) || 'index.html';
        const f = path.resolve(this.previewDir, rel);
        if (!f.startsWith(path.resolve(this.previewDir) + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
          return send(404, 'not found', 'text/plain');
        }
        if (/\.html?$/i.test(f)) {
          const html = fs.readFileSync(f, 'utf8');
          return send(200, injectShim(html), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache, no-store, must-revalidate', Pragma: 'no-cache' });
        }
        return sendFile(f, { 'Cache-Control': 'no-cache, no-store, must-revalidate', Pragma: 'no-cache' });
      }
      if (p === '/_media/') {
        const rawPath = u.searchParams.get('path') || '';
        const hit = this.resolveMedia(this.getUid(), rawPath);
        if (!hit) return send(404, 'media not found', 'text/plain');
        return sendFile(hit.file, { 'Cache-Control': 'public, max-age=86400' });
      }
      // относительная статика с корня origin: /js/..., /css/..., /vendor/...
      const relRoot = p.slice(1);
      if (relRoot) {
        const f = path.resolve(this.uiDir, relRoot);
        if (f.startsWith(path.resolve(this.uiDir) + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()) {
          return sendFile(f, { 'Cache-Control': 'no-cache' });
        }
      }
      return send(404, 'not found', 'text/plain');
    } catch (e) {
      try { send(500, String(e.message || e), 'text/plain'); } catch {}
    }
  }
}

module.exports = { UiServer, injectShim, MIME };
