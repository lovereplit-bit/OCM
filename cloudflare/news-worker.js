import {checkModels,models} from './models.mjs';
/**
 * Liry Code · лента новостей на Cloudflare Workers + KV.
 *
 * Читать ленту может любой (GET /news). Создавать, менять и удалять посты может только администратор:
 * запрос должен нести заголовок `Authorization: Bearer <ADMIN_TOKEN>`.
 *
 * Развёртывание (бесплатного тарифа хватает):
 *   1. wrangler kv namespace create NEWS            — id вписать в wrangler.toml
 *   2. wrangler secret put ADMIN_TOKEN              — длинная случайная строка, знаете только вы
 *   3. wrangler deploy
 *   4. В приложении: Настройки → Админ → «Лента на Cloudflare»: адрес воркера и токен.
 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400'
};
const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', ...extra } });

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const isAdmin = (req, env) => {
  const m = /^Bearer (.+)$/.exec(req.headers.get('Authorization') || '');
  return !!(m && env.ADMIN_TOKEN && safeEqual(m[1], env.ADMIN_TOKEN));
};
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const dataUri = (v, max) => (typeof v === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(v) && v.length <= max ? v : '');

export default {
  scheduled(event,env,ctx){ctx.waitUntil(checkModels(env))},
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean);
    if (['v1','manage'].includes(parts[0])) return models(req,env,isAdmin(req,env),!!env.MEMBER_TOKEN && safeEqual(req.headers.get('Authorization'),'Bearer '+env.MEMBER_TOKEN),json);
    if (parts[0] !== 'news') return json({ error: 'not_found' }, 404);
    const id = parts[1] && /^[a-zA-Z0-9_-]{1,40}$/.test(parts[1]) ? parts[1] : '';
    if (!env.NEWS) return json({ error: 'kv_not_bound' }, 500);

    if (req.method === 'GET') {
      const list = [];
      let cursor;
      do {
        const page = await env.NEWS.list({ prefix: 'post:', cursor, limit: 100 });
        for (const k of page.keys) { const v = await env.NEWS.get(k.name, 'json'); if (v) list.push(v); }
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor && list.length < 100);
      list.sort((a, b) => b.ts - a.ts);
      return json(list.slice(0, 50), 200, { 'Cache-Control': 'public, max-age=30' });
    }

    if (!isAdmin(req, env)) return json({ error: 'forbidden' }, 403);

    if (req.method === 'PUT') {
      if (!id) return json({ error: 'bad_id' }, 400);
      let b; try { b = await req.json(); } catch (_) { return json({ error: 'bad_json' }, 400); }
      const post = {
        id,
        ts: Number.isFinite(b.ts) ? b.ts : Date.now(),
        edited: b.edited ? Date.now() : 0,
        title: str(b.title, 120),
        text: str(b.text, 6000),
        img: dataUri(b.img, 900000),
        author: { name: str(b.author && b.author.name, 40) || 'Liry', avatar: dataUri(b.author && b.author.avatar, 80000) }
      };
      if (!post.title && !post.text) return json({ error: 'empty' }, 400);
      await env.NEWS.put('post:' + id, JSON.stringify(post));
      return json(post);
    }

    if (req.method === 'DELETE') {
      if (!id) return json({ error: 'bad_id' }, 400);
      await env.NEWS.delete('post:' + id);
      return json({ ok: true });
    }
    return json({ error: 'method_not_allowed' }, 405);
  }
};
