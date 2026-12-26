// Порт Updater.kt: два уровня обновлений. Артефакты ПК публикуются в тот же
// публичный релизный репозиторий, что и APK (build.yml: lovereplit-bit/liry-code-releases).
// Имена ПК-файлов Liry-Code-PC-<ver>-<run>.exe не пересекаются с андроид-регэкспом.
'use strict';

const OTA_REPO = 'lovereplit-bit/liry-code-releases';
const CORE_REPO = 'anomalyco/opencode';

function ghHeaders() {
  return {
    'User-Agent': 'Liry-Code',
    Accept: 'application/vnd.github+json',
  };
}

async function getText(url, timeoutMs = 30000) {
  const r = await fetch(url, { headers: ghHeaders(), signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

async function latestApp() {
  const j = JSON.parse(await getText(`https://api.github.com/repos/${OTA_REPO}/releases/latest`));
  const re = /^Liry-Code-PC-([\d.]+)-(\d+)\.(exe|zip)$/;
  for (const a of j.assets || []) {
    const m = re.exec(a.name);
    if (m) return { name: m[1], code: parseInt(m[2], 10), url: a.browser_download_url, file: a.name };
  }
  return null;
}

/** Свежий стабильный релиз только линии 1.x: v2 никогда не подхватится. */
async function latestCore() {
  const arr = JSON.parse(await getText(`https://api.github.com/repos/${CORE_REPO}/releases?per_page=100`));
  for (const r of arr) {
    if (!r.prerelease && !r.draft && String(r.tag_name).startsWith('v1.')) return r.tag_name;
  }
  return null;
}

async function fetchTo(url, dst, progress) {
  const r = await fetch(url, { headers: ghHeaders(), redirect: 'follow' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const total = parseInt(r.headers.get('content-length') || '0', 10) || 1;
  const out = require('fs').createWriteStream(dst);
  let done = 0;
  let last = -1;
  const reader = r.body.getReader();
  for (;;) {
    const { done: rd, value } = await reader.read();
    if (rd) break;
    out.write(Buffer.from(value));
    done += value.length;
    const pct = Math.min(100, Math.round((done * 100) / total));
    if (pct !== last) { last = pct; progress && progress(pct); }
  }
  await new Promise((res, rej) => { out.on('finish', res); out.on('error', rej); });
}

module.exports = { OTA_REPO, CORE_REPO, latestApp, latestCore, fetchTo };
