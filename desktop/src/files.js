const fs = require('fs');
const path = require('path');
const os = require('os');

module.exports = function createFiles({ configHome, dataHome, cache, projects, attachments }) {
  const home = os.homedir();
  const map = [
    ['/root/.config/opencode', path.join(configHome, 'opencode')],
    ['/root/.local/share/opencode', path.join(dataHome, 'opencode')],
    ['/root/.opencode', path.join(configHome, 'opencode')],
    ['/root/.cache/opencode-mob', cache],
    ['/root/projects', projects],
    ['/root/attachments', attachments],
    ['/root', home],
    ['/storage/emulated/0', home],
    ['/sdcard', home],
    ['/tmp', os.tmpdir()],
  ];
  function real(p) {
    const s = String(p || '');
    for (const [from, to] of map) if (s === from || s.startsWith(from + '/')) return path.join(to, s.slice(from.length));
    if (s === '~' || s.startsWith('~/')) return path.join(home, s.slice(1));
    if (!path.isAbsolute(s)) throw new Error('Нужен полный путь: ' + s);
    return path.normalize(s);
  }
  const fail = (e) => ({ ok: false, err: e.message || String(e) });
  const guarded = (f) => f === path.parse(f).root || f === home || f === projects;

  return {
    real,
    async find(dir, query, filesOnly, limit) {
      const root = real(dir);
      const needle = query.toLowerCase().replace(/\\/g, '/');
      const skip = new Set(['.git', '.hg', '.svn', 'node_modules', '.gradle', '.venv', '__pycache__']);
      const queue = [''], matches = [];
      const end = Date.now() + 3000;
      for (let i = 0; i < queue.length && Date.now() < end; i++) {
        const prefix = queue[i];
        let entries;
        try {
          entries = await fs.promises.readdir(path.join(root, prefix), { withFileTypes: true });
        } catch (e) {
          if (!prefix) throw e;
          continue;
        }
        for (const entry of entries) {
          const rel = prefix + entry.name;
          if (entry.isDirectory()) {
            if (skip.has(entry.name)) continue;
            queue.push(rel + '/');
            if (filesOnly) continue;
          } else if (!entry.isFile()) continue;
          if (!rel.toLowerCase().includes(needle)) continue;
          matches.push(rel + (entry.isDirectory() ? '/' : ''));
          if (matches.length >= limit) return matches;
        }
      }
      return matches;
    },
    ls(p) {
      try {
        const dir = real(p);
        const items = fs.readdirSync(dir, { withFileTypes: true }).map((d) => {
          let size = 0, isDir = d.isDirectory();
          try { const st = fs.statSync(path.join(dir, d.name)); size = st.size; isDir = st.isDirectory(); } catch (_) {}
          return { name: d.name, dir: isDir, size };
        }).sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
        return { ok: true, path: p, items };
      } catch (e) { return fail(e); }
    },
    fs(op, p, arg) {
      try {
        const f = real(p);
        if (op === 'mkdir') fs.mkdirSync(f, { recursive: true });
        else if (op === 'create') { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.closeSync(fs.openSync(f, 'a')); }
        else if (op === 'rename') {
          if (guarded(f)) throw new Error('Эту папку переименовать нельзя');
          const dst = /^([\\/]|[A-Za-z]:)/.test(arg) ? real(arg) : path.join(path.dirname(f), arg);
          if (fs.existsSync(dst) && dst.toLowerCase() !== f.toLowerCase()) throw new Error('Такое имя уже занято');
          fs.renameSync(f, dst);
        } else if (op === 'delete') {
          if (guarded(f)) throw new Error('Эту папку удалить нельзя');
          fs.rmSync(f, { recursive: true, force: true });
        } else throw new Error('Unknown operation');
        return { ok: true };
      } catch (e) { return fail(e); }
    },
    readText(p) {
      try {
        const f = real(p), st = fs.statSync(f);
        if (!st.isFile()) return { ok: false, err: 'Not a file' };
        if (st.size > 2000000) return { ok: false, err: 'File is too large' };
        return { ok: true, text: fs.readFileSync(f, 'utf8') };
      } catch (e) { return fail(e); }
    },
    writeText(p, text) {
      try { const f = real(p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(text)); return { ok: true }; }
      catch (e) { return fail(e); }
    },
    importInto(src, dir, kind) {
      const target = real(dir);
      fs.mkdirSync(target, { recursive: true });
      const name = path.basename(src);
      if (kind === 'skill' && /\.md$/i.test(name)) {
        const text = fs.readFileSync(src, 'utf8').replace(/^\uFEFF/, '');
        const slug = name.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '-').replace(/^-+|-+$/g, '') || 'skill';
        const first = text.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find((l) => l && l !== '---') || slug;
        const body = /^---\s*\n[\s\S]*?\bname:/.test(text) ? text : `---\nname: ${slug}\ndescription: ${JSON.stringify(first.slice(0, 200))}\n---\n\n${text}`;
        fs.mkdirSync(path.join(target, slug), { recursive: true });
        fs.writeFileSync(path.join(target, slug, 'SKILL.md'), body);
        return slug;
      }
      const out = kind === 'rules' || kind === 'project' ? 'AGENTS.md' : name;
      const dest = path.join(target, out);
      if (kind === 'project' && fs.existsSync(dest)) fs.copyFileSync(dest, dest + '.bak');
      if (kind === 'rules') {
        const old = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : '';
        fs.writeFileSync(dest, (old ? old.replace(/\s+$/, '') + '\n\n' : '') + fs.readFileSync(src, 'utf8'));
      } else fs.copyFileSync(src, dest);
      return out;
    },
  };
};
