<p align="center">
  <img src="docs/logo.svg" alt="OpenCode Mobile logo" width="96">
</p>
<p align="center">AI coding agent for Android.</p>
<p align="center">
  <a href="https://github.com/lovereplit-bit/OCM/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/lovereplit-bit/OCM?style=flat-square" /></a>
  <a href="https://github.com/lovereplit-bit/OCM/actions/workflows/build.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/lovereplit-bit/OCM/build.yml?style=flat-square&branch=main" /></a>
</p>

## Install

Download `OpenCode-<version>-<build>.apk` from [Releases](https://github.com/lovereplit-bit/OCM/releases/latest).

- Android 11+, `arm64-v8a`
- First launch unpacks the local Linux runtime once
- Updates: **Settings → Updates**

## Features

- Chat, terminal, and file browser in one mobile app
- Telegram-style voice input with live waveform
- Custom OpenAI-compatible, Anthropic, Gemini, and Ollama providers
- Diff stats and file previews inside chat replies
- MCP servers, plugins, and `AGENTS.md` support

## Build

```bash
bash scripts/build-runtime.sh
bash scripts/fetch-ui-deps.sh
./gradlew assembleRelease
```

## Community

- [Telegram](https://t.me/OpenCodeMob)
