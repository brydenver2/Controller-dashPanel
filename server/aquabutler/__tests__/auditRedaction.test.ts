/**
 * Cross-side redaction agreement check: server TypeScript vs browser JavaScript.
 *
 * Why this file exists
 * --------------------
 * Credential redaction is implemented TWICE:
 *
 *   - server side: `server/aquabutler/redact.ts` (TypeScript)
 *   - browser side: `scripts/aquabutler/widgets/auditLog.js` (plain JS, an
 *     IIFE that the browser loads directly — it cannot import the server
 *     module)
 *
 * Both implementations are wired into real surfaces:
 *
 *   | surface                                | wired at                       |
 *   |----------------------------------------|--------------------------------|
 *   | `GET /aquabutler/audit` (REST)         | `server/aquabutler/api.ts`     |
 *   | `GET /aquabutler/audit.csv` (export)   | `server/aquabutler/api.ts`     |
 *   | live push (WebSocket)                 | `server/aquabutler/api.ts`     |
 *   | browser audit-log widget               | `scripts/aquabutler/widgets/auditLog.js` |
 *
 * The server's docstring names THIS file as the thing that keeps the two
 * sides in sync:
 *
 *   server/aquabutler/redact.ts
 *     "keep the two in sync — `server/aquabutler/__tests__/auditRedaction.test.ts`
 *      asserts both sides agree"
 *
 * If one side gains a credential-bearing key and the other does not, the
 * credential leaks silently on exactly one surface. This file is the pin.
 *
 * How the browser side is loaded
 * ------------------------------
 * `auditLog.js` is an IIFE whose internals are private and whose outer body
 * expects `jQuery` and `window` to exist. Rather than standing up a DOM, the
 * loader:
 *
 *   1. reads the file from disk,
 *   2. evaluates it in a `vm` sandbox with a minimal jQuery/window stub so the
 *      module body can run far enough to be observable, and
 *   3. re-evaluates the source with a small, explicit export hook appended to
 *      the IIFE so `isSensitiveKey` / `redactValue` / `redactParams` can be
 *      captured.
 *
 * The hook is anchored on the IIFE's closing `})(jQuery);` so it fails loudly
 * if the browser file is restructured — a silently-empty capture would make
 * every assertion vacuously pass.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vm from "node:vm";

import { redactAuditParams, redactValue, isSensitiveKey } from "../redact";
import { SENSITIVE_KEY_PATTERN } from "../redact";

/* ------------------------------------------------------------------ *
 * Browser-side loader
 * ------------------------------------------------------------------ */

/**
 * The browser widget lives in `scripts/`, which tsc does NOT compile into
 * `dist/`. This test runs from `dist/server/aquabutler/__tests__/`, so the
 * browser source is four levels up from the repo root.
 */
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const BROWSER_WIDGET = path.join(
  REPO_ROOT,
  "scripts/aquabutler/widgets/auditLog.js",
);

interface BrowserRedaction {
  isSensitiveKey(key: string): boolean;
  redactValue(value: unknown): string;
  redactParams(params: unknown): unknown;
  /** The raw source of the browser side's sensitive-key pattern. */
  patternSource(): string;
}

/** Minimal jQuery stub — enough for the widget's module body to evaluate. */
function jqueryStub(): unknown {
  const chain: Record<string, unknown> = {};
  const methods = [
    "text", "html", "append", "find", "empty", "attr", "addClass",
    "removeClass", "prop", "on", "each", "click", "val",
  ];
  for (const m of methods) chain[m] = () => chain;
  chain.length = 0;
  return () => chain;
}

/**
 * Evaluate `auditLog.js` and pull its private redaction helpers out.
 */
function loadBrowserRedaction(): BrowserRedaction {
  const src = fs.readFileSync(BROWSER_WIDGET, "utf8");

  // Anchor on the IIFE tail. If the browser file is restructured, the anchor
  // stops matching and this throws instead of returning empty functions.
  const anchor = /\n\}\)\(jQuery\);?\s*$/;
  if (!anchor.test(src)) {
    throw new Error(
      `Could not find the IIFE tail "})(jQuery);" in ${BROWSER_WIDGET}. ` +
        `The browser redaction helpers could not be captured — the export ` +
        `hook no longer applies. Update this loader to match the new shape.`,
    );
  }

  const withHook = src.replace(
    anchor,
    "\n  globalThis.__aqbBrowserRedaction = { isSensitiveKey, redactValue, redactParams, patternSource: function () { return SENSITIVE_KEY_PATTERN.source; } };\n})(jQuery);",
  );

  const sandbox: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    Object,
    Array,
    JSON,
    String,
    Number,
    Boolean,
    Date,
    Math,
    RegExp,
    Error,
    Promise,
    window: { AquaButlerBus: undefined },
    jQuery: jqueryStub(),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  // First pass: run the untouched module so any syntax error surfaces here.
  vm.runInContext(src, sandbox);
  // Second pass: run it with the export hook so the helpers are reachable.
  vm.runInContext(withHook, sandbox);

  const captured = sandbox.__aqbBrowserRedaction as BrowserRedaction | undefined;
  if (
    !captured ||
    typeof captured.isSensitiveKey !== "function" ||
    typeof captured.redactValue !== "function" ||
    typeof captured.redactParams !== "function"
  ) {
    throw new Error(
      `Browser redaction helpers were not captured from ${BROWSER_WIDGET}. ` +
        `Captured: ${JSON.stringify(Object.keys(captured ?? {}))}`,
    );
  }
  return captured;
}

const browser = loadBrowserRedaction();

/* ------------------------------------------------------------------ *
 * Key corpus
 * ------------------------------------------------------------------ */

/**
 * Keys the two sides must classify IDENTICALLY.
 *
 * `sensitive` = expected to be redacted on both sides.
 * The negative entries are the important half of the file: a rule that
 * over-matches (`hashes`, `secretary`, `tokenizer`, `pinned`) silently
 * destroys audit data, which is just as bad as a leak.
 */
const KEY_CORPUS: ReadonlyArray<{ key: string; sensitive: boolean; why: string }> = [
  // --- credential-derived: must be redacted on both sides ---
  { key: "pin_hash", sensitive: true, why: "the original defect — sha256 of the service-mode PIN" },
  { key: "hash", sensitive: true, why: "bare digest" },
  { key: "user_hash", sensitive: true, why: "digest of a user credential" },
  { key: "salt_hash", sensitive: true, why: "digest" },
  { key: "secret", sensitive: true, why: "credential" },
  { key: "client_secret", sensitive: true, why: "credential" },
  { key: "token", sensitive: true, why: "credential" },
  { key: "access_token", sensitive: true, why: "credential" },
  { key: "refresh_token", sensitive: true, why: "credential" },
  { key: "session_token", sensitive: true, why: "credential" },
  { key: "password", sensitive: true, why: "credential" },
  { key: "passwd", sensitive: true, why: "credential" },
  { key: "credential", sensitive: true, why: "credential" },
  { key: "apikey", sensitive: true, why: "credential" },
  { key: "api_key", sensitive: true, why: "credential" },
  { key: "apiKey", sensitive: true, why: "credential (camelCase, no separator)" },
  { key: "pin", sensitive: true, why: "the service-mode PIN itself" },
  { key: "pin_code", sensitive: true, why: "the service-mode PIN itself" },
  { key: "pool_pin", sensitive: true, why: "the service-mode PIN itself" },
  { key: "my_pin", sensitive: true, why: "prefixed PIN" },
  { key: "key_pin", sensitive: true, why: "suffixed PIN" },
  { key: "x-pin", sensitive: true, why: "hyphen-separated PIN" },
  { key: "x-pin-x", sensitive: true, why: "hyphen-separated PIN" },
  { key: "pin.x", sensitive: true, why: "dot-separated PIN" },
  { key: "x.pin", sensitive: true, why: "dot-separated PIN" },
  { key: "HASH", sensitive: true, why: "case-insensitive" },
  { key: "Pin", sensitive: true, why: "case-insensitive" },
  { key: "pIn", sensitive: true, why: "case-insensitive" },
  { key: "PIN", sensitive: true, why: "case-insensitive" },

  // --- negative: must pass through untouched on both sides ---
  { key: "mode", sensitive: false, why: "service mode, not a credential" },
  { key: "pool_id", sensitive: false, why: "identifier" },
  { key: "action", sensitive: false, why: "audit action name" },
  { key: "ts", sensitive: false, why: "timestamp" },
  { key: "duration_s", sensitive: false, why: "measurement" },
  { key: "value", sensitive: false, why: "measurement" },
  { key: "temperature", sensitive: false, why: "measurement" },
  { key: "ph", sensitive: false, why: "measurement" },
  { key: "salt", sensitive: false, why: "a salt is not a secret" },
  { key: "email", sensitive: false, why: "not credential-derived" },
  { key: "username", sensitive: false, why: "not credential-derived" },
  { key: "customer_id", sensitive: false, why: "identifier" },
  { key: "device_id", sensitive: false, why: "identifier" },
  { key: "serial", sensitive: false, why: "identifier" },
  { key: "mac_address", sensitive: false, why: "identifier" },
  { key: "topic", sensitive: false, why: "MQTT topic" },
  { key: "level", sensitive: false, why: "log level" },
  { key: "source", sensitive: false, why: "audit source" },
  { key: "user_id", sensitive: false, why: "audit actor" },
  { key: "outcome", sensitive: false, why: "audit outcome" },
  { key: "error", sensitive: false, why: "error text" },

  // --- near-miss negatives: substring of a sensitive word, but not one ---
  { key: "hashes", sensitive: false, why: "plural form is not the credential" },
  { key: "secretary", sensitive: false, why: "contains 'secret' but is not a credential" },
  { key: "tokenizer", sensitive: false, why: "contains 'token' but is not a credential" },
  { key: "pinned", sensitive: false, why: "contains 'pin' but is not a credential" },
  { key: "pins", sensitive: false, why: "plural form is not the credential" },
  { key: "passwordless", sensitive: false, why: "contains 'password' but is not a credential" },
  { key: "apikeys", sensitive: false, why: "plural form is not the credential" },
  { key: "credentials", sensitive: false, why: "plural form is not the credential" },
  { key: "api-key", sensitive: false, why: "hyphen form is not in the rule (api_key is)" },
  { key: "api.key", sensitive: false, why: "dot form is not in the rule (api_key is)" },
  { key: "x-api-key", sensitive: false, why: "hyphen form is not in the rule" },
];

/* ------------------------------------------------------------------ *
 * Value corpus
 * ------------------------------------------------------------------ */

/** Values that must fingerprint identically on both sides. */
const VALUE_CORPUS: ReadonlyArray<{ value: unknown; why: string }> = [
  {
    value: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    why: "the real pin_hash shape",
  },
  { value: "argon2$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$abcdefghijklmnop", why: "another hash scheme" },
  { value: "plainsecretvalue", why: "no scheme prefix" },
  { value: "tok_abcdefghijklmnopqrstuvwxyz", why: "token-shaped" },
  { value: "abcdefghijklmnop", why: "exactly 16 chars — head+tail cover it" },
  { value: "abcdefghijk", why: "11 chars — one char more than the short-value floor" },
  { value: "abcdefghij", why: "10 chars — the short-value floor (FINGERPRINT_EDGE*2+1)" },
  { value: "abcdefghi", why: "9 chars — too short to fingerprint" },
  { value: "abcde", why: "5 chars" },
  { value: "abc", why: "3 chars" },
  { value: "", why: "empty string" },
  { value: null, why: "null" },
  { value: undefined, why: "undefined" },
  { value: 1234567890, why: "number" },
  { value: true, why: "boolean" },
];

/* ------------------------------------------------------------------ *
 * Tests
 * ------------------------------------------------------------------ */

test("auditRedaction: both sides use a byte-identical sensitive-key pattern", () => {
  // This is the cheapest and sharpest form of the cross-side check: the
  // browser cannot import the server module, so the pattern is duplicated
  // by hand in `scripts/aquabutler/widgets/auditLog.js`. If the two copies
  // drift — even by one alternative — the two sides will classify some key
  // differently, and one surface will leak what the other redacts.
  //
  // Comparing the raw `.source` catches that drift immediately, without
  // having to guess which key would expose it.
  assert.equal(
    browser.patternSource(),
    SENSITIVE_KEY_PATTERN.source,
    "the browser's SENSITIVE_KEY_PATTERN has drifted from the server's.\n" +
      `  server:  ${SENSITIVE_KEY_PATTERN.source}\n` +
      `  browser: ${browser.patternSource()}\n` +
      "Update BOTH copies (server/aquabutler/redact.ts and " +
      "scripts/aquabutler/widgets/auditLog.js) — they must stay identical.",
  );
});

test("auditRedaction: every alternative in the pattern is classified identically", () => {
  // Derived from the pattern itself rather than from a hand-written list,
  // so a newly-added alternative is covered automatically the moment either
  // side's pattern changes.
  const alternatives = SENSITIVE_KEY_PATTERN.source.match(/\(([^)]*)\)/)?.[1] ?? "";
  const words = alternatives
    .split("|")
    .map((w) => w.trim())
    .filter((w) => w.length > 0);

  assert.ok(words.length > 0, "could not parse the pattern's alternatives");

  for (const word of words) {
    // Exercise each alternative on its own, and in separator-joined forms.
    const forms = [
      word,
      `x_${word}`,
      `${word}_x`,
      `x-${word}`,
      `${word}.x`,
      word.toUpperCase(),
      `${word}s`, // plural — must NOT be sensitive
    ];

    for (const key of forms) {
      const s = isSensitiveKey(key);
      const b = browser.isSensitiveKey(key);
      assert.equal(
        s,
        b,
        `server and browser disagree on key "${key}" (alternative "${word}"): ` +
          `server=${s} browser=${b}`,
      );
    }
  }
});

test("auditRedaction: server and browser agree on key classification", () => {
  for (const { key, sensitive, why } of KEY_CORPUS) {
    const s = isSensitiveKey(key);
    const b = browser.isSensitiveKey(key);

    // The headline assertion: the two sides must classify identically.
    assert.equal(
      s,
      b,
      `server and browser disagree on key "${key}" (${why}): ` +
        `server=${s} browser=${b}`,
    );

    // And the classification must be the one the rule intends.
    assert.equal(
      s,
      sensitive,
      `key "${key}" (${why}): expected sensitive=${sensitive}, both sides say ${s}`,
    );
  }
});

test("auditRedaction: server and browser agree on redacted values", () => {
  for (const { value, why } of VALUE_CORPUS) {
    const s = redactValue(value);
    const b = browser.redactValue(value);

    assert.equal(
      s,
      b,
      `server and browser disagree redacting ${JSON.stringify(value)} (${why}): ` +
        `server=${JSON.stringify(s)} browser=${JSON.stringify(b)}`,
    );
  }
});

test("auditRedaction: server and browser agree on nested params redaction", () => {
  const params = {
    // sensitive — must be fingerprinted
    pin_hash: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    // sensitive, nested one level down
    nested: {
      access_token: "tok_abcdefghijklmnopqrstuvwxyz",
      // negative — must survive untouched
      temperature: 82,
      deeper: {
        client_secret: "sec_0123456789abcdef",
        // negative, nested
        ph: 7.4,
      },
    },
    // sensitive inside an array
    list: [{ password: "hunter2hunter2hunter2" }, { ok: true }],
    // negatives — must survive untouched
    mode: "service",
    pool_id: "aaaaaaaa-1111",
    nullish: null,
    num: 42,
    bool: false,
  };

  const s = redactAuditParams(params);
  const b = browser.redactParams(params);

  // Compare structurally, not with deepEqual: the browser side runs inside a
  // `vm` sandbox and therefore builds objects with a DIFFERENT
  // Object.prototype, which deepEqual rejects even when the structure and
  // every value are identical. JSON is the wire format these two sides
  // actually agree on (the browser receives the server's JSON over the
  // socket), so JSON equality is the semantically correct comparison.
  assert.equal(
    JSON.stringify(s),
    JSON.stringify(b),
    `server and browser disagree redacting a nested params bag:\n` +
      `server:  ${JSON.stringify(s)}\n` +
      `browser: ${JSON.stringify(b)}`,
  );
});

test("auditRedaction: sensitive values are actually redacted (both sides)", () => {
  // Guard against the cross-side agreement being trivially satisfied by
  // both sides passing everything through untouched.
  const params = {
    pin_hash: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    access_token: "tok_abcdefghijklmnopqrstuvwxyz",
  };

  const s = redactAuditParams(params) as Record<string, string>;
  const b = browser.redactParams(params) as Record<string, string>;

  for (const key of ["pin_hash", "access_token"]) {
    assert.notEqual(s[key], params[key as keyof typeof params], `server left ${key} whole`);
    assert.notEqual(b[key], params[key as keyof typeof params], `browser left ${key} whole`);
    assert.ok(
      !s[key].includes("0123456789abcdef0123456789abcdef"),
      `server fingerprint for ${key} leaks the digest body`,
    );
    assert.ok(
      !b[key].includes("0123456789abcdef0123456789abcdef"),
      `browser fingerprint for ${key} leaks the digest body`,
    );
  }
});

test("auditRedaction: negative keys pass through untouched (both sides)", () => {
  const params = {
    mode: "service",
    pool_id: "aaaaaaaa-1111",
    action: "service_enter",
    ts: "2026-11-30T00:00:00Z",
    temperature: 82,
    ph: 7.4,
    user_id: null,
    outcome: "executed",
    duration_s: 30,
  };

  const s = redactAuditParams(params) as Record<string, unknown>;
  const b = browser.redactParams(params) as Record<string, unknown>;

  // JSON comparison — see the note in the nested-params test: the browser
  // side's objects come from a different realm, so deepEqual would reject
  // them on prototype identity alone.
  assert.equal(
    JSON.stringify(s),
    JSON.stringify(params),
    "server must not alter a non-credential key",
  );
  assert.equal(
    JSON.stringify(b),
    JSON.stringify(params),
    "browser must not alter a non-credential key",
  );
});

test("auditRedaction: server redaction does not mutate its input", () => {
  const original = {
    pin_hash: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    mode: "service",
  };
  const snapshot = JSON.parse(JSON.stringify(original));

  redactAuditParams(original);

  assert.deepEqual(original, snapshot, "redactAuditParams mutated its argument");
});
