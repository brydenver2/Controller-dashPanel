# 2026-11-30 — dashPanel audit redaction: cross-side sync contract (server TS ↔ browser JS)

> **A missing test, not a missing feature.** `server/aquabutler/redact.ts` landed in PR #6
> and its own docstring named the test that was supposed to keep the two redaction
> implementations in sync. That test was never written. This page documents the
> contract the test now pins, and how to verify it.
>
> **Author:** Friday (kanban `t_43ec45fa`)
> **Branch:** `fix/aquabutler-7-defects-t_ef7a57fc` (base `ff2871f`)
> **Status:** Code + tests + wiki in one commit.

---

## Overview

AquaButler's audit trail carries `pin_hash` — the sha256 of the service-mode PIN. It is
not a plaintext credential, but it **is credential-derived**: an attacker who also knows
the PIN candidate space can confirm a guess by hashing it and comparing. So the value
is fingerprinted rather than shown whole, on every surface that renders an audit entry.

The awkward part: **redaction is implemented twice**, and the two copies cannot share
code.

| Side | Implementation | Language | Why it is a copy |
|---|---|---|---|
| Server | `server/aquabutler/redact.ts` | TypeScript | The real implementation. |
| Browser | `scripts/aquabutler/widgets/auditLog.js` | plain JS | The widget is loaded directly by the browser and **cannot import** a server module. The rules are re-implemented by hand. |

Both copies are wired into real surfaces:

| Surface | Wired at |
|---|---|
| `GET /aquabutler/audit` (REST) | `server/aquabutler/api.ts` → `redactAuditEntry` |
| `GET /aquabutler/audit.csv` (export) | `server/aquabutler/api.ts` → `redactAuditParams` |
| Live push (WebSocket `aquabutler:audit`) | `server/aquabutler/api.ts` → `redactAuditParams` |
| Browser audit-log widget | `scripts/aquabutler/widgets/auditLog.js` → `redactParams` / `redactValue` |

**Nothing pinned the agreement between the two copies.** A future change that added a
credential-bearing key to one side but not the other would silently leak it on exactly
one surface — the server would redact it over REST while the browser rendered it in
the widget, or the reverse.

The fix is `server/aquabutler/__tests__/auditRedaction.test.ts`, the file the server
docstring already promised:

```
server/aquabutler/redact.ts
  "keep the two in sync — `server/aquabutler/__tests__/auditRedaction.test.ts`
   asserts both sides agree"
```

## Architecture

### The rules being kept in sync

Both sides implement the same three pieces:

| Concept | Server | Browser |
|---|---|---|
| Sensitive-key pattern | `SENSITIVE_KEY_PATTERN` | `SENSITIVE_KEY_PATTERN` |
| Fingerprint length | `FINGERPRINT_EDGE = 4` | `FINGERPRINT_EDGE = 4` |
| Redaction placeholder | `REDACTED = "***"` | `REDACTED = "***"` |

The pattern is:

```
/(^|[_.-])(hash|secret|token|passwd|password|credential|apikey|api_key|pin)([_.-]|$)/i
```

A key matches if it *contains* one of those words delimited by the start/end of the
string or by `_`, `.` or `-`. So `pin_hash`, `client_secret`, `access_token`,
`x-pin` and `my_pin` all match; `hashes`, `secretary`, `tokenizer`, `pinned` and
`api-key` do **not**.

A matched value becomes a short fingerprint — four leading and four trailing
characters, with the scheme prefix kept so the digest type stays readable:

```
sha256:0123456789abcdef…0123456789abcdef  ->  sha256:0123…cdef
```

A value too short to fingerprint safely (9 characters or fewer) is replaced wholesale
with `***`.

### The test's three layers

`server/aquabutler/__tests__/auditRedaction.test.ts` pins the agreement three ways,
from cheapest and sharpest to most behavioural:

1. **Pattern source equality.** The browser's `SENSITIVE_KEY_PATTERN.source` must be
   byte-identical to the server's. This catches drift immediately — even by one
   alternative — without having to guess which key would expose it. It is the check
   that would have caught a new credential word added to only one side.

2. **Generated corpus.** The alternatives are parsed *out of the pattern itself* and
   each is exercised in several forms (`word`, `x_word`, `word_x`, `x-word`, `word.x`,
   `WORD`, and the plural `words`). A newly-added alternative is covered automatically
   the moment either side's pattern changes, rather than waiting for someone to add a
   hand-written key to the corpus.

3. **Behavioural agreement.** The two sides must produce identical output for the same
   key, the same value, and the same nested params bag — including the fingerprint
   length, which layer 1 would not catch.

Alongside the cross-side checks, the test also asserts that redaction is *doing*
something: sensitive values must actually be shortened, and non-credential keys
(`mode`, `pool_id`, `temperature`, `ph`, `duration_s`, …) must pass through untouched.
Over-matching is as damaging as under-matching — it destroys audit data.

### Loading the browser side without a DOM

`auditLog.js` is an IIFE whose internals are private, and whose outer body expects
`jQuery` and `window` to exist. The test does not stand up a DOM. Instead the loader:

1. reads the file from disk,
2. evaluates it in a `vm` sandbox with a minimal jQuery/window stub, and
3. re-evaluates the source with a small export hook appended to the IIFE, so
   `isSensitiveKey`, `redactValue`, `redactParams` and the pattern source can be
   captured.

The hook is anchored on the IIFE's closing `})(jQuery);`. If the browser file is
restructured, the anchor stops matching and the loader **throws** rather than
returning empty functions — a silently-empty capture would make every assertion
vacuously pass.

`scripts/` is not compiled by `tsc`, so the browser file is read from the repo root
four levels above `dist/server/aquabutler/__tests__/`.

### One realm quirk worth knowing

The browser side runs inside a `vm` sandbox and therefore builds its objects with a
**different `Object.prototype`** than the server side. `assert.deepEqual` rejects
cross-realm objects on prototype identity alone, even when the structure and every
value are identical. The cross-side comparisons therefore use `JSON.stringify`
equality — which is also the semantically correct comparison, because JSON is the wire
format the two sides actually agree on (the browser receives the server's JSON over
the socket).

## Operation

The test runs as part of the normal gate:

```bash
npm test
```

which is `npm run build` (tsc) → `npm run check:css` → `node --test
dist/server/aquabutler/__tests__/*.test.js`.

To run only this file:

```bash
npm run build
node --test dist/server/aquabutler/__tests__/auditRedaction.test.js
```

The eight test cases are:

| Test | Asserts |
|---|---|
| `both sides use a byte-identical sensitive-key pattern` | The two `SENSITIVE_KEY_PATTERN` sources match byte for byte. |
| `every alternative in the pattern is classified identically` | Every alternative parsed from the pattern, in seven separator/casing forms, classifies the same on both sides. |
| `server and browser agree on key classification` | 62 hand-picked keys — sensitive and near-miss negative — classify identically and as intended. |
| `server and browser agree on redacted values` | 15 value shapes (digests, short values, empty, null, number, boolean) redact identically. |
| `server and browser agree on nested params redaction` | A nested bag with secrets at three depths plus arrays redacts to identical JSON. |
| `sensitive values are actually redacted (both sides)` | Redaction is not vacuous — the digest body does not survive. |
| `negative keys pass through untouched (both sides)` | Non-credential keys are not altered. |
| `server redaction does not mutate its input` | `redactAuditParams` returns a copy. |

### Verified behaviour

Baseline before this change was **84/84**. After:

```
1..92
# tests 92
# suites 0
# pass 92
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 771.470926
```

### The guard was proved to actually fire

A test that passes on everything is not a guard. Two deliberate drifts were injected
into `scripts/aquabutler/widgets/auditLog.js` and the suite was re-run:

| Injected drift | Result |
|---|---|
| `nonce` added to the browser's key pattern only | **FAILED** — `both sides use a byte-identical sensitive-key pattern`, printing both pattern sources |
| `FINGERPRINT_EDGE` changed `4` → `6` (pattern untouched) | **FAILED** — `server and browser agree on redacted values` and `...on nested params redaction` |

Note the second row: the pattern test correctly stayed **green** (the pattern really
was identical) while the behavioural tests caught the fingerprint-length divergence.
The layers are independent, which is what makes them useful.

An earlier draft of the test used only a hand-written key corpus, and the `nonce`
drift slipped past it — the corpus did not contain that key. That is why the corpus is
now partly **generated from the pattern itself**, so a new alternative cannot be added
to one side without the test noticing.

**The two sides did not disagree.** Across 62 hand-picked keys, 15 value shapes and a
nested params bag, the server and browser implementations produced identical output.
The gap was purely a missing test.

## Configuration

**None.** The change is a test file plus one `export` keyword on an existing constant.

`SENSITIVE_KEY_PATTERN` is now exported from `server/aquabutler/redact.ts` so the
test can compare its `.source` against the browser's copy. The constant's value is
unchanged, so no behaviour moves.

## Troubleshooting

**`the browser's SENSITIVE_KEY_PATTERN has drifted from the server's.`**
The two copies of the rule have drifted. The failure message prints both sources.
Update **both** — `server/aquabutler/redact.ts` and
`scripts/aquabutler/widgets/auditLog.js` — and make them byte-identical. Do not
"fix" the test by loosening it.

**`server and browser disagree on key "<key>"`.**
Same root cause, caught one level down: the two sides classify a key differently.
The message names the key and both verdicts.

**`Could not find the IIFE tail "})(jQuery);"`.**
`scripts/aquabutler/widgets/auditLog.js` was restructured and the export hook no
longer applies. Update the loader in the test to match the new shape. This failure is
deliberate — it prevents the browser helpers from being silently uncaptured, which
would make every cross-side assertion pass vacuously.

**`Browser redaction helpers were not captured`.**
Same class of problem, caught by the post-load type check rather than by the anchor.

**The browser file is not found.**
`scripts/` is not compiled by `tsc`, so the test reads it from the repo root
(`../../../../scripts/aquabutler/widgets/auditLog.js` relative to
`dist/server/aquabutler/__tests__/`). If the test is run from an unexpected location,
that path will not resolve.

**A cross-side comparison fails with "same structure but are not reference-equal".**
You have used `assert.deepEqual` across the `vm` realm boundary. Use `JSON.stringify`
equality instead — see [One realm quirk worth knowing](#one-realm-quirk-worth-knowing).

## Dependencies

| Dependency | Role |
|---|---|
| `node:test` | Test runner (already used by every other file in `__tests__/`). |
| `node:vm` | Sandbox for evaluating the browser widget. |
| `node:fs`, `node:path` | Reading the browser widget from the repo root. |
| `node:assert/strict` | Assertions. |

No new npm dependency. No new build step. `npm test` is unchanged.

## See Also

- `server/aquabutler/redact.ts` — the server implementation; its docstring names this
  test.
- `scripts/aquabutler/widgets/auditLog.js` — the browser mirror.
- `server/aquabutler/api.ts` — the four surfaces that call the redaction helpers.
- `docs/wiki/2026-11-30-dashpanel-tabbed-navigation.md` — the preceding dashPanel
  change, which landed the SCSS build guard wired into `npm test`.
- `~/AquaButler-Server/docs/wiki/mqtt-topic-schema.md` v1.0 §
  `pool/<id>/command/service/set` — the `pin_hash` derivation the redaction protects.
- Kanban `t_ef7a57fc` — the parent defect card (7 verified AquaButler defects);
  `t_43ec45fa` is this phase.

## Kanban trail

- **Card:** `t_43ec45fa` (aquabutlers board) — "dashPanel: add missing
  auditRedaction.test.ts cross-side check".
- **Parent:** `t_ef7a57fc` — the 7 verified AquaButler defects (done). PR #6.
- **Base:** `ff2871f` on `fix/aquabutler-7-defects-t_ef7a57fc`.
- **Push target:** `ultron-aquabutler/Controller-dashPanel` (the `origin` fork).
  Never push to `brydenver2`.
- **Note:** the card's body referred to `scripts/aquabutler/__tests__/domShim.js` and
  `scripts/aquabutler/__tests__/_contrastdump.js` as existing test helpers. They do
  not exist — not on this branch, not on `origin/master`, and not anywhere in the
  repository's history. The loader in this test is therefore new, and is written to
  fail loudly rather than silently pass if the browser widget's shape changes.
