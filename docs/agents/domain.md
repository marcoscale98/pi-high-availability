# Domain docs

## Before exploring

Read `CONTEXT.md` at the repository root and ADRs in `docs/adr/` that concern the area being explored. If these files do not exist, proceed silently. Create them only when `/domain-modeling` records terminology or a decision.

## Layout

This is a single-context repository:

```text
/
├── CONTEXT.md
└── docs/adr/
```

Use the vocabulary defined in `CONTEXT.md` in issues, proposals, tests, and implementation. Surface any conflict with an existing ADR explicitly rather than silently overriding it.
