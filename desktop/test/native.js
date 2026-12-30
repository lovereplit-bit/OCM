const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { createUpdates, selectUpdate } = require('../src/updates');
const { download } = require('../src/download');
const { createLocal, remote } = require('../src/local');

const payload = 'test file';
const sha = createHash('sha256').update(payload).digest('hex');
const release = {
  tag_name: 'build-161', body: 'Release notes',
  assets: ['Portable', 'Setup'].map(kind => ({
    name: 'LiryCode-' + kind + '-2.5.3.exe', size: payload.length, digest: 'sha256:' + sha,
  })),
};
async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'liry-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('stable build selection with the same version and no downgrade', () => {
  assert.equal(selectUpdate(release, 160, true).name, 'LiryCode-Portable-2.5.3.exe');
  assert.equal(selectUpdate(release, 160, false).name, 'LiryCode-Setup-2.5.3.exe');
  for (const n of [161, 162]) assert.equal(selectUpdate(release, n), null);
  for (const changes of [{ prerelease: true }, { draft: true }, { assets: [] }, { tag_name: 'beta-200' }]) {
    assert.throws(() => selectUpdate({ ...release, ...changes }, 160));
  }
});

test('check, download, verify again, explicitly install and exit', async t => {
  const folder = await temp(t);
  const calls = [];
  const run = createUpdates({
    build: 160, enabled: true, folder, emit() {},
    request: async url => url.endsWith('/latest') ? Response.json(release) : new Response(payload),
    install: file => calls.push(path.basename(file)), quit: () => calls.push('quit'),
  });
  assert.equal((await run('check')).phase, 'available');
  assert.equal((await run('download')).phase, 'ready');
  assert.deepEqual(calls, []);
  const file = '161-LiryCode-Setup-2.5.3.exe';
  await fs.writeFile(path.join(folder, file), 'wrong');
  assert.equal((await run('install')).phase, 'error');
  assert.deepEqual(calls, []);
  await run('download');
  await run('install');
  assert.deepEqual(calls, [file, 'quit']);
});

test('resume partial files and reject corrupted downloads', async t => {
  const file = path.join(await temp(t), 'model.gguf');
  await fs.writeFile(file + '.part', 'test');
  const request = async (_, { headers }) => {
    assert.equal(headers.Range, 'bytes=4-');
    return new Response(' file', { status: 206, headers: { 'content-range': 'bytes 4-8/9' } });
  };
  await download({ file, sha, request });
  assert.equal(await fs.readFile(file, 'utf8'), payload);
  await assert.rejects(download({ file, sha: '0'.repeat(64), request: async () => new Response('bad') }), /SHA-256/);
  assert.equal(await fs.readFile(file, 'utf8'), payload);
});

test('imports keep originals and only use valid model file names', async t => {
  const dir = await temp(t);
  const local = createLocal({ dir });
  const file = path.join(dir, 'модель с пробелами.gguf');
  await fs.writeFile(file, payload);
  const model = await local.importFile(file, 'text');
  await local.remove(model.id);
  assert.equal(await fs.readFile(file, 'utf8'), payload);
  assert.throws(() => remote('hf:../dir:a.gguf:' + sha, dir));
  assert.equal(remote('hf:user/model:a.gguf:' + sha, dir).alias, 'a');
});
