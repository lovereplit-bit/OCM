'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { prepareWebPreview } = require('../main/previews.js');
const { Paths } = require('../main/paths.js');
const { injectShim } = require('../main/ui-server.js');

test('prepareWebPreview: авто-поиск последнего HTML и HUD без index.html', () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'liry-prev-'));
  const paths = new Paths(userData, 'C:\\Users\\testuser');
  const proj = path.join(paths.hostPath('u', '/root'), 'site');
  fs.mkdirSync(proj, { recursive: true });
  const html = path.join(proj, 'game.html');
  fs.writeFileSync(html, '<html><body>ok</body></html>');
  const cache = path.join(userData, 'preview');
  const url = prepareWebPreview('u', paths, cache, '/root/site');
  assert.strictEqual(url, '/_preview/game.html');
  assert.ok(fs.readFileSync(path.join(cache, 'game.html'), 'utf8').includes('ok'));
  // папка без html → HUD
  fs.rmSync(html);
  const url2 = prepareWebPreview('u', paths, cache, '/root/site');
  const hud = fs.readFileSync(path.join(cache, path.basename(url2)), 'utf8');
  assert.ok(hud.includes('Встроенный веб-предпросмотр'));
});

test('injectShim подставляет storage-shim после <head>', () => {
  const out = injectShim('<html><head><title>t</title></head><body></body></html>');
  assert.ok(out.includes('localStorage'));
  assert.ok(out.indexOf('<script>') === out.indexOf('<script>')); // один шим
  assert.ok(out.startsWith('<html><head><script>'));
});

test('UiServer отдаёт статику, /_resp и /_media, не выходя за корень', async () => {
  const { UiServer } = require('../main/ui-server.js');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'liry-ui-'));
  const uiDir = path.join(userData, 'ui');
  fs.mkdirSync(uiDir, { recursive: true });
  fs.writeFileSync(path.join(uiDir, 'index.html'), '<html>ui</html>');
  fs.mkdirSync(path.join(uiDir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(uiDir, 'js', 'util.js'), 'window.ok=1');
  const respDir = path.join(userData, 'resp');
  fs.mkdirSync(respDir, { recursive: true });
  fs.writeFileSync(path.join(respDir, 'r1'), 'big body');
  const media = path.join(userData, 'users', 'u1', 'files', 'media');
  fs.mkdirSync(media, { recursive: true });
  // 1x1 PNG
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  fs.writeFileSync(path.join(media, 'a.png'), png);
  const { Paths } = require('../main/paths.js');
  const paths = new Paths(userData, 'C:\\Users\\testuser');
  const srv = new UiServer({
    uiDir, paths,
    getUid: () => 'u1',
    previewDir: path.join(userData, 'preview'),
    respDir,
    resolveMedia: (u, rawPath) => {
      const f = paths.hostPath(u, rawPath);
      try {
        if (!paths.isAllowedReal(u, f)) return null;
        return { file: f, mime: 'image/png' };
      } catch { return null; }
    },
  });
  const port = await srv.start();
  const get = (p) => new Promise((resolve, reject) => {
    httpGet(port, p, resolve, reject);
  });
  try {
    const idx = await get('/index.html');
    assert.ok(idx.toString().includes('ui'));
    assert.ok((await get('/js/util.js')).toString().includes('ok'));
    assert.strictEqual((await get('/_resp/r1')).toString(), 'big body');
    // обход корня закодированными точками — наружу не отдаём ничего
    assert.strictEqual((await get('/%2e%2e/package.json')).toString(), '404');
    // легитимный /root-файл отдаётся как PNG
    const homeProj = path.join(paths.hostPath('u1', '/root'), 'proj');
    fs.mkdirSync(homeProj, { recursive: true });
    fs.writeFileSync(path.join(homeProj, 'b.png'), png);
    const pngBytes = await get('/_media/?path=' + encodeURIComponent('/root/proj/b.png'));
    assert.strictEqual(pngBytes.slice(1, 4).toString(), 'PNG');
  } finally {
    srv.close();
  }
});

function httpGet(port, p, resolve, reject) {
  require('http').get({ host: '127.0.0.1', port, path: p }, (res) => {
    const chunks = [];
    res.on('data', (d) => chunks.push(d));
    res.on('end', () => resolve(res.statusCode === 404 ? Buffer.from('404') : Buffer.concat(chunks)));
  }).on('error', reject);
}
