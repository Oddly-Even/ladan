---
name: documentation
description: Use when adding or editing any Markdown documentation under docs/** or the top-level README.md. Covers where docs live, the Source: pointer convention, the add-vs-create rule, the same-PR docs gate, and the spartan writing style every doc follows (no em dashes, no semicolons, active voice, banned-word list). CLAUDE.md "Documentation" is the policy pointer; this skill is the concrete rules.
---

# Documentation

Docs are operator-facing reference material in `docs/**`, linked from the README "Documentation" index. They are English-only. The `next-intl` i18n rules do not apply here. CLAUDE.md "Documentation" stays the policy pointer and defers to this skill for the concrete rules, so keep the two aligned.

## House style

- Concise, technical, operator-facing. Write for an engineer deploying and running Ladan.
- End each doc (or major section) with a `Source:` pointer to the authoritative files. Use paths, not line numbers. Line numbers drift.
- Add the feature to an existing topic doc when one fits (retrieval to `docs/rag-retrieval-modes.md`, deployment to `docs/deploy.md`). Create a new `docs/<topic>.md` only when no existing doc fits, then link it from the README index.
- New env vars go in `docs/configuration.md`. New runtime roles or worker queues go in `docs/deploy.md`.
- Every user-facing feature ships docs in the same PR. This is a review gate, not a follow-up.

## Writing style

Apply the style to prose. Keep all Markdown structure: headers, fenced code blocks, tables, bullet and numbered lists, `**bold**`, and inline `code`. Never change code, commands, env-var names, file paths, SQL, JSON, or identifiers.

Two rules break most often. Check them first:

- **No em dashes.** Reword into two sentences, a comma, parentheses, or a colon. Do not swap an em dash for a spaced hyphen `-`. That reads as the same break.
- **No semicolons in prose.** Split into two sentences, or use a comma where it works. Semicolons inside code blocks (shell, SQL, JSON) stay.

The rest:

- Use active voice. "The reconcile worker copies vectors" beats "vectors are copied by the reconcile worker."
- Write short, direct sentences. Break long multi-clause sentences apart.
- Use "you" and "your" for operator instructions where it reads naturally.
- Cut filler adjectives and adverbs.
- Drop "not just X but Y" constructions.
- Support claims with concrete numbers and examples.

Drop these words. Reword to a concrete verb or noun:

`powerful, however, moreover, furthermore, hence, utilize, utilizing, leverage, seamless, robust, just, really, very, actually, basically, certainly, probably, can, may, could, maybe, harness, landscape, pivotal, intricate, elucidate, delve, realm, unlock, discover, skyrocket, revolutionize, disruptive, cutting-edge, groundbreaking, game-changer, remarkable, exciting, tapestry, illuminate, unveil, navigating, testament, in conclusion, in summary, boost`

"can" and "may" usually hide a plain statement of fact. "The worker can run on a separate host" becomes "The worker runs on a separate host" or "Run the worker on a separate host."

## Before / after

Before:

> Vectors live in two tiers — a global cache that is filled at ingest, and per-collection tables that are built by the reconcile worker; this means an identical string is never re-embedded.

After:

> Vectors live in two tiers. A global cache fills at ingest. Per-collection tables build from it in the reconcile worker. An identical string never re-embeds.

## Verify before commit

After editing docs, confirm no em dashes or prose semicolons remain:

```sh
grep -rc "—" docs/ README.md          # expect 0 everywhere
grep -rn ";" docs/ README.md          # survivors must all be inside code blocks
```
