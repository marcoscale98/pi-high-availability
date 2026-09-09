# Documentazione del dominio

## Prima dell'esplorazione

Leggi `CONTEXT.md` nella root del repository e gli ADR in `docs/adr/` pertinenti all'area esplorata. Se questi file non esistono, procedi senza ulteriori azioni. Creali solo quando `/domain-modeling` registra terminologia o una decisione.

## Struttura

Questo è un repository a contesto singolo:

```text
/
├── CONTEXT.md
└── docs/adr/
```

Usa il vocabolario definito in `CONTEXT.md` nelle issue, nelle proposte, nei test e nelle implementazioni. Segnala esplicitamente ogni conflitto con un ADR esistente invece di sovrascriverlo in modo implicito.
