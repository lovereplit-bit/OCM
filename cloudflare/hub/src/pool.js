// Чистая логика пула ключей: без сети и без Cloudflare API, поэтому легко проверяется тестами.
import { PROVIDERS, cleanBase } from './providers.js';

export const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
export const emptyState = () => ({ v: 1, keys: {}, models: {}, settings: { probeMinutes: {} } });

export function hash(s) {            // FNV-1a, достаточно для идентификаторов
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
export const groupOf = (provider, base) => provider === 'custom' ? 'custom:' + hash(base || '').slice(0, 4) : provider;
export const mask = s => s.length <= 8 ? '••••' : s.slice(0, 3) + '…' + s.slice(-4);

/* ---------- ключи ---------- */
export function addKeys(state, provider, secrets, { base = '', label = '' } = {}, now = Date.now()) {
  let added = 0, dup = 0;
  for (const raw of secrets) {
    const secret = String(raw).trim();
    if (!secret) continue;
    const id = provider.slice(0, 3) + '_' + hash(provider + base + secret);
    if (state.keys[id]) { dup++; continue; }
    state.keys[id] = { id, provider, group: groupOf(provider, base), base, secret, label, status: 'ok', until: 0, reason: '',
      used: 0, dayUsed: 0, day: dayKey(now), fails: 0, strikes: 0, lastLease: 0, lastOk: 0, reenabledAt: 0, added: now };
    added++;
  }
  return { added, dup };
}
export const dayKey = t => new Date(t).toISOString().slice(0, 10);

/** Возвращает в строй ключи, у которых вышло время ожидания. */
export function refresh(state, now) {
  let changed = false;
  for (const k of Object.values(state.keys)) {
    if (k.status !== 'ok' && k.until && k.until <= now) {
      k.status = 'ok'; k.reenabledAt = now; k.reason = ''; changed = true;
    }
    const d = dayKey(now);
    if (k.day !== d) { k.day = d; k.dayUsed = 0; changed = true; }
  }
  return changed;
}

/** Ближайший сброс суточной квоты провайдера (UTC), плюс минута запаса. */
export function nextReset(provider, now) {
  const hour = PROVIDERS[provider]?.resetUtcHour || 0;
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour, 1);
  if (t <= now) t += DAY;
  return t;
}

/* ---------- выбор ключа ---------- */
const WINDOW = MIN;
/** hits: Map keyId -> массив меток времени последних выдач. */
export function load(hits, id, now) {
  const a = hits.get(id) || [];
  while (a.length && a[0] < now - WINDOW) a.shift();
  hits.set(id, a);
  return a.length;
}
/** Самый свободный из рабочих ключей группы. Так нагрузка делится ровно между всеми ключами и пользователями. */
export function lease(state, hits, group, now, exclude = []) {
  refresh(state, now);
  let best = null, bestLoad = Infinity;
  for (const k of Object.values(state.keys)) {
    if (k.group !== group || k.status !== 'ok' || exclude.includes(k.id)) continue;
    const l = load(hits, k.id, now);
    if (l < bestLoad || (l === bestLoad && k.lastLease < best.lastLease)) { best = k; bestLoad = l; }
  }
  if (!best) return null;
  best.lastLease = now;
  hits.get(best.id).push(now);
  return best;
}

/* ---------- разбор ответов провайдера ---------- */
const DAY_RE = /per[\s_-]?day|daily|\bRPD\b|\bTPD\b|requests? per day|tokens? per day/i;
const MIN_RE = /per[\s_-]?(minute|second|hour)|\bRPM\b|\bTPM\b|rate[\s_-]?limit/i;
const QUOTA_RE = /insufficient[_\s]?quota|exceeded your current quota|out of (credits|quota)|credits? (exhausted|depleted)|billing|quota (exhausted|exceeded)|payment required/i;

export function parseRetryAfter(v, now) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.max(0, n) * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - now) : null;
}

/**
 * r: { status, retryAfter, body, network }
 * Вид результата: ok | client (ошибка запроса, не ключа) | transient | cooldown | exhausted | invalid
 */
export function classify(r, provider, now) {
  if (r.network) return { kind: 'transient', reason: 'network' };
  const s = r.status, body = String(r.body || '').slice(0, 1200);
  if (s >= 200 && s < 300) return { kind: 'ok' };
  const ra = parseRetryAfter(r.retryAfter, now);
  const exhausted = reason => ({ kind: 'exhausted', reason, until: ra != null && ra > 0 ? now + ra + 5e3 : nextReset(provider, now) });
  if (s === 402) return exhausted('credits');
  if (s === 401 || s === 403) {
    if (QUOTA_RE.test(body) && !/invalid|unauthori|api[_\s-]?key|permission/i.test(body)) return exhausted('quota');
    return { kind: 'invalid', reason: 'auth ' + s, until: now + 6 * HOUR };
  }
  if (s === 429 || (s === 503 && /quota|rate/i.test(body))) {
    if (ra != null && ra > 15 * MIN) return { kind: 'exhausted', reason: 'limit', until: now + ra + 5e3 };
    if (DAY_RE.test(body)) return exhausted('daily');
    if (MIN_RE.test(body)) return { kind: 'cooldown', reason: 'rate', until: now + clamp(ra ?? 30e3, 5e3, 15 * MIN) };
    if (QUOTA_RE.test(body)) return exhausted('quota');
    return { kind: 'cooldown', reason: 'rate', until: now + clamp(ra ?? 30e3, 5e3, 15 * MIN) };
  }
  if (s >= 500) return { kind: 'transient', reason: 'http ' + s };
  return { kind: 'client', reason: 'http ' + s };
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Применяет результат запроса к состоянию ключа. */
export function applyResult(state, keyId, cls, now) {
  const k = state.keys[keyId];
  if (!k) return;
  switch (cls.kind) {
    case 'ok':
      k.fails = 0; k.strikes = 0; k.lastOk = now; k.used++; k.dayUsed++;
      if (k.day !== dayKey(now)) { k.day = dayKey(now); k.dayUsed = 1; }
      break;
    case 'transient':
      if (++k.fails >= 3) { k.status = 'cooldown'; k.until = now + MIN; k.reason = cls.reason; k.fails = 0; }
      break;
    case 'cooldown':
    case 'exhausted':
    case 'invalid': {
      let until = cls.until || now + MIN;
      // ключ только что вернули в строй и он снова упёрся в лимит — ждём дольше, чтобы не дёргать провайдера
      if (cls.kind === 'exhausted' && k.reenabledAt && now - k.reenabledAt < 10 * MIN) {
        k.strikes = Math.min(6, k.strikes + 1);
        until = Math.max(until, now + k.strikes * 10 * MIN);
      }
      k.status = cls.kind === 'cooldown' ? 'cooldown' : cls.kind; k.until = until; k.reason = cls.reason || ''; break;
    }
  }
}

/* ---------- ключи из секретов GitHub / Cloudflare ---------- */
export const ENV_KEYS = { GROQ_KEYS: 'groq', GEMINI_KEYS: 'gemini', NVIDIA_KEYS: 'nvidia', OPENROUTER_KEYS: 'openrouter',
  CLOUDFLARE_AI_KEYS: 'cloudflare', MISTRAL_KEYS: 'mistral', COHERE_KEYS: 'cohere', SAMBANOVA_KEYS: 'sambanova', CEREBRAS_KEYS: 'cerebras' };
/** Ключи по одному в строке (или через запятую). Свой API: строка «https://…/v1 КЛЮЧ модель1,модель2». */
export function parseEnvKeys(env) {
  const out = [];
  for (const [name, provider] of Object.entries(ENV_KEYS))
    for (const secret of String(env?.[name] || '').split(/[\s,;]+/).filter(Boolean)) out.push({ provider, base: '', secret, models: [] });
  for (const line of String(env?.CUSTOM_APIS || '').split(/\n+/)) {
    const [url, secret, models] = line.trim().split(/\s+/);
    const base = url ? cleanBase(url) : '';
    if (base && secret) out.push({ provider: 'custom', base, secret, models: (models || '').split(',').filter(Boolean) });
  }
  return out;
}
function putModel(state, provider, base, model) {
  const id = modelId(provider, base, model);
  state.models[id] ||= { id, provider, base, group: groupOf(provider, base), model, name: model, enabled: true, fails: 0, checked: 0, lastOk: 0 };
}
/** Приводит пул в соответствие с секретами: добавляет новые ключи, убирает удалённые из секретов. */
export function syncEnv(state, env, now = Date.now()) {
  const list = parseEnvKeys(env), sig = hash(JSON.stringify(list));
  if (state.envSig === sig || (!list.length && !state.envSig)) return false;
  state.envSig = sig; state.envModels ||= {};
  const keep = new Set();
  for (const e of list) {
    const id = e.provider.slice(0, 3) + '_' + hash(e.provider + e.base + e.secret);
    keep.add(id);
    if (!state.keys[id]) { addKeys(state, e.provider, [e.secret], { base: e.base, label: 'secrets' }, now); state.keys[id].env = true; }
  }
  for (const k of Object.values(state.keys)) if (k.env && !keep.has(k.id)) delete state.keys[k.id];
  for (const e of list) {
    const group = groupOf(e.provider, e.base);
    if (state.envModels[group]) continue;
    const names = e.models.length ? e.models : PROVIDERS[e.provider]?.models || [];
    if (!names.length) continue;               // список придёт от провайдера при проверке
    if (!Object.values(state.models).some(m => m.group === group)) names.forEach(n => putModel(state, e.provider, e.base, n));
    state.envModels[group] = true;
  }
  return true;
}
/** Группы из секретов, для которых список моделей ещё надо запросить у провайдера. */
export function needModels(state) {
  const out = new Map();
  for (const k of Object.values(state.keys))
    if (k.env && k.status === 'ok' && !state.envModels?.[k.group] && !Object.values(state.models).some(m => m.group === k.group)) out.set(k.group, k);
  return [...out.values()].slice(0, 3);
}
export function addModels(state, provider, base, models) {
  models.slice(0, 8).forEach(n => putModel(state, provider, base, n));
  if (models.length) (state.envModels ||= {})[groupOf(provider, base)] = true;
}

/* ---------- модели ---------- */
export const modelId = (provider, base, model) => provider === 'custom' ? groupOf(provider, base) + '/' + model : provider + '/' + model;

export function setModels(state, list, now = Date.now()) {
  // list: [{provider, base?, model, name?, enabled?}]
  const next = {};
  for (const m of list) {
    const id = modelId(m.provider, m.base || '', m.model);
    const old = state.models[id];
    next[id] = { id, provider: m.provider, base: m.base || '', group: groupOf(m.provider, m.base || ''), model: m.model,
      name: m.name || old?.name || m.model, enabled: m.enabled !== false, fails: old?.fails || 0, checked: old?.checked || 0, lastOk: old?.lastOk || 0 };
  }
  state.models = next;
}

export function groupUsable(state, group) {
  return Object.values(state.keys).some(k => k.group === group && (k.status === 'ok' || k.status === 'cooldown'));
}
/** Модель видна пользователям: включена, отвечает на пробы, у группы есть живые ключи. */
export function visible(state, m) { return m.enabled && m.fails < 2 && groupUsable(state, m.group); }

export function probeInterval(state, provider) {
  const o = state.settings.probeMinutes?.[provider];
  return (Number.isFinite(o) && o >= 1 ? o : PROVIDERS[provider]?.probe || 5) * MIN;
}
/** Какие модели пора проверить (самые давние первыми). Живой успешный запрос считается проверкой. */
export function dueProbes(state, now, limit = 30) {
  return Object.values(state.models)
    .filter(m => m.enabled && groupUsable(state, m.group) && Math.max(m.checked, m.lastOk) + probeInterval(state, m.provider) <= now)
    .sort((a, b) => a.checked - b.checked).slice(0, limit);
}
export function applyProbe(state, id, ok, now) {
  const m = state.models[id];
  if (!m) return;
  m.checked = now;
  if (ok) { m.fails = 0; m.lastOk = now; } else m.fails++;
}

/* ---------- лимиты пользователей ---------- */
export function userAllowed(buckets, token, now, perMin = 20, perDay = 1000) {
  let b = buckets.get(token);
  if (!b) { b = { m: [], day: dayKey(now), d: 0 }; buckets.set(token, b); }
  if (b.day !== dayKey(now)) { b.day = dayKey(now); b.d = 0; }
  while (b.m.length && b.m[0] < now - MIN) b.m.shift();
  if (b.m.length >= perMin) return { ok: false, retry: Math.ceil((b.m[0] + MIN - now) / 1000) };
  if (b.d >= perDay) return { ok: false, retry: Math.ceil((nextReset('x', now) - now) / 1000) };
  b.m.push(now); b.d++;
  if (buckets.size > 5000) for (const [k, v] of buckets) if (!v.m.length) buckets.delete(k);
  return { ok: true };
}

/** Состояние для экрана админа: секреты скрыты. */
export function publicState(state, now) {
  refresh(state, now);
  return {
    keys: Object.values(state.keys).map(k => ({ id: k.id, provider: k.provider, group: k.group, base: k.base, label: k.label, key: mask(k.secret),
      status: k.status, until: k.until, reason: k.reason, used: k.used, dayUsed: k.dayUsed, lastOk: k.lastOk })),
    models: Object.values(state.models).map(m => ({ id: m.id, provider: m.provider, base: m.base, model: m.model, name: m.name, enabled: m.enabled,
      online: m.fails < 2, fails: m.fails, checked: m.checked, lastOk: m.lastOk, available: visible(state, m) })),
    settings: state.settings
  };
}
