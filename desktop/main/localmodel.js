// Порт local-model.sh на Windows: GGUF с проверкой sha256 и прогрессом,
// движок llama.cpp (llama-b13559-bin-win-cpu-x64.zip из релизов llama.cpp),
// llama-server на 127.0.0.1:18592. sd-cli для картинок собирается в CI и
// выкладывается ассетом релиза — качается по требованию, как движок.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const HF = 'https://huggingface.co';
const LLAMA_RELEASE = 'b13559';
const LLAMA_ZIP = 'llama-b13559-bin-win-cpu-x64.zip';
const SD_COMMIT = 'f5917dd27b6297f65683d1d8aaabf1990dc21e60';
const SD_ASSET = 'liry-sd-cli-win-x64.zip';

const BUILTIN = {
  coder: {
    gguf: 'coder.gguf',
    url: HF + '/Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF/resolve/ebb2015119c907b064c512bf053e945850b5875f/qwen2.5-coder-0.5b-instruct-q4_k_m.gguf',
    sha256: '1d9614638d18024d0fbb36575a15f1302a3adf044df10345688ec4f6e1c4ff32',
  },
  qwen: {
    gguf: 'qwen.gguf',
    url: HF + '/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/91cad51170dc346986eccefdc2dd33a9da36ead9/qwen2.5-1.5b-instruct-q4_k_m.gguf',
    sha256: '6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e',
  },
  sd: {
    gguf: 'sd.gguf',
    url: HF + '/second-state/stable-diffusion-v1-5-GGUF/resolve/031b5f5df991f511b3f5fa8fed6d99048ababb69/stable-diffusion-v1-5-pruned-emaonly-Q4_0.gguf',
    sha256: 'b8944e9fe0b69b36ae1b5bb0185b3a7b8ef14347fe0fa9af6c64c4829022261f',
  },
};

class LocalModel extends EventEmitter {
  constructor(paths, getUid, releasesRepo) {
    super();
    this.paths = paths;
    this.getUid = getUid;
    this.releasesRepo = releasesRepo || 'lovereplit-bit/liry-code-releases';
    this.proc = null;
    this.generation = 0;
    this.aborted = false;
  }

  modelsDir() { return path.join(this.paths.home(this.getUid()), '.liry', 'models'); }

  stop() {
    this.generation++;
    const p = this.proc;
    this.proc = null;
    if (p) { try { p.kill(); } catch {} try { require('child_process').spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }); } catch {} }
  }

  emit2(o) { this.emit('local_model', o); }

  /** Скачивает файл с докачкой, SHA-256 и PROGRESS-событиями (порт fetch()). */
  async fetchFile(dstName, url, sha256, label) {
    const dir = this.modelsDir();
    fs.mkdirSync(dir, { recursive: true });
    const dst = path.join(dir, dstName);
    if (fs.existsSync(dst) && (!sha256 || await sha256Of(dst) === sha256)) return dst;
    const part = dst + '.part';
    let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    const total = await contentLength(url);
    const gen = this.generation;
    if (this.aborted) throw new Error('загрузка отменена');
    await new Promise((resolve, reject) => {
      fetch(url, { redirect: 'follow' }).then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const out = fs.createWriteStream(part, { flags: have > 0 ? 'a' : 'w' });
        const reader = r.body.getReader();
        let got = 0;
        let lastEmit = 0;
        const pump = async () => {
          for (;;) {
            if (gen !== this.generation) { reject(new Error('загрузка отменена')); return; }
            const { done, value } = await reader.read();
            if (done) break;
            out.write(Buffer.from(value));
            got += value.length;
            const now = Date.now();
            if (now - lastEmit > 1000) {
              lastEmit = now;
              this.emit2({ state: 'loading', message: label, done: have + got, total: total > 0 ? total : 0 });
            }
          }
          out.end(() => resolve());
        };
        pump().catch(reject);
      }).catch(reject);
    });
    this.emit2({ state: 'loading', message: 'Проверяю файл', done: -1, total: 0 });
    const sum = await sha256Of(part);
    if (sha256 && sum !== sha256) {
      fs.rmSync(part, { force: true });
      throw new Error('Файл повреждён при загрузке, попробуйте ещё раз.');
    }
    fs.renameSync(part, dst);
    return dst;
  }

  /** Движок llama.cpp: качается в models dir и распаковывается (порт fetch llama-*.tar.gz). */
  async ensureLlamaEngine() {
    const dir = this.modelsDir();
    const marker = path.join(dir, 'llama-' + LLAMA_RELEASE, '.ok');
    if (fs.existsSync(marker)) return path.join(dir, 'llama-' + LLAMA_RELEASE);
    const zip = path.join(dir, LLAMA_ZIP);
    fs.mkdirSync(dir, { recursive: true });
    this.emit2({ state: 'loading', message: 'Движок', done: -1, total: 0 });
    if (!fs.existsSync(zip)) {
      await this.fetchFile(LLAMA_ZIP,
        'https://github.com/ggml-org/llama.cpp/releases/download/' + LLAMA_RELEASE + '/' + LLAMA_ZIP, null, 'Движок');
    }
    unzip(zip, path.join(dir, 'llama-' + LLAMA_RELEASE));
    fs.writeFileSync(marker, 'ok');
    // файлы лежат в подпапке вида llama-bXXXX-bin-win-cpu-x64/
    const inner = path.join(dir, 'llama-' + LLAMA_RELEASE);
    const sub = fs.readdirSync(inner).find((f) => fs.statSync(path.join(inner, f)).isDirectory());
    return sub ? path.join(inner, sub) : inner;
  }

  /** sd-cli из релизов проекта (собран в CI). */
  async ensureSd() {
    const dir = this.modelsDir();
    const marker = path.join(dir, 'sd-cli', '.ok');
    if (fs.existsSync(marker)) return path.join(dir, 'sd-cli');
    const assets = await listReleaseAssets(this.releasesRepo);
    const a = assets.find((x) => x.name === SD_ASSET);
    if (!a) throw new Error('Сборка генератора картинок ещё не выложена в релизы');
    const zip = path.join(dir, SD_ASSET);
    await this.fetchFile(SD_ASSET, a.browser_download_url, null, 'Генератор картинок');
    unzip(zip, path.join(dir, 'sd-cli'));
    fs.writeFileSync(marker, 'ok');
    return path.join(dir, 'sd-cli');
  }

  /**
   * Запускает модель. Отдаёт те же события, что Kotlin: state loading (message,
   * done, total) / ready (key) / error. key — эфемерный ключ API llama-server.
   */
  async run(id, kind, extra) {
    this.stop();
    this.aborted = false;
    const gen = ++this.generation;
    const key = crypto.randomUUID();
    const report = (state, message = '', done = -1, total = 0) => {
      if (gen !== this.generation) return;
      const ev = { id, state, message };
      if (done >= 0) { ev.done = done; ev.total = total; }
      if (state === 'ready') ev.key = key;
      this.emit2(ev);
    };
    try {
      let ggufName;
      if (kind === 'coder' || kind === 'qwen') {
        const b = BUILTIN[kind];
        const f = await this.fetchFile(b.gguf, b.url, b.sha256, 'Модель');
        ggufName = f;
      } else if (kind === 'sd') {
        const b = BUILTIN.sd;
        await this.fetchFile(b.gguf, b.url, b.sha256, 'Модель');
        await this.ensureSd();
        report('image');
        return;
      } else if (kind === 'hf' || kind === 'sdhf') {
        // extra: [repo, file, sha256] — уже проверены вызывающей стороной
        const [repo, file, sum] = extra;
        const name = sum.slice(0, 12) + '-' + file;
        const f = await this.fetchFile(name, HF + '/' + repo + '/resolve/main/' + file, sum, 'Модель');
        if (kind === 'sdhf') {
          try { fs.symlinkSync(f, path.join(this.modelsDir(), 'sd.gguf'), 'file'); } catch { fs.copyFileSync(f, path.join(this.modelsDir(), 'sd.gguf')); }
          await this.ensureSd();
          report('image');
          return;
        }
        ggufName = f;
      } else {
        return;
      }
      const engineDir = await this.ensureLlamaEngine();
      report('loading', 'Запускаю модель');
      const exe = path.join(engineDir, 'llama-server.exe');
      if (!fs.existsSync(exe)) throw new Error('llama-server.exe не найден в ' + engineDir);
      const child = require('child_process').spawn(exe, [
        '-m', ggufName, '--host', '127.0.0.1', '--port', '18592',
        '--alias', kind === 'hf' ? path.basename(ggufName, '.gguf') : kind,
        '--api-key', key, '-c', '16384', '-np', '1', '--jinja',
      ], { cwd: engineDir, windowsHide: true, stdio: 'ignore' });
      this.proc = child;
      const port = 'http://127.0.0.1:18592/health';
      for (let i = 0; i < 180; i++) {
        if (gen !== this.generation) return;
        if (child.exitCode !== null) throw new Error('llama-server завершился с кодом ' + child.exitCode);
        try {
          const r = await fetch(port, { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(2000) });
          if (r.ok) {
            report('ready');
            await new Promise((resolve) => child.once('exit', resolve));
            return;
          }
        } catch {}
        await new Promise((res) => setTimeout(res, 1000));
      }
      throw new Error('Не удалось запустить локальную модель за три минуты.');
    } catch (e) {
      report('error', e.message || String(e));
    }
  }
}

async function sha256Of(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

async function contentLength(url) {
  try {
    const r = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(20000) });
    return parseInt(r.headers.get('content-length') || '0', 10);
  } catch { return 0; }
}

function unzip(zip, dest) {
  fs.mkdirSync(dest, { recursive: true });
  // tar.exe на Windows распаковывает и zip
  const { execFileSync } = require('child_process');
  execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'),
    ['-xf', zip, '-C', dest], { windowsHide: true, timeout: 300000 });
}

async function listReleaseAssets(repo) {
  const r = await fetch('https://api.github.com/repos/' + repo + '/releases?per_page=20', {
    headers: { 'User-Agent': 'Liry-Code', Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) return [];
  const arr = await r.json();
  for (const rel of arr) {
    const a = (rel.assets || []).find((x) => x.name === SD_ASSET);
    if (a) return [a];
  }
  return [];
}

module.exports = { LocalModel, BUILTIN, LLAMA_RELEASE, SD_ASSET };
