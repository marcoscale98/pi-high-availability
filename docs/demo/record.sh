#!/usr/bin/env bash
# Record demo.gif and demo.mp4 with VHS: the real extension in a real Pi, against mock providers.
# Needs vhs, ttyd, ffmpeg, node, pi and Chrome. No credentials or quota are used.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$here/../.." && pwd)
export DEMO_DIR
DEMO_DIR=$(mktemp -d /tmp/ha-demo.XXXX)
port=8931
mock_pid=

cleanup() {
  [[ -z $mock_pid ]] || kill "$mock_pid" 2>/dev/null || true
  trash "$DEMO_DIR" 2>/dev/null || true
}
trap cleanup EXIT

mkdir -p "$DEMO_DIR/agent" "$DEMO_DIR/shop" "$DEMO_DIR/bin"
cat >"$DEMO_DIR/agent/ha.json" <<'JSON'
{
  "routes": {
    "anthropic/claude-opus-5-5": ["openai/gpt-6.2-sol"],
    "openai/gpt-6.2-sol": ["anthropic/claude-opus-5-5"],
    "anthropic/claude-sonnet-5-5": ["openai/gpt-6.2-astra"],
    "anthropic/claude-haiku-5-5": ["openai/gpt-6-luna"]
  }
}
JSON
cat >"$DEMO_DIR/agent/models.json" <<JSON
{
  "providers": {
    "anthropic": { "baseUrl": "http://127.0.0.1:$port" },
    "openai": { "baseUrl": "http://127.0.0.1:$port/v1" }
  }
}
JSON
cat >"$DEMO_DIR/agent/settings.json" <<'JSON'
{ "defaultProvider": "anthropic", "defaultModel": "claude-opus-5-5", "quietStartup": true }
JSON
printf 'export function total(price, discount) {\n  return price + discount;\n}\n' >"$DEMO_DIR/shop/cart.js"

# VHS looks for a browser called google-chrome and downloads one when it finds none.
chrome=$(command -v google-chrome || command -v google-chrome-stable)
ln -s "$chrome" "$DEMO_DIR/bin/google-chrome"
export PATH="$DEMO_DIR/bin:$PATH" VHS_NO_SANDBOX=true
unset LD_LIBRARY_PATH

# The cooldown marker is an emoji: borrow a font from nixpkgs when the system has none.
if ! fc-list | grep -qi emoji && command -v nix >/dev/null; then
  emoji=$(nix --extra-experimental-features "nix-command flakes" build --no-link --print-out-paths nixpkgs#noto-fonts-color-emoji)
  cat >"$DEMO_DIR/fonts.conf" <<XML
<?xml version="1.0"?>
<fontconfig>
  <include>/etc/fonts/fonts.conf</include>
  <dir>$emoji/share/fonts</dir>
</fontconfig>
XML
  export FONTCONFIG_FILE="$DEMO_DIR/fonts.conf"
fi

export PI_CODING_AGENT_DIR="$DEMO_DIR/agent" ANTHROPIC_API_KEY=demo OPENAI_API_KEY=demo
export DEMO_PI="env HOME=$DEMO_DIR pi --offline --no-session --no-extensions --no-skills --no-prompt-templates --no-themes --no-context-files --no-mcp --tools read,edit -e $root/extensions/index.ts"

PORT=$port node "$here/mock-providers.mjs" >"$DEMO_DIR/mock.log" &
mock_pid=$!

cd "$here"
vhs demo.tape
