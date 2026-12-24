# pi-high-availability

A small [Pi](https://github.com/earendil-works/pi) extension that retries a failed request on the configured fallback model.

## What it does

- Detects quota, capacity, authentication, and OpenAI usage-policy refusal errors.
- Looks up the route for the failed model.
- Switches to the first available fallback.
- Sends `continue` to the fallback model.

Pi remains the sole owner of credentials in `~/.pi/agent/auth.json`. This extension never reads, copies, renames, or writes credentials, so logging in again does not require any HA maintenance.

## Install

```bash
pi install git:github.com/marcoscale98/pi-high-availability
```

## Configure routes

Se non hai ancora route, esegui `/ha-route` senza argomenti e scegli i modelli dal picker: prima il modello sorgente, poi
un fallback alla volta. Digita per filtrare la lista per sottostringa. Dopo aver scelto almeno un
fallback, scegli `✓ Save route` per terminare.

Salvata la prima route si apre la schermata da cui le gestisci tutte, la stessa che `/ha-route` mostra
subito quando esistono già delle route.

Trovi le stesse righe di `/ha`: `↑↓` cambia route, `←→` evidenzia un fallback e `Invio`
apre la scelta del modello che lo sostituisce. Se la catena ha più fallback, da lì puoi anche spostarlo
o rimuoverlo. Ogni modifica è salvata subito e la riga in alto riporta com’era prima.

Accanto a ogni route trovi questi comandi:

- `+ add` aggiunge un fallback in coda (in `A ↔ B`, alla route del modello a sinistra).
- `[ ] mirror` crea la route inversa, `[x] mirror` la elimina. È disponibile per le route con un solo
  fallback e chiede conferma se l’altro modello ha già una route diversa.
- `✕ delete` elimina la route dopo conferma. Su `A ↔ B` elimina entrambe le direzioni: per toglierne
  una sola usa `mirror`.

L’ultima riga contiene le azioni generali: `+ Add route`, `⇄ Replace model` e `✕ Delete model`. Dalla
prima route la raggiungi con `↑`.

`+ Add route` crea una nuova route. Se scegli un modello che ne ha già una, la griglia
ti porta su quella esistente.

Sostituendo un lato di `A ↔ B` la nuova coppia resta speculare, a meno che il nuovo modello abbia già
una sua route. Il modello sostituito conserva la propria.

`Esc` torna indietro di una schermata; dalla schermata delle route chiude il comando.

### Sostituire un modello in tutte le route

Quando esce un nuovo modello, esegui `/ha-route` e scegli `⇄ Replace model`: indica il modello da
sostituire, poi quello nuovo. Prima di salvare vedi l’elenco delle route modificate (`~`), aggiunte
(`+`) ed eliminate (`-`) e confermi.

- Il nuovo modello prende il posto del vecchio in tutte le catene di fallback, nella stessa posizione.
- La route che parte dal vecchio modello resta e viene copiata sul nuovo. Se il nuovo ha già una sua
  route, questa ha la precedenza.
- Un modello non compare mai due volte nella stessa catena né come fallback di se stesso; una route
  rimasta senza fallback viene eliminata.

### Eliminare un modello da tutte le route

Esegui `/ha-route`, scegli `✕ Delete model` e indica uno dei modelli presenti nelle route. Prima di
salvare vedi l’elenco delle route modificate (`~`) ed eliminate (`-`) e confermi.

- Se la catena contiene altri fallback, la route resta e perde solo quel modello.
- La route che parte dal modello, e quelle in cui era l’unico fallback, vengono eliminate.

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

Shows the configured routes, with a distinct color for each model. Two routes that mirror each other
are summarized as `A ↔ B`. `⛔` marks every model whose provider is in cooldown.

### `/ha-route [<source> <fallback> ...]`

Con gli argomenti crea o sostituisce la lista ordinata dei fallback di un modello. Senza argomenti apre
la schermata interattiva per gestire le route e per sostituire o eliminare un modello in tutte.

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
    "policyErrorAction": "next_provider",
    "retryTimeoutMs": 300000,
    "maxRetriesPerTurn": 3
  }
}
```

Actions can be `next_provider`, `retry`, or `stop`. `policyErrorAction` applies to OpenAI usage-policy refusals (`invalid_prompt`, "flagged as potentially violating our usage policy"), which are often false positives that another model accepts. It defaults to `next_provider` and uses the same provider cooldown as quota and capacity errors.

## Migrating from older versions

On first load, the extension removes the legacy `credentials`, `groups`, and `defaultGroup` fields. Credentials remain untouched in Pi's `auth.json`; model routes must be configured once with `/ha-route`.

The credential commands `/ha-rename`, `/ha-activate`, and `/ha-clear` no longer exist. `/ha-route-delete` was removed too: run `/ha-route` and use `✕ delete` next to the route.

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
