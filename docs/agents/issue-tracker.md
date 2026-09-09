# Tracker delle issue: GitHub

Le issue di questo repository sono gestite su GitHub in `marcoscale98/pi-high-availability`. Usa la CLI `gh` per tutte le operazioni sulle issue.

## Convenzioni

- Crea: `gh issue create --title "..." --body "..."`.
- Leggi: `gh issue view <number> --comments`.
- Elenca: `gh issue list --state open` con i filtri `--label` appropriati.
- Commenta: `gh issue comment <number> --body "..."`.
- Applica un'etichetta: `gh issue edit <number> --add-label "..."` o `--remove-label "..."`.
- Chiudi: `gh issue close <number> --comment "..."`.

## Pull request come superficie di triage

**Le PR come superficie per le richieste: no.**

Quando una skill indica di pubblicare nel tracker delle issue, crea una issue GitHub. Quando indica di recuperare un ticket, esegui `gh issue view <number> --comments`.
