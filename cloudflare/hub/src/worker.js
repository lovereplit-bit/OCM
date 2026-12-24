/**
 * Liry Code Hub — один бесплатный Cloudflare Worker:
 *   • общий API (ключи админа, ротация, квоты, проверки моделей раз в 5 минут);
 *   • лента новостей.
 * Состояние лежит в Durable Objects, KV не нужен. Инструкция: ../README.md
 */
import { Pool, News } from './objects.js';
import { PROVIDERS, isProvider, upstream, cleanBase, parseModelList } from './providers.js';
import { classify } from './pool.js';

export { Pool, News };

const CORS = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400'
};
const json = (o, s = 200, extra = {}) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', ...extra } });

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}
const bearer = req => (/^Bearer (.+)$/.exec(req.headers.get('Authorization') || '') || [])[1] || '';
const isAdmin = (req, env) => !!env.ADMIN_TOKEN && safeEqual(bearer(req), env.ADMIN_TOKEN);
const userToken = req => { const t = bearer(req); return /^u_[A-Za-z0-9_-]{16,64}$/.test(t) ? t : ''; };

const call = (env, name, body) => env[name].get(env[name].idFromName('main')).fetch('https://do/', { method: 'POST', body: JSON.stringify(body) }).then(r => r.json().then(j => ({ status: r.status, ...j })));
export const pool = (env, body) => call(env, 'POOL', body);

/* ---------- обращение к провайдеру ---------- */
const OPTIONAL = ['stream_options', 'parallel_tool_calls', 'max_completion_tokens', 'reasoning_effort', 'store', 'user', 'metadata'];
function buildBody(src, model, minimal) {
  const out = { model, messages: src.messages };
  for (const k of ['stream', 'temperature', 'top_p', 'tools', 'tool_choice', 'stop', 'frequency_penalty', 'presence_penalty', 'response_format', 'seed']) if (src[k] !== undefined) out[k] = src[k];
  out.max_tokens = Math.min(Number(src.max_tokens ?? src.max_completion_tokens) || 4096, 8192);
  if (!minimal && src.stream_options) out.stream_options = src.stream_options;
  return out;
}
async function fetchUpstream(key, path, init = {}, ms = 120000) {
  const u = upstream(key, path);
  try {
    // redirect: 'error' в Workers с compatibility_date раньше 2026-12-22 бросает TypeError
    // сразу при создании запроса, и ни один запрос к провайдеру не уходит. Поэтому manual
    // и сами считаем редирект сетевой ошибкой, чтобы ключ не ушёл на чужой адрес.
    const r = await fetch(u.url, { ...init, method: init.method || 'POST', headers: u.headers, redirect: 'manual', signal: AbortSignal.timeout(ms) });
    if (r.status >= 300 && r.status < 400) return { network: true, error: 'redirect ' + r.status };
    return { response: r };
  } catch (e) { return { network: true, error: String(e) }; }
}
async function toResult(up) {
  if (up.network) return { network: true };
  const r = up.response;
  return { status: r.status, retryAfter: r.headers.get('retry-after'), body: r.ok ? '' : await r.clone().text().catch(() => '') };
}

/** Проверка ключа: список моделей, при неудаче — крошечный запрос. */
export async function pingKey(key, model) {
  const t0 = Date.now();
  const up = await fetchUpstream(key, '/models', { method: 'GET' }, 15000);
  let res = await toResult(up);
  if (res.status !== 200 && model) {
    const c = await fetchUpstream(key, '/chat/completions', { body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 8 }) }, 20000);
    res = await toResult(c);
    if (res.status === 200) return { ok: true, ms: Date.now() - t0, status: 200, via: 'chat', cls: classify(res, key.provider, Date.now()) };
  }
  const cls = classify(res, key.provider, Date.now());
  let models = [];
  if (res.status === 200) models = parseModelList(key.provider, await up.response.json().catch(() => null));
  return { ok: res.status === 200, ms: Date.now() - t0, status: res.status || 0, via: 'models', cls, models, error: res.network ? 'нет связи с сервером' : undefined };
}

/** Обычный запрос пользователя: до 4 попыток на разных ключах. */
async function chat(req, env, user) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.model !== 'string' || !Array.isArray(body.messages)) return json({ error: 'invalid_request' }, 400);
  const r = await pool(env, { op: 'resolve', model: body.model });
  if (!r.model) return json({ error: 'model_unavailable', message: 'Модель сейчас недоступна' }, 404);
  const m = r.model, tried = [];
  let last = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const l = await pool(env, { op: 'lease', group: m.group, exclude: tried, user, skipLimit: attempt > 0 });
    if (l.error === 'rate') return json({ error: 'rate_limited', message: 'Слишком много запросов, подождите' }, 429, { 'Retry-After': String(l.retry || 30) });
    if (!l.key) break;
    tried.push(l.key.id);
    let up = await fetchUpstream(l.key, '/chat/completions', { body: JSON.stringify(buildBody(body, m.model, false)) });
    let res = await toResult(up);
    if (res.status === 400 || res.status === 422) {      // лишний параметр: пробуем в минимальном виде
      const again = await fetchUpstream(l.key, '/chat/completions', { body: JSON.stringify(buildBody(body, m.model, true)) });
      const r2 = await toResult(again);
      if (r2.status !== 400 && r2.status !== 422) { up = again; res = r2; }
    }
    const cls = classify(res, l.key.provider, Date.now());
    await pool(env, { op: 'report', keyId: l.key.id, cls, model: cls.kind === 'ok' ? m.id : undefined });
    if (cls.kind === 'ok') {
      const h = up.response.headers;
      return new Response(up.response.body, { headers: { ...CORS, 'Content-Type': h.get('content-type') || 'application/json', 'Cache-Control': 'no-store' } });
    }
    if (cls.kind === 'client') return json({ error: 'upstream_rejected', status: res.status, message: String(res.body).slice(0, 400) }, res.status || 400);
    last = cls;
  }
  return json({ error: 'no_capacity', message: 'Все ключи этого провайдера сейчас заняты или на паузе', last: last?.kind }, 503, { 'Retry-After': '30' });
}

/** Проверка одной модели тестовым запросом (до 3 ключей). Возвращает true / false / null (неясно). */
async function probeModel(env, id) {
  const r = await pool(env, { op: 'resolve', model: id, probe: true });
  const m = r.model; if (!m) return null;
  const tried = [];
  for (let i = 0; i < 3; i++) {
    const l = await pool(env, { op: 'lease', group: m.group, exclude: tried, user: 'probe', skipLimit: true });
    if (!l.key) return null;
    tried.push(l.key.id);
    const up = await fetchUpstream(l.key, '/chat/completions', { body: JSON.stringify({ model: m.model, messages: [{ role: 'user', content: 'Reply with OK' }], max_tokens: 16 }) }, 25000);
    const res = await toResult(up);
    const cls = classify(res, l.key.provider, Date.now());
    let ok = false;
    if (cls.kind === 'ok') { const j = await up.response.json().catch(() => null); ok = !!j?.choices?.[0]; }
    await pool(env, { op: 'report', keyId: l.key.id, cls: ok || cls.kind !== 'ok' ? cls : { kind: 'transient', reason: 'empty' } });
    if (ok) return true;
    if (cls.kind === 'client' || cls.kind === 'transient' || cls.kind === 'ok') return false;   // проблема модели, а не ключа
  }
  return null;
}
export async function runProbes(env, limit = 35) {          // 50 подзапросов на вызов — лимит бесплатного плана
  await pool(env, { op: 'refresh' });
  const { need } = await pool(env, { op: 'needModels' });   // ключи из секретов без списка моделей
  for (const key of need || []) {
    const r = await pingKey(key, null);
    if (r.ok && r.models.length) await pool(env, { op: 'addModels', provider: key.provider, base: key.base, models: r.models });
  }
  const { models } = await pool(env, { op: 'due', limit });
  let done = 0;
  for (const id of models) {
    const ok = await probeModel(env, id);
    if (ok !== null) { await pool(env, { op: 'probeDone', id, ok }); done++; }
  }
  return { due: models.length, checked: done };
}

/* ---------- лента ---------- */
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const dataUri = (v, max) => (typeof v === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(v) && v.length <= max ? v : '');
const news = (env, body) => env.NEWS.get(env.NEWS.idFromName('main')).fetch('https://do/', { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());

async function newsRoute(req, env, parts) {
  const id = parts[1] && /^[a-zA-Z0-9_-]{1,40}$/.test(parts[1]) ? parts[1] : '';
  if (req.method === 'GET') return json(await news(env, { op: 'list' }), 200, { 'Cache-Control': 'public, max-age=30' });
  if (!isAdmin(req, env)) return json({ error: 'forbidden' }, 403);
  if (req.method === 'PUT') {
    if (!id) return json({ error: 'bad_id' }, 400);
    const b = await req.json().catch(() => null); if (!b) return json({ error: 'bad_json' }, 400);
    const post = { id, ts: Number.isFinite(b.ts) ? b.ts : Date.now(), edited: b.edited ? Date.now() : 0, title: str(b.title, 120), text: str(b.text, 6000), img: dataUri(b.img, 900000),
      author: { name: str(b.author && b.author.name, 40) || 'Liry', avatar: dataUri(b.author && b.author.avatar, 80000) } };
    if (!post.title && !post.text) return json({ error: 'empty' }, 400);
    return json(await news(env, { op: 'put', post }));
  }
  if (req.method === 'DELETE') { if (!id) return json({ error: 'bad_id' }, 400); return json(await news(env, { op: 'del', id })); }
  return json({ error: 'method_not_allowed' }, 405);
}

/* ---------- администрирование ---------- */
async function adminRoute(req, env, parts) {
  const act = parts[1], body = req.method === 'GET' ? {} : await req.json().catch(() => ({}));
  if (act === 'state' && req.method === 'GET') return json({ providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, { name: v.name, models: v.models, keyHint: v.keyHint || '', custom: !!v.custom }])), ...(await pool(env, { op: 'state' })) });
  if (act === 'keys' && req.method === 'POST') { const r = await pool(env, { op: 'addKeys', ...body }); return json(r, r.error ? 400 : 200); }
  if (act === 'keys' && req.method === 'DELETE') return json(await pool(env, { op: 'delKey', id: parts[2] }));
  if (act === 'keys' && parts[3] === 'reset') return json(await pool(env, { op: 'resetKey', id: parts[2] }));
  if (act === 'keys' && parts[3] === 'test') {
    const { key } = await pool(env, { op: 'keyInfo', id: parts[2] }); if (!key) return json({ error: 'nokey' }, 404);
    const first = PROVIDERS[key.provider]?.models?.[0];
    const r = await pingKey(key, first);
    if (r.cls.kind === 'ok') await pool(env, { op: 'resetKey', id: key.id }); else if (r.cls.kind !== 'client') await pool(env, { op: 'report', keyId: key.id, cls: r.cls });
    return json({ ok: r.ok, ms: r.ms, status: r.status, kind: r.cls.kind, reason: r.cls.reason || '', error: r.error, models: (r.models || []).length });
  }
  if (act === 'discover' && req.method === 'POST') {
    if (!isProvider(body.provider)) return json({ error: 'provider' }, 400);
    const { key } = await pool(env, { op: 'firstKey', provider: body.provider, base: body.base }); if (!key) return json({ error: 'nokey', message: 'Сначала добавьте ключ' }, 404);
    const r = await pingKey(key, null);
    return json({ ok: r.ok, models: r.models?.length ? r.models : PROVIDERS[body.provider].models, fallback: !r.models?.length, status: r.status });
  }
  if (act === 'models' && req.method === 'PUT') return json(await pool(env, { op: 'setModels', models: body.models }));
  if (act === 'settings' && req.method === 'PUT') return json(await pool(env, { op: 'settings', probeMinutes: body.probeMinutes }));
  if (act === 'probe' && req.method === 'POST') return json(await runProbes(env));
  if (act === 'ping' && req.method === 'POST') {        // «прозвон» своего API до сохранения
    const base = cleanBase(body.base); if (!base) return json({ ok: false, error: 'Нужен адрес https://…' }, 400);
    if (typeof body.key !== 'string' || !body.key.trim()) return json({ ok: false, error: 'Нужен ключ' }, 400);
    const r = await pingKey({ provider: 'custom', base, secret: body.key.trim() }, typeof body.model === 'string' ? body.model : '');
    return json({ ok: r.ok, ms: r.ms, status: r.status, kind: r.cls.kind, error: r.error, models: r.models || [] });
  }
  return json({ error: 'not_found' }, 404);
}

export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(runProbes(env)); },
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(req.url), parts = url.pathname.split('/').filter(Boolean);
    try {
      if (parts[0] === 'health') return json({ ok: true });
      if (parts[0] === 'news') return await newsRoute(req, env, parts);
      if (parts[0] === 'admin') return isAdmin(req, env) ? await adminRoute(req, env, parts) : json({ error: 'forbidden' }, 403);
      if (parts[0] === 'v1') {
        const admin = isAdmin(req, env), user = admin ? 'admin' : userToken(req);
        if (!user) return json({ error: 'unauthorized' }, 401);
        if (parts[1] === 'models' && req.method === 'GET') {
          const st = await pool(env, { op: 'state' });
          return json({ object: 'list', data: st.models.filter(m => m.available && m.enabled).map(m => ({ id: m.id, object: 'model', name: m.name, provider: m.provider })) }, 200, { 'Cache-Control': 'public, max-age=60' });
        }
        if (parts[1] === 'chat' && parts[2] === 'completions' && req.method === 'POST') return await chat(req, env, user);
      }
      return json({ error: 'not_found' }, 404);
    } catch (e) { return json({ error: 'internal', message: String(e && e.message || e).slice(0, 200) }, 500); }
  }
};
