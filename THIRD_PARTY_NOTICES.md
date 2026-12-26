# Сторонние компоненты

Liry Code включает и использует следующие проекты. Их лицензии действуют на сами компоненты;
остальной код приложения распространяется по MIT (см. `LICENSE`).

| Компонент | Лицензия | Где |
|---|---|---|
| Агентное ядро (CLI, ветка 1.x) | MIT, © его авторы. Текст лицензии ядра поставляется внутри Linux-окружения вместе с бинарником | окружение приложения |
| PRoot | GPL-2.0, исходный код: https://github.com/proot-me/proot | `libproot.so` |
| sherpa-onnx | Apache-2.0 | офлайн-голос |
| Голос «Ирина» (Piper) | см. https://huggingface.co/rhasspy/piper-voices | скачивается по требованию |
| Onest, JetBrains Mono | SIL OFL 1.1 | `assets/ui/fonts` |
| Логотипы моделей (lobe-icons) | MIT | `assets/ui/brands` |
| Ubuntu Base | свободные лицензии пакетов | окружение приложения |
| Electron | MIT, © GitHub и участники (пакетная сборка содержит Chromium и Node.js со своими лицензиями: `chrome://credits`) | `desktop/` (ПК-версия) |
| sherpa-onnx-node и нативные сборки | Apache-2.0, © k2-fsa | `desktop/` (ПК-версия) |
| ws | MIT, © Einar Otto Stangvik и участники | `desktop/` (ПК-версия) |
| mpg123-decoder | LGPL-2.1 (WASM-сборка mpg123), © mpg123 authors | `desktop/` (ПК-версия) |
| llama.cpp | MIT, © ggml и участники | скачивается по требованию (ПК-версия) |
| stable-diffusion.cpp | AGPL-3.0, © leejet и участники, сборка по требованию | `desktop/` CI (ПК-версия) |
| whisper-tiny (OpenAI) | MIT | скачивается по требованию (ПК-версия, голосовой ввод en) |
