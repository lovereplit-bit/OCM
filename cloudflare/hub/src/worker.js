/**
 * Liry Code Hub — один бесплатный Cloudflare Worker:
 *   • общий API (ключи админа, ротация, квоты, проверка своих API раз в 5 минут);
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
/** headersOnly: таймаут только до начала ответа, чтобы длинный поток не обрывался на середине. */
async function fetchUpstream(key, path, init = {}, ms = 120000, headersOnly = false) {
  const u = upstream(key, path), ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(u.url, { ...init, method: init.method || 'POST', headers: u.headers, redirect: 'manual', signal: ac.signal });
    // 'error' в Workers с compatibility_date раньше 2026-12-22 бросает TypeError, поэтому редирект проверяем сами
    if (r.status >= 300 && r.status < 400) { clearTimeout(timer); return { network: true, error: 'redirect ' + r.status }; }
    if (headersOnly && r.ok) clearTimeout(timer);
    return { response: r, done: () => clearTimeout(timer) };
  } catch (e) { clearTimeout(timer); return { network: true, error: String(e) }; }
}
async function toResult(up) {
  if (up.network) return { network: true };
  const r = up.response;
  const body = r.ok ? '' : await r.clone().text().catch(() => '');
  if (!r.ok) up.done();
  return { status: r.status, retryAfter: r.headers.get('retry-after'), body };
}

/* ---------- честная причина отказа ---------- */
const span = ms => ms < 90e3 ? Math.max(1, Math.ceil(ms / 1000)) + ' сек' : ms < 90 * 60e3 ? Math.ceil(ms / 60e3) + ' мин' : Math.ceil(ms / 3600e3) + ' ч';
/** Текст ошибки провайдера без ключей и длинных токенов. */
function upstreamNote(res) {
  if (!res) return '';
  if (res.network) return 'нет связи с провайдером';
  let t = String(res.body || '');
  try { const j = JSON.parse(t); t = (Array.isArray(j) ? j[0] : j)?.error?.message || j.message || j.detail || t; } catch {}
  t = String(t).replace(/(sk|gsk|key|csk|nvapi|AIza)[-_A-Za-z0-9]{8,}/g, '•••').replace(/[A-Za-z0-9_-]{32,}/g, '•••').replace(/\s+/g, ' ').trim().slice(0, 160);
  return 'HTTP ' + res.status + (t ? ': ' + t : '');
}
/** Постоянные причины отдаём кодом, который приложение не повторяет по кругу; временные — 429/503. */
function refusal(why, res) {
  const wait = why?.until ? Math.max(1000, why.until - Date.now()) : 30e3;
  const [status, text] = {
    no_keys: [403, 'У этого провайдера не добавлено ни одного ключа'],
    auth: [403, 'Провайдер не принял ключ для этой модели. Проверьте ключ в «Общем API» или выберите другую модель'],
    quota: [403, 'Квота этой модели исчерпана, вернётся через ' + span(wait) + '. Выберите другую модель'],
    rate: [429, 'Лимит запросов к модели, повторите через ' + span(wait)],
    down: [503, 'Провайдер этой модели сейчас не отвечает']
  }[why?.code || 'down'];
  const note = upstreamNote(res);
  return json({ error: { code: why?.code || 'down', message: text + (note ? ' (' + note + ')' : '') }, message: text }, status,
    status === 403 ? {} : { 'Retry-After': String(Math.min(600, Math.ceil(wait / 1000))) });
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
  if (!r.model) return r.why ? refusal(r.why) : json({ error: { code: 'model_unavailable', message: 'Эту модель администратор выключил или убрал' } }, 404);
  const m = r.model, tried = [];
  let last = null, why = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const l = await pool(env, { op: 'lease', group: m.group, model: m.model, exclude: tried, user, skipLimit: attempt > 0 });
    if (l.error === 'rate') return json({ error: { code: 'user_rate', message: 'Слишком много запросов, подождите' } }, 429, { 'Retry-After': String(l.retry || 30) });
    if (!l.key) { why = l.why; break; }
    tried.push(l.key.id);
    let up = await fetchUpstream(l.key, '/chat/completions', { body: JSON.stringify(buildBody(body, m.model, false)) }, 120000, true);
    let res = await toResult(up);
    if (res.status === 400 || res.status === 422) {      // лишний параметр: пробуем в минимальном виде
      const again = await fetchUpstream(l.key, '/chat/completions', { body: JSON.stringify(buildBody(body, m.model, true)) }, 120000, true);
      const r2 = await toResult(again);
      if (r2.status !== 400 && r2.status !== 422) { up = again; res = r2; }
    }
    const cls = classify(res, l.key.provider, Date.now());
    await pool(env, { op: 'report', keyId: l.key.id, cls, upstream: m.model, model: cls.kind === 'ok' ? m.id : undefined });
    if (cls.kind === 'ok') {
      const h = up.response.headers;
      return new Response(up.response.body, { headers: { ...CORS, 'Content-Type': h.get('content-type') || 'application/json', 'Cache-Control': 'no-store' } });
    }
    if (cls.kind === 'client') return json({ error: 'upstream_rejected', status: res.status, message: String(res.body).slice(0, 400) }, res.status || 400);
    last = res;
  }
  // ключей не осталось: выясняем настоящую причину и показываем ответ провайдера
  if (!why) why = (await pool(env, { op: 'lease', group: m.group, model: m.model, user, skipLimit: true })).why;
  return refusal(why || { code: 'down' }, last);
}

/** Модель, не ответившая на проверку за это время, убирается из списка до следующей проверки. */
export const PROBE_MS = 10000;
/** Проверка одной модели тестовым запросом (до 3 ключей). Возвращает { ok, ms, note } или null (неясно). */
async function probeModel(env, id) {
  const r = await pool(env, { op: 'resolve', model: id, probe: true });
  const m = r.model; if (!m) return null;
  const tried = [];
  for (let i = 0; i < 3; i++) {
    const l = await pool(env, { op: 'lease', group: m.group, model: m.model, exclude: tried, user: 'probe', skipLimit: true });
    if (!l.key) return null;
    tried.push(l.key.id);
    const t0 = Date.now();
    const ask = { model: m.model, messages: [{ role: 'user', content: 'Reply with OK' }] };
    let up = await fetchUpstream(l.key, '/chat/completions', { body: JSON.stringify({ ...ask, max_tokens: 16 }) }, PROBE_MS);
    let res = await toResult(up);
    if (res.status === 400 || res.status === 422) {          // модель не принимает max_tokens — спрашиваем без него
      up = await fetchUpstream(l.key, '/chat/completions', { body: JSON.stringify(ask) }, PROBE_MS);
      res = await toResult(up);
    }
    const cls = classify(res, l.key.provider, Date.now());
    let ok = false;
    if (cls.kind === 'ok') { const j = await up.response.json().catch(() => null); up.done(); ok = !!j?.choices?.[0]; }
    await pool(env, { op: 'report', keyId: l.key.id, upstream: m.model, cls: ok || cls.kind !== 'ok' ? cls : { kind: 'transient', reason: 'empty' } });
    const ms = Date.now() - t0;
    if (ok) return { ok: true, ms };
    if (cls.kind === 'client' || cls.kind === 'transient' || cls.kind === 'ok') {   // проблема модели, а не ключа
      const note = res.network && ms >= PROBE_MS - 200 ? 'не ответила за ' + PROBE_MS / 1000 + ' секунд'
        : cls.kind === 'ok' ? 'пустой ответ' : upstreamNote(res).split(l.key.secret).join('•••');
      return { ok: false, ms, note };
    }
  }
  return null;
}
export async function runProbes(env, limit = 40) {          // до 50 внешних запросов на вызов — лимит бесплатного плана
  await pool(env, { op: 'refresh' });
  const { need } = await pool(env, { op: 'needModels' });   // ключи из секретов без списка моделей
  for (const key of need || []) {
    const r = await pingKey(key, null);
    if (r.ok && r.models.length) await pool(env, { op: 'addModels', provider: key.provider, base: key.base, models: r.models });
  }
  const { models } = await pool(env, { op: 'due', limit });
  let done = 0;
  // по 5 сразу: 40 моделей проверяются меньше чем за полторы минуты даже если все молчат
  for (let i = 0; i < models.length; i += 5) {
    await Promise.all(models.slice(i, i + 5).map(async id => {
      const result = await probeModel(env, id);
      if (result) { await pool(env, { op: 'probeDone', id, ...result }); done++; }
    }));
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
