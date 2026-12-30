const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { download, digest } = require('./download');

const repo = 'lovereplit-bit/liry-code-releases';
const latest = 'https://api.github.com/repos/' + repo + '/releases/latest';

function selectUpdate(release, current, portable) {
  const match = /^build-(\d+)$/.exec(release.tag_name);
  if (!match || release.draft || release.prerelease) throw new Error('Нет стабильного релиза');
  const build = Number(match[1]);
  if (build <= current) return null;
  const type = portable ? 'Portable' : 'Setup';
  const pattern = new RegExp('^LiryCode-' + type + '-(\\d+\\.\\d+\\.\\d+)\\.exe$');
  const asset = release.assets.find(a => pattern.test(a.name));
  if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest) || !(asset.size > 0)) {
    throw new Error('В релизе нет проверяемой сборки ' + type);
  }
  return {
    build, version: asset.name.match(pattern)[1], notes: (release.body || '').slice(0, 3000),
    size: asset.size, sha: asset.digest.slice(7), name: asset.name,
    url: 'https://github.com/' + repo + '/releases/download/' + release.tag_name + '/' + asset.name,
  };
}

// The portable launcher holds its own executable open until Electron exits.
const replacePortable = String.raw`
$ErrorActionPreference = 'Stop'
$target = $env:LIRY_TARGET
$staged = $env:LIRY_STAGED
$backup = $staged + '.old'
Wait-Process -Id $env:LIRY_PID -ErrorAction SilentlyContinue
if ((Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash -ne $env:LIRY_SHA) { exit 1 }
for ($i=0; $i -lt 100; $i++) {
  try { [IO.File]::Replace($staged, $target, $backup); break }
  catch { Start-Sleep -Milliseconds 300 }
}
try {
  Start-Process -FilePath $target
  [IO.File]::Delete($backup)
} catch {
  if ([IO.File]::Exists($backup)) {
    [IO.File]::Replace($backup, $target, $null)
    Start-Process -FilePath $target
  }
}
`;

async function launch(file, portable, sha) {
  let child;
  if (portable) {
    const staged = portable + '.' + process.pid + '.new';
    await fs.copyFile(file, staged, fs.constants.COPYFILE_EXCL);
    const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', replacePortable], {
      detached: true, windowsHide: true, stdio: 'ignore', cwd: path.dirname(portable),
      env: { ...process.env, LIRY_TARGET: portable, LIRY_STAGED: staged, LIRY_PID: String(process.pid), LIRY_SHA: sha },
    });
  } else {
    child = spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' });
  }
  await once(child, 'spawn');
  child.unref();
}

function createUpdates({ build, portable, enabled, folder, emit, request, quit, install = launch }) {
  let state = { phase: 'idle' }, target, file, abort;
  function change(phase, detail = {}) {
    const { version, notes, build: next, size } = target || {};
    state = { phase, version, notes, next, size, ...detail };
    emit('desktop_update', state);
  }
  async function run(action) {
    if (action === 'cancel') abort?.abort();
    if (abort || action === 'status' || action === 'cancel') return state;
    if (!enabled) return { phase: 'unsupported' };
    abort = new AbortController();
    const signal = abort.signal;
    try {
      if (action === 'check') {
        target = null;
        change('checking');
        const res = await request(latest, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]), cache: 'no-store' });
        if (!res.ok) throw new Error('GitHub HTTP ' + res.status);
        target = selectUpdate(await res.json(), build, portable);
        if (!target) change('current');
        else {
          file = path.join(folder, target.build + '-' + target.name);
          change('available');
        }
      } else if (action === 'download' && target) {
        change('downloading', { done: 0 });
        await download({ ...target, file, request, signal, progress: done => change('downloading', { done }) });
        change('ready');
      } else if (action === 'install' && state.phase === 'ready') {
        change('installing');
        if (await digest(file, signal) !== target.sha) throw new Error('Файл обновления изменён');
        await install(file, portable, target.sha);
        quit();
      }
    } catch (e) {
      if (signal.aborted) change(target ? 'available' : 'idle');
      else change('error', { message: e.message });
    } finally { abort = null; }
    return state;
  }
  return run;
}
module.exports = { createUpdates, selectUpdate };
