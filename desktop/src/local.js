const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID, randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const os = require('node:os');
const { download } = require('./download');
const { freePort } = require('./core');

const execute = promisify(execFile);
const threads = String(Math.max(1, Math.min(8, os.availableParallelism() - 1)));
const hf = /^(hf|sdhf):([\w-][\w.-]{0,119}\/[\w-][\w.-]{0,119}):([\w-][\w.-]{0,119}\.(?:gguf|safetensors)):([a-f0-9]{64})$/i;

function remote(id, dir) {
  const match = hf.exec(id);
  if (!match || (match[1] === 'hf' && !/\.gguf$/i.test(match[3]))) throw new Error('Неверный формат модели');
  const [, kind, repo, name, sha] = match;
  const file = path.join(dir, sha + path.extname(name));
  return { file, sha, url: 'https://huggingface.co/' + repo + '/resolve/main/' + name,
    alias: path.parse(name).name, image: kind === 'sdhf' };
}

function createLocal({ dir, engines, emit, request }) {
  const bin = (folder, name) => path.join(engines, folder, name + (process.platform === 'win32' ? '.exe' : ''));
  let job, image, drawing, voice;
  const status = (id, state, detail) => emit('local_model', { id, state, ...detail });

  async function importFile(file, kind) {
    const image = kind === 'image';
    if (!(image ? /\.(gguf|safetensors)$/i : /\.gguf$/i).test(file)) throw new Error('Неподходящий файл модели');
    const info = await fs.stat(file);
    if (!info.isFile()) throw new Error('Выберите файл');
    const id = 'disk-' + randomUUID();
    await fs.mkdir(dir, { recursive: true });
    const title = path.parse(file).name;
    await fs.writeFile(path.join(dir, id + '.json'), JSON.stringify({ file, image }));
    return { id, title, kind, mb: Math.ceil(info.size / 1048576) };
  }

  async function resolve(id) {
    if (!/^disk-[a-f0-9-]{36}$/.test(id)) return remote(id, dir);
    const { file, image } = JSON.parse(await fs.readFile(path.join(dir, id + '.json'), 'utf8'));
    await fs.access(file);
    return { file, image, alias: id };
  }

  async function remove(id) {
    if (job?.id === id || image?.id === id) throw new Error('Сначала выключите модель');
    if (/^disk-[a-f0-9-]{36}$/.test(id)) return fs.rm(path.join(dir, id + '.json'), { force: true });
    const { file } = remote(id, dir);
    await fs.rm(file, { force: true });
    await fs.rm(file + '.part', { force: true });
  }

  function stop() {
    job?.controller.abort();
    job?.child?.kill();
    job = null;
    drawing?.abort();
    image = null;
  }

  async function start(id) {
    const previous = job;
    stop();
    if (id === 'stop') return;
    const run = job = { id, controller: new AbortController() };
    const signal = run.controller.signal;
    try {
      await previous?.transfer?.catch(() => {});
      signal.throwIfAborted();
      const model = await resolve(id);
      signal.throwIfAborted();
      status(id, 'loading', { message: 'Проверяю файл модели…' });
      if (model.url) {
        run.transfer = download({ ...model, request, signal, progress: (done, total) =>
          status(id, 'loading', { message: 'Модель', done, total }) });
        await run.transfer;
      }
      signal.throwIfAborted();
      if (model.image) {
        await fs.access(bin('sd', 'sd-cli'));
        image = { ...model, id };
        job = null;
        return status(id, 'image', { alias: model.alias });
      }
      status(id, 'loading', { message: 'Запускаю llama.cpp…' });
      const port = await freePort();
      signal.throwIfAborted();
      const key = randomBytes(32).toString('hex');
      const base = 'http://127.0.0.1:' + port;
      const child = run.child = spawn(bin('llama', 'llama-server'), [
        '-m', model.file, '--host', '127.0.0.1', '--port', String(port), '--alias', model.alias,
        '--api-key', key, '-c', '16384', '-t', threads, '-np', '1', '--jinja', '--no-webui',
      ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let log = '';
      child.stderr.on('data', chunk => { log = (log + chunk).slice(-600); });
      const fail = message => {
        if (job !== run) return;
        stop();
        status(id, 'error', { message });
      };
      child.once('error', e => fail(e.message));
      child.once('exit', code => fail('llama.cpp завершил работу (' + code + '). ' + log.slice(-240)));
      for (let i = 0; i < 360; i++) {
        await delay(500, undefined, { signal });
        const res = await fetch(base + '/health', {
          headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(1500),
        }).catch(() => null);
        if (signal.aborted) return;
        if (res?.ok) return status(id, 'ready', { key, alias: model.alias, baseURL: base + '/v1' });
      }
      fail('Модель не запустилась за три минуты');
    } catch (e) {
      if (job !== run) return;
      stop();
      status(id, 'error', { message: e.message });
    }
  }

  async function render(alias, prompt) {
    if (!image || image.alias !== alias) throw new Error('Сначала запустите модель изображений');
    if (drawing) throw new Error('Дождитесь предыдущей картинки');
    if (!prompt.trim() || prompt.length > 4000) throw new Error('Введите описание до 4000 символов');
    const file = path.join(dir, randomUUID() + '.png');
    drawing = new AbortController();
    try {
      await execute(bin('sd', 'sd-cli'), ['-m', image.file, '-p', prompt, '-W', '512', '-H', '512',
        '--steps', '12', '-t', threads, '-o', file], { windowsHide: true, signal: drawing.signal, timeout: 900000 });
      return 'data:image/png;base64,' + (await fs.readFile(file)).toString('base64');
    } finally {
      drawing = null;
      await fs.rm(file, { force: true });
    }
  }

  async function transcribe(samples, lang) {
    if (!(samples instanceof Int16Array) || samples.length > 16000 * 31) throw new Error('Неверная запись');
    const controller = new AbortController();
    voice?.abort();
    voice = controller;
    const header = Buffer.alloc(44);
    header.write('RIFF');
    header.writeUInt32LE(36 + samples.byteLength, 4);
    header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(16000, 24);
    header.writeUInt32LE(32000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(samples.byteLength, 40);
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, randomUUID() + '.wav');
    try {
      await fs.writeFile(file, Buffer.concat([header, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]));
      const { stdout } = await execute(bin('whisper', 'whisper-cli'), [
        '-m', path.join(engines, 'voice.bin'), '-l', lang.startsWith('en') ? 'en' : 'ru',
        '-t', threads, '-nt', '-np', '-f', file,
      ], { windowsHide: true, signal: controller.signal, timeout: 60000 });
      return stdout.trim();
    } finally {
      if (voice === controller) voice = null;
      await fs.rm(file, { force: true });
    }
  }
  return { start, stop, importFile, remove, render, transcribe, cancelVoice: () => voice?.abort() };
}

module.exports = { createLocal, remote };
