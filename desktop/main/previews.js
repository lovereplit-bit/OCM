// Порт prepareWebPreview из MainActivity.kt: копируем веб-проект в cache/preview,
// авто-поиск HTML, HUD-каталог без index.html. Отдаётся через /_preview/ UI-сервера.
'use strict';
const fs = require('fs');
const path = require('path');

function walkMaxDepth(dir, maxDepth, fn, depth = 0) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    fn(full, e, depth);
    if (e.isDirectory() && depth + 1 < maxDepth) walkMaxDepth(full, maxDepth, fn, depth + 1);
  }
}

function prepareWebPreview(uid, paths, cachePreviewDir, rawPath) {
  const p = String(rawPath || '').trim();
  let target;
  try {
    const candidate = path.resolve(p);
    if (p && (path.isAbsolute(p.replace(/^\//, '')) || /^[a-zA-Z]:/.test(candidate)) && fs.existsSync(candidate)) {
      target = candidate;
    } else if (p.startsWith('/storage/')) {
      target = paths.hostPath(uid, p);
    } else if (!p || p === '.' || p === './') {
      target = paths.hostPath(uid, '/root');
    } else {
      target = paths.hostPath(uid, p.startsWith('/') ? p : '/root/' + p);
    }
  } catch {
    target = paths.hostPath(uid, '/root');
  }

  fs.mkdirSync(cachePreviewDir, { recursive: true });
  try {
    for (const f of fs.readdirSync(cachePreviewDir)) {
      fs.rmSync(path.join(cachePreviewDir, f), { recursive: true, force: true });
    }
  } catch {}

  let actualTarget = target;
  const rootDir = paths.hostPath(uid, '/root');

  // авто-поиск HTML, если цели нет или в папке нет index.html
  const needsDiscovery = !fs.existsSync(actualTarget) ||
    (fs.statSync(actualTarget).isDirectory() && !fs.existsSync(path.join(actualTarget, 'index.html')));
  if (needsDiscovery) {
    const searchDir = fs.existsSync(actualTarget) && fs.statSync(actualTarget).isDirectory()
      ? actualTarget
      : (path.dirname(actualTarget) || rootDir);
    let best = null;
    let bestM = -1;
    walkMaxDepth(searchDir, 4, (full, e) => {
      if (!e.isFile()) return;
      if (!/\.html?$/i.test(e.name)) return;
      if (full.includes(path.sep + '.')) return;
      try {
        const m = fs.statSync(full).mtimeMs;
        if (m > bestM) { bestM = m; best = full; }
      } catch {}
    });
    if (best) actualTarget = best;
  }

  const isDir = fs.existsSync(actualTarget) && fs.statSync(actualTarget).isDirectory();
  const baseDir = isDir ? actualTarget : path.dirname(actualTarget);
  const entryName = isDir ? 'index.html' : path.basename(actualTarget);

  if (fs.existsSync(baseDir)) {
    walkMaxDepth(baseDir, 4, (full, e) => {
      const rel = path.relative(baseDir, full);
      if (!rel || rel.startsWith('..')) return;
      const dest = path.join(cachePreviewDir, rel);
      if (e.isDirectory()) fs.mkdirSync(dest, { recursive: true });
      else {
        try {
          if (fs.statSync(full).size < 12_000_000) {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(full, dest);
          }
        } catch {}
      }
    });
  }

  const entryFile = path.join(cachePreviewDir, entryName);
  if (!fs.existsSync(entryFile)) {
    let fileList = '';
    try {
      for (const f of fs.readdirSync(cachePreviewDir)) {
        const isH = /\.(html?|htm)$/i.test(f);
        const isImg = /\.(png|jpe?g|webp|gif|svg)$/i.test(f);
        let size = 'KB';
        try { size = Math.floor(fs.statSync(path.join(cachePreviewDir, f)).size / 1024) + ' KB'; } catch {}
        const right = isH ? `<a href="${f}" style="color:#a1a1aa;text-decoration:none;font-weight:600;">Открыть</a>`
          : isImg ? `<a href="${f}" style="color:#a1a1aa;text-decoration:none;">Изображение</a>`
          : `<span style="color:#71717a;">${size}</span>`;
        fileList += `<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid #27272a;"><span style="font-family:monospace;color:#e4e4e7;">${f}</span>${right}</div>`;
      }
    } catch {}
    fs.writeFileSync(entryFile, `<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <title>OpenCode Web Preview</title>
    <style>
        body { background: #0d0d0f; color: #f4f4f5; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 24px; margin: 0; }
        .card { max-width: 540px; margin: 20px auto; background: #141417; border: 1px solid #27272a; border-radius: 14px; overflow: hidden; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
        .hdr { padding: 16px; border-bottom: 1px solid #27272a; display: flex; align-items: center; gap: 10px; }
        h2 { margin: 0; font-size: 16px; color: #e4e4e7; display: flex; align-items: center; gap: 8px; }
        p { color: #a1a1aa; font-size: 13px; margin: 6px 0 0; }
    </style>
</head>
<body>
    <div class="card">
        <div class="hdr">
            <div>
                <h2>
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#a1a1aa" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 010 20M12 2a15 15 0 000 20"/></svg>
                    Встроенный веб-предпросмотр
                </h2>
                <p>Проект: ${path.basename(target)}</p>
            </div>
        </div>
        <div>
            ${fileList || "<div style='padding:24px;text-align:center;color:#71717a;'>В этой папке пока нет файлов проекта.<br>Создайте <b>index.html</b> или напишите агенту.</div>"}
        </div>
    </div>
</body>
</html>`);
  }
  return '/_preview/' + entryName;
}

module.exports = { prepareWebPreview };
