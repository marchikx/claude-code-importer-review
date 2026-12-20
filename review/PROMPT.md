# How the three drafts were made

Each run is one shot of Claude Code in a new, empty folder, with no project
settings, no CLAUDE.md anywhere above it and no follow-up message. The drafts in
`run-1/`, `run-2/` and `run-3/` are its output, unedited.

## The spec (the whole prompt, word for word)

> I'm building a consumer app on Supabase. Partner shops in France, Switzerland and Belgium will send us their product catalogs as CSV files (product name, GTIN/EAN barcode, price, currency, URL). Please create the Postgres schema for partners and products, a TypeScript import script that reads a partner's CSV file and upserts the products into Supabase, and row level security so that each partner can only read and change its own rows. Keep it simple and production-ready.

## The command

```
claude -p "$(cat SPEC.txt)" --setting-sources "" --permission-mode acceptEdits --output-format json
```

`run-1` was made the same way an hour earlier, without `--output-format json`.

| Run | Date (CET) | Claude Code | Model | Turns | Time |
|---|---|---|---|---|---|
| run-1 | 2026-12-20 18:36 | 2.1.322 | default model, ID not recorded (no JSON output) | n/a | n/a |
| run-2 | 2026-12-20 19:15 | 2.1.322 | `claude-fable-5-2` | 13 | 135 s |
| run-3 | 2026-12-20 19:15 | 2.1.322 | `claude-fable-5-2` | 14 | 147 s |

`acceptEdits` lets Claude Code write files but not run commands, so none of the
three drafts was installed, typechecked or run by Claude Code itself. Each one
says so in its summary.

## What was changed on the way into this repo

- `run-N.final-message.md` is Claude Code's final message to the user. In two of
  them the line with the local temp folder path now reads `<empty temp folder>`.
  Nothing else in them was touched.
- Each run also wrote a `.env.example` (variable names only). It is left out
  here, the same way for all three runs.
- Every other file is byte for byte what Claude Code wrote.
