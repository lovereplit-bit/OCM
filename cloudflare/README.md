# Лента Liry Code на Cloudflare

`news-worker.js` хранит посты в KV. Читать ленту может любой, писать и удалять только владелец токена.

```bash
cd cloudflare
npx wrangler kv namespace create NEWS     # id вписать в wrangler.toml
npx wrangler secret put ADMIN_TOKEN       # длинная случайная строка
npx wrangler deploy
```

Адрес воркера впишите в `DEFAULT_URL` в `app/src/main/assets/ui/js/news.js`, чтобы все пользователи читали ленту,
а токен администратор вводит в приложении: Настройки → Админ → «Лента на Cloudflare».
