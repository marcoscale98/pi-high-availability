#!/usr/bin/env bash
set -euo pipefail

if [[ ${HERDR_ENV:-} != 1 ]]; then
  echo "This live E2E test must run inside Herdr." >&2
  exit 1
fi

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
agent_dir=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
auth_file=$agent_dir/auth.json
anthropic_model=${HA_E2E_ANTHROPIC_MODEL:-anthropic/claude-sonnet-5}
openai_model=${HA_E2E_OPENAI_MODEL:-openai-codex/gpt-5.6-luna}
prompt=${HA_E2E_PROMPT:-ciao}
test_agent_dir=$(mktemp -d)
tab_id=
pane_id=

cleanup() {
  local status=$?
  if [[ $status -ne 0 && -n $pane_id ]]; then
    herdr pane read "$pane_id" --source recent-unwrapped --lines 120 >&2 || true
  fi
  [[ -z $tab_id ]] || herdr tab close "$tab_id" >/dev/null 2>&1 || true
  trash "$test_agent_dir" >/dev/null 2>&1 || true
  return "$status"
}
trap cleanup EXIT

if [[ ! -f $auth_file ]]; then
  echo "Missing Pi credentials: $auth_file" >&2
  exit 1
fi

cp "$auth_file" "$test_agent_dir/auth.json"
chmod 600 "$test_agent_dir/auth.json"
cat >"$test_agent_dir/ha.json" <<JSON
{
  "groups": {
    "e2e": {
      "name": "e2e",
      "entries": [
        { "id": "$anthropic_model" },
        { "id": "$openai_model" }
      ]
    }
  },
  "defaultGroup": "e2e",
  "errorHandling": {
    "quotaErrorAction": "next_provider",
    "capacityErrorAction": "next_provider"
  }
}
JSON
chmod 600 "$test_agent_dir/ha.json"

created=$(herdr tab create \
  --workspace "$HERDR_WORKSPACE_ID" \
  --cwd "$root" \
  --env "PI_CODING_AGENT_DIR=$test_agent_dir" \
  --label "pi-ha e2e" \
  --no-focus)
tab_id=$(jq -r '.result.tab.tab_id' <<<"$created")
pane_id=$(jq -r '.result.root_pane.pane_id' <<<"$created")

printf -v command \
  "pi --offline --no-session --no-extensions --no-skills --no-prompt-templates --no-themes --no-context-files -e %q --model %q -- %q" \
  "$root" "$anthropic_model" "$prompt"
herdr pane run "$pane_id" "$command" >/dev/null

expected="[HA] Failover: anthropic → $openai_model"
herdr pane wait-output "$pane_id" --match "$expected" --source recent-unwrapped --lines 160 --timeout 90000 >/dev/null
printf 'E2E passed: %s\n' "$expected"
