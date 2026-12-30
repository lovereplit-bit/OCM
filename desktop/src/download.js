const fs = require('node:fs');
const { mkdir, rename, rm, stat } = fs.promises;
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');

async function digest(file, signal) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

async function download({ url, file, sha, size, signal, progress, request = fetch }) {
  const part = file + '.part';
  await mkdir(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && await digest(file, signal) === sha) return;
  let offset = fs.existsSync(part) ? (await stat(part)).size : 0;
  if (size && offset >= size) offset = 0;
  let total = size;
  const headers = offset ? { Range: 'bytes=' + offset + '-' } : {};
  const response = await request(url, { signal, headers });
  if (response.status === 416 && offset) {
    await rm(part);
    return download({ url, file, sha, size, signal, progress, request });
  }
  if (response.status === 200) offset = 0;
  else if (response.status !== 206 || !response.headers.get('content-range')?.startsWith('bytes ' + offset + '-')) {
    throw new Error('Ошибка загрузки HTTP ' + response.status);
  }
  const bytes = Number(response.headers.get('content-length'));
  if (!total && bytes) total = offset + bytes;
  let done = offset, at = 0;
  const counter = new Transform({
    transform(chunk, _, next) {
      done += chunk.length;
      if (total && done > total) return next(new Error('Превышен размер файла'));
      if (Date.now() - at > 450 || done === total) {
        at = Date.now();
        progress?.(done, total);
      }
      next(null, chunk);
    },
  });
  await pipeline(response.body, counter, fs.createWriteStream(part, { flags: offset ? 'a' : 'w' }), { signal });
  if (total && total !== done) throw new Error('Загрузка прервалась, попробуйте ещё раз');
  if (await digest(part, signal) !== sha) {
    await rm(part);
    throw new Error('Контрольная сумма SHA-256 не совпадает. Файл отклонён.');
  }
  signal?.throwIfAborted();
  await rename(part, file);
}

module.exports = { download, digest };
