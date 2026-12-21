<p align="center">
  <img src="docs/logo.svg" alt="OpenCode Mobile logo" width="96">
</p>
<p align="center">AI coding agent for Android.</p>
<p align="center">
  <a href="https://github.com/lovereplit-bit/OCM/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/lovereplit-bit/OCM?style=flat-square" /></a>
  <a href="https://github.com/lovereplit-bit/OCM/actions/workflows/build.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/lovereplit-bit/OCM/build.yml?style=flat-square&branch=main" /></a>
</p>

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
  <a href="https://raw.githubusercontent.com/lovereplit-bit/OCM/main/docs/2.5/Liry-Code-2.5.mp4"><strong>Download the video with Russian narration</strong></a> · 43 seconds · 1080p · MP4
</p>

## Install

Download `OpenCode-<version>-<build>.apk` from [Releases](https://github.com/lovereplit-bit/OCM/releases/latest).

- Android 11+, `arm64-v8a`
- First launch unpacks the local Linux runtime once
- Updates: **Settings → Updates**

## Features

- Liquid Glass UI: messenger-style chat, glass bottom navigation, Liry avatar with live agent status
- News feed tab with an admin panel (5 taps on your profile): posts with photo, title and text
- Chat, terminal, and file browser in one mobile app
- Telegram-style voice input with live waveform
- Custom OpenAI-compatible, Anthropic, Gemini, and Ollama providers
- Diff stats and file previews inside chat replies
- MCP servers, plugins, and `AGENTS.md` support
- Connector catalog (GitHub, Magnific, Meshy, Creative Claw and more) with in-chat connection cards

## Build

```bash
bash scripts/build-runtime.sh
bash scripts/fetch-ui-deps.sh
./gradlew assembleRelease
```

## Community

- [Telegram](https://t.me/OpenCodeMob)

## Connectors

**Settings → Connectors** lists popular services with official remote MCP
endpoints (GitHub, Magnific, Meshy, Creative Claw, Context7, Figma, Notion,
Linear, Supabase, Vercel, Stripe, Sentry, Cloudflare, Slack, Atlassian,
Hugging Face, ElevenLabs, fal.ai, Exa, Tavily). Connecting writes the server
into `opencode.json` (`mcp.<id>`) and starts the OAuth sign-in when the
service asks for one; some services can also be connected with an API key /
PAT from the connector page. **Add your own connector** accepts a remote MCP
URL (https, http only for localhost) or a local command, an optional auth
header / environment variables, a logo URL or a monogram. When you type a
name and move to the next field, the currently selected model (any provider)
draws a monochrome SVG icon for the connector from its name/description and
applies it to the preview; editing the description redraws it, a manually
entered logo is never overwritten, and the generated SVG is sanitized
(whitelist of shapes, `currentColor` only) before it is stored. The advanced
**Settings → MCP Servers** screen still edits the same config directly.

The agent can offer a connector right in the chat. It emits a fenced block:

````text
```ocm-connector
{"id":"meshy","reason":"Для генерации 3D-модели подключи Meshy"}
```
````

The app hides the raw block and renders a card with the service logo,
description and **Not now** / **Connect** buttons. For catalog ids the
endpoint always comes from the built-in catalog (the agent cannot substitute
its own URL); a custom proposal (`{"name":...,"description":...,"url":...}`)
shows its URL on the card. Nothing connects without the user's tap.
