<h1 align="center">pi-high-availability</h1>

<p align="center">
  <strong>Your model ran out of quota. Your task didn't have to stop.</strong><br>
  A <a href="https://github.com/earendil-works/pi">Pi</a> extension that moves the session to a fallback model and keeps going.
</p>

<p align="center">
  <a href="docs/demo/demo.mp4"><img src="docs/demo/demo.gif" alt="Claude Opus hits a 429 while fixing a bug, the extension switches to GPT, which finishes the fix. Then /ha opens the route grid, a route is mirrored, and a fallback is replaced." width="900"></a>
</p>

<p align="center"><sub>Recorded in Pi with the real extension and <a href="docs/demo/mock-providers.mjs">local mock providers</a>. Click for the MP4.</sub></p>

## Install

```bash
pi install git:github.com/marcoscale98/pi-high-availability
```

Then run `/ha` in Pi, pick a model and the one that should take over from it. That's the whole setup.

## What happens when a model fails

```mermaid
flowchart LR
    A[Model returns an error] --> B{Quota, capacity,<br>login or policy?}
    B -- no --> C[Pi handles it as usual]
    B -- yes --> D[Provider goes<br>into cooldown]
    D --> E{Fallback<br>available?}
    E -- yes --> F[Switch model and<br>send “continue”]
    E -- no --> G[Tell you and stop]
```

The new model gets the same conversation, including the files already read and the edits already made. It picks up from there.

The cooldown covers the whole provider, because a quota usually does too. It lasts as long as the provider's `Retry-After` header says, or one hour when there is none. Until then, fallbacks from that provider are skipped.

## Manage routes

`/ha` is the only command you need to view and manage failover routes. It opens a grid with every route you have:

```text
 ❯ anthropic/claude-opus-5-5 ↔ openai/gpt-6.2-sol       + add  [x] mirror  ✕ delete
   anthropic/claude-haiku-5-5 → openai/gpt-6-luna       + add  [ ] mirror  ✕ delete

   + Add route  ⇄ Replace model  ✕ Delete model
```

`A → B` means B takes over when A fails. `A ↔ B` means they cover for each other. `⛔` marks models whose provider is in cooldown.

| Key | What it does |
|---|---|
| `↑` `↓` | Change route. `↑` from the first one jumps to the actions at the bottom |
| `←` `→` | Move between the fallbacks and the controls next to them |
| `Enter` | Replace the highlighted fallback, or use the highlighted control |
| Any text | Filter the routes |
| `Esc` | Go back one screen, or close the grid |

Changes are saved as you make them, and the line at the top tells you what was there before.

### Next to each route

- **`+ add`** appends another fallback. They are tried in order. With two or more, press `Enter` on one to move or remove it.
- **`mirror`** adds or removes the opposite route. It works on routes with a single fallback, and asks first if the other model already has a different route.
- **`✕ delete`** removes the route after a confirmation. On `A ↔ B` it removes both directions.

### When a new model comes out

This is what **`⇄ Replace model`** is for. Choose the old model, choose the new one, check the preview and confirm. The new model takes the old one's place in every chain.

The old model keeps its own route, and the new one gets a copy unless it already has its own. Once you no longer use the old model, **`✕ Delete model`** removes it everywhere. Longer chains just lose that model; routes that start from it, or had no other fallback, are deleted.

## Commands

| Command | What it does |
|---|---|
| `/ha` | Open the route grid to view routes and cooldowns, or edit routes |
| `/ha <source> <fallback> [...]` | Set a route directly, replacing the existing one without asking |

```text
/ha anthropic/claude-opus-5-5 openai/gpt-6.2-sol openai/gpt-6.1-terra
```

## Configuration

You only need this to change the defaults. Everything is in `~/.pi/agent/ha.json`:

```json
{
  "routes": {
    "anthropic/claude-opus-5-5": ["openai/gpt-6.2-sol"],
    "openai/gpt-6.2-sol": ["anthropic/claude-opus-5-5"]
  },
  "defaultCooldownMs": 3600000,
  "errorHandling": {
    "quotaErrorAction": "next_provider",
    "capacityErrorAction": "next_provider",
    "policyErrorAction": "next_provider",
    "retryTimeoutMs": 300000,
    "maxRetriesPerTurn": 3
  }
}
```

Each kind of error can have its own action:

| Setting | Applies to |
|---|---|
| `quotaErrorAction` | Rate and usage limits (`429`), and login errors (`401`, invalid API key) |
| `capacityErrorAction` | Overloaded or unavailable providers (`503`) |
| `policyErrorAction` | OpenAI usage-policy refusals. They are often false positives that another model accepts |

- `next_provider` switches to the next available fallback. This is the default.
- `retry` waits for `retryTimeoutMs`, then sends your last message again to the same model.
- `stop` leaves the error alone.

`maxRetriesPerTurn` is the circuit breaker: after that many attempts the extension gives up instead of bouncing between models.

## Good to know

- **Your credentials stay in Pi.** The extension never reads or writes `auth.json`.
- **One account per provider.** To rotate several accounts, look at [`Sarrius/pi-multi-account`](https://github.com/Sarrius/pi-multi-account). It is a third-party extension and runs with your permissions, so review it first.
- **Known gap:** failover does not start when an OAuth refresh fails while a subagent is starting ([#3](https://github.com/marcoscale98/pi-high-availability/issues/3)).

<details>
<summary>Upgrading from an older version</summary>

The first load removes the old `credentials`, `groups` and `defaultGroup` fields from `ha.json`. Your logins in `auth.json` are not touched, but if you're upgrading from that format, you need to set the routes once with `/ha`.

`/ha-route` is now `/ha`, which replaces the old read-only summary. `/ha-rename`, `/ha-activate` and `/ha-clear` are gone. So is `/ha-route-delete`: use `✕ delete` in the grid.

</details>

## Development

```bash
npm test                  # unit tests, Node 22
npm run test:e2e          # live failover inside Herdr
./docs/demo/record.sh     # record the demo again (vhs, ttyd, ffmpeg, Chrome)
```

The live test needs real Anthropic and OpenAI logins, with the Anthropic account out of quota. It runs in a temporary Pi configuration. `HA_E2E_ANTHROPIC_MODEL` and `HA_E2E_OPENAI_MODEL` change the models.

## Credits and license

This project started from [Mark Burggraf's extension](https://github.com/burggraf/pi-high-availability) and [Andrea Baccega's fork](https://github.com/vekexasia/pi-high-availability). It is now maintained independently.

[MIT](LICENSE)
