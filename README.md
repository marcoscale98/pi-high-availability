# pi-high-availability

A small [Pi](https://github.com/earendil-works/pi) extension that retries a failed request on the configured fallback model.

## What it does

- Detects quota, capacity, and authentication errors.
- Looks up the route for the failed model.
- Switches to the first available fallback.
- Sends `continue` to the fallback model.

Pi remains the sole owner of credentials in `~/.pi/agent/auth.json`. This extension never reads, copies, renames, or writes credentials, so logging in again does not require any HA maintenance.

## Install

```bash
pi install git:github.com/marcoscale98/pi-high-availability
```

## Configure routes

Esegui `/ha-route` senza argomenti e scegli l’operazione nel picker quando esistono già delle route:
`Create route` crea una nuova route, `Edit route` permette di scegliere una route esistente e ricostruirne
la catena ordinata dei fallback, mentre `Delete route` chiede una conferma prima della rimozione. Senza
route esistenti viene mantenuto il flusso di creazione: scegli prima il modello sorgente, poi un fallback
alla volta. Digita per filtrare l’elenco. Dopo aver scelto almeno un fallback, seleziona `✓ Save route`.
Annullare un picker o la conferma non modifica la configurazione.

The picker starts on the session model scope (`enabledModels` / `--models`, the same set as
`/scoped-models`) and switches to every model of a logged-in provider with `tab`. The filter text is
kept across the switch. Without a configured scope there is a single view with all logged-in models.

You can also pass the IDs directly (copy them from `/model`):

```text
/ha-route anthropic/claude-opus-5 openai-codex/gpt-5.6-sol
/ha-route openai-codex/gpt-5.6-sol anthropic/claude-opus-5
/ha-route anthropic/claude-sonnet-5 openai-codex/gpt-5.6-terra
```

Routes are directional. Configure both directions when you want `A ↔ B`.

Inspect all routes with:

```text
/ha
```

## Commands

### `/ha`

Shows the configured routes and provider cooldowns.

### `/ha-route [<source> <fallback> ...]`

Crea o sostituisce l’elenco ordinato dei fallback per un modello. Senza argomenti, apre il flusso
interattivo per creare, modificare o eliminare una route, con `tab` per passare dall’ambito della sessione
a tutti i modelli dei provider autenticati.

### `/ha-route-delete <source>`

Deletes a route.

## Configuration

Configuration lives at `~/.pi/agent/ha.json` and can also be edited directly:

```json
{
  "routes": {
    "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-sol"],
    "openai-codex/gpt-5.6-sol": ["anthropic/claude-opus-5"],
    "anthropic/claude-sonnet-5": ["openai-codex/gpt-5.6-terra"]
  },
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

## Migrating from older versions

On first load, the extension removes the legacy `credentials`, `groups`, and `defaultGroup` fields. Credentials remain untouched in Pi's `auth.json`; model routes must be configured once with `/ha-route`.

The credential commands `/ha-rename`, `/ha-activate`, and `/ha-clear` no longer exist.

## Multiple accounts for one provider

Multi-account management is intentionally outside this extension. Use a dedicated extension such as [`Sarrius/pi-multi-account`](https://github.com/Sarrius/pi-multi-account) if you need it. Review third-party extensions before installation because Pi extensions run with your user permissions.

## Live E2E test

The live test requires Herdr, valid Anthropic and OpenAI credentials, and an Anthropic account currently out of quota:

```bash
npm run test:e2e
```

It creates an isolated temporary Pi configuration, opens a background Herdr tab, starts Pi with only this extension, and verifies `anthropic/claude-haiku-4-5 → openai-codex/gpt-5.6-luna`. Override models with `HA_E2E_ANTHROPIC_MODEL` and `HA_E2E_OPENAI_MODEL`.

## License

MIT
