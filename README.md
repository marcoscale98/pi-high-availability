# pi-high-availability

A small [Pi](https://github.com/earendil-works/pi) extension that retries a failed request on the next configured provider.

## What it does

- Detects quota, capacity, and authentication errors.
- Marks the current provider unavailable for a cooldown period.
- Switches to the next provider/model in the active group.
- Resends the last user message.

Pi remains the sole owner of credentials in `~/.pi/agent/auth.json`. This extension never reads, copies, renames, or writes credentials, so logging in again does not require any HA maintenance.

## Install

```bash
pi install git:github.com/marcoscale98/pi-high-availability
```

## Setup

Authenticate once for each provider:

```text
/login
```

Copy exact model IDs from `/model`, then create the failover chain:

```text
/ha-group default anthropic/claude-sonnet-4-5 openai-codex/gpt-5.4
```

Inspect it with:

```text
/ha
```

## Commands

### `/ha`

Shows the active group and provider cooldowns.

### `/ha-group <name> <provider/model-id> [...]`

Creates or replaces a group and makes it the default.

### `/ha-group-delete <name>`

Deletes an inactive group.

## Configuration

Configuration lives at `~/.pi/agent/ha.json`:

```json
{
  "groups": {
    "default": {
      "name": "default",
      "entries": [
        { "id": "anthropic/claude-sonnet-4-5" },
        { "id": "openai-codex/gpt-5.4", "cooldownMs": 1800000 }
      ]
    }
  },
  "defaultGroup": "default",
  "defaultCooldownMs": 3600000,
  "errorHandling": {
    "capacityErrorAction": "next_provider",
    "quotaErrorAction": "next_provider",
    "retryTimeoutMs": 300000,
    "maxRetriesPerTurn": 3
  }
}
```

Actions can be `next_provider`, `retry`, or `stop`.

## Migrating from v2

On first load, v3 removes the legacy `credentials` section from `ha.json`. Your active credentials remain untouched in Pi's `auth.json`.

The credential commands `/ha-rename`, `/ha-activate`, and `/ha-clear` no longer exist.

## Multiple accounts for one provider

Multi-account management is intentionally outside this extension. Use a dedicated extension such as [`Sarrius/pi-multi-account`](https://github.com/Sarrius/pi-multi-account) if you need it. Review third-party extensions before installation because Pi extensions run with your user permissions.

## Live E2E test

The live test requires Herdr, valid Anthropic and OpenAI credentials, and an Anthropic account currently out of quota:

```bash
npm run test:e2e
```

It creates an isolated temporary Pi configuration, opens a background Herdr tab, starts Pi with only this extension, sends a trivial prompt to Anthropic, and verifies the automatic switch to OpenAI. Override models with `HA_E2E_ANTHROPIC_MODEL` and `HA_E2E_OPENAI_MODEL`.


## License

MIT
