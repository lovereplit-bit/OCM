<p align="center"><img src="docs/icon.png" width="96" alt="Liry Code"></p>
<h1 align="center">Liry Code</h1>
<p align="center">ИИ-агент для программирования на Android. Чат с Лири, терминал, файлы, голос и локальное Linux-окружение — прямо на телефоне.</p>

## Liry Code 2.5 redesign

<p align="center">
  <a href="https://raw.githubusercontent.com/lovereplit-bit/OCM/main/docs/2.5/Liry-Code-2.5.mp4">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="docs/2.5/Liry-Code-2.5.jpg">
      <img src="docs/2.5/Liry-Code-2.5.webp" width="720" alt="From OpenCode Mobile to Liry Code 2.5 — redesigned chat, live activity, voice and themes">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/lovereplit-bit/OCM/main/docs/2.5/Liry-Code-2.5.mp4"><strong>Скачать видео с русской озвучкой</strong></a> · 43 секунды · 1080p · MP4
</p>

## Возможности

- **Чат с агентом.** Агент читает и правит файлы, запускает команды и тесты. Ход работы виден в окне «Что делает Лири».
- **Лири.** Анимированный маскот: следит за вводом, занимается своими делами, когда вы заняты, и засыпает, если долго тихо.
- **Голосовой режим.** Офлайн-голос на устройстве, 3D-шар и фон из точек.
- **Linux на телефоне.** Окружение Ubuntu запускается внутри приложения, root не нужен.
- **Модели.** Бесплатные и подписочные модели, свои провайдеры, общий API для команды, локальные модели на устройстве.
- **Лента.** Новости проекта с публикацией для администраторов.
- **Светлая и тёмная тема.** По умолчанию светлая, ночью включается тёмная. Акцентный цвет настраивается.

## Liry Code для Windows

Тот же интерфейс, те же модели и тот же агент — нативно на ПК (x64), без Linux-окружения:
ядро opencode работает как обычный процесс, терминал — conpty (PowerShell/cmd).
Голосовой режим полностью офлайн: «Ирина» (Piper) и русский распознаватель речи в комплекте,
«Светлана» (Edge TTS) — по желанию. Окно закрывается в трей, агент продолжает работать.
Сборка — в GitHub Actions (`.github/workflows/build-desktop.yml`), исходники порта в `desktop/`.

## Установка

Скачайте `Liry-Code-<версия>-<сборка>.apk` из [Releases](https://github.com/lovereplit-bit/OCM/releases/latest).
Нужен Android 10 или новее, 64-битный процессор ARM, около 1 ГБ свободного места.

## Сборка

```bash
node tests/unit.js     # проверки интерфейса
bash tests/run.sh      # сквозные тесты в Chromium
```

Полная сборка APK идёт в GitHub Actions (`.github/workflows/build.yml`).
Серверная часть (лента и общий API на Cloudflare Workers) лежит в `cloudflare/hub`, инструкция в `cloudflare/hub/README.md`.

## Лицензия

MIT, см. [LICENSE](LICENSE). Сторонние компоненты перечислены в [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

[Telegram](https://t.me/OpenCodeMob)
