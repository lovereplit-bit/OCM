#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fetch() {
  curl --fail --location --silent --show-error --retry 3 "$1" -o "$2"
  echo "$3  $2" | sha256sum --check
}

mkdir -p engines/{llama,whisper,sd}
fetch https://github.com/ggml-org/llama.cpp/releases/download/b13810/llama-b13810-bin-win-cpu-x64.zip \
  "$tmp/llama.zip" 569042e4175c4c478a426aed1d6493c658fe41ae4217b60791125d998faa8e88
unzip -jo "$tmp/llama.zip" '*.dll' llama-server.exe 'LICENSE*' -d engines/llama
fetch https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip \
  "$tmp/whisper.zip" ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b
unzip -jo "$tmp/whisper.zip" '*.dll' '*/whisper-cli.exe' -d engines/whisper
fetch https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1352-400a530/sd-master-400a530-bin-win-cpu-x64.zip \
  "$tmp/sd.zip" 3e33a8c40f7527dcf2a9e0942f44df200529badc1ba7e747c3bc023dcd7e4be0
unzip -jo "$tmp/sd.zip" '*.dll' sd-cli.exe '*.txt' -d engines/sd
fetch https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin \
  engines/voice.bin 422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898
curl -fsSL --retry 3 https://raw.githubusercontent.com/ggml-org/llama.cpp/b13810/LICENSE -o engines/llama/LICENSE
curl -fsSL --retry 3 https://raw.githubusercontent.com/ggml-org/whisper.cpp/b5907/LICENSE -o engines/whisper/LICENSE
curl -fsSL --retry 3 https://raw.githubusercontent.com/openai/whisper/main/LICENSE -o engines/whisper/LICENSE-model

if [ -n "${CI:-}" ]; then
  fetch https://huggingface.co/ggml-org/models/resolve/main/tinyllamas/stories260K.gguf \
    test/smoke.gguf 270cba1bd5109f42d03350f60406024560464db173c0e387d91f0426d3bd256d
  fetch https://raw.githubusercontent.com/ggml-org/whisper.cpp/b5907/samples/jfk.wav \
    test/sample.wav 59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e
  engines/llama/llama-server.exe --version
  engines/whisper/whisper-cli.exe --help
  engines/sd/sd-cli.exe --help > "$tmp/sd-help.txt" 2>&1 || grep -qi 'usage' "$tmp/sd-help.txt"
fi
