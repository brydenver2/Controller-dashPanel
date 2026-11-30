/**
 * Credential-derived value redaction for audit records.
 *
 * Why this exists (defect fix 4, card t_ef7a57fc):
 *   The audit trail carries `pin_hash` — the sha256 of the service-mode
 *   PIN. It is not a plaintext credential, but it IS a
 *   credential-derived value: an attacker who also learns the PIN
 *   candidate space can confirm a guess by hashing it and comparing.
 *   The audit buffer, the `/aquabutler/audit` REST response, the
 *   `/aquabutler/audit.csv` export and the audit-log widget all used
 *   to render the complete `sha256:<64hex>` string. None of those
 *   surfaces need the full digest to do their job.
 *
 * Policy:
 *   - Any params key matching a sensitive-name pattern
 *     (`*_hash`, `*_secret`, `*_token`, `*_key`, `password`, `pin`)
 *     is replaced with a short prefix+suffix fingerprint.
 *   - The fingerprint keeps enough to correlate two records that
 *     carry the same value (`sha256:abcd…1234` == same digest) but
 *     not enough to brute-force or to replay.
 *   - Nested objects are walked so a secret buried in a sub-object is
 *     caught too.
 *
 * Cross-references:
 *   ~/AquaButler-Server/docs/wiki/mqtt-topic-schema.md v1.0
 *     §pool/<id>/command/service/set (pin_hash derivation, Option A)
 *   scripts/aquabutler/widgets/auditLog.js — the browser-side mirror
 *     of `redactAuditParams` (the client cannot import this module,
 *     so the same rules are re-implemented there; keep the two in
 *     sync — `server/aquabutler/__tests__/auditRedaction.test.ts`
 *     asserts both sides agree).
 */

/**
 * Keys whose values are credential-derived and must never be shown whole.
 *
 * Exported so `server/aquabutler/__tests__/auditRedaction.test.ts` can
 * assert that the browser side's copy of this pattern is byte-identical —
 * the browser cannot import this module, so the pattern is duplicated in
 * `scripts/aquabutler/widgets/auditLog.js` and the two must not drift.
 */
export const SENSITIVE_KEY_PATTERN =
  /(^|[_.-])(hash|secret|token|passwd|password|credential|apikey|api_key|pin)([_.-]|$)/i;

/**
 * How many leading / trailing characters of a digest to keep.
 * Four of each is enough to distinguish two records in a human
 * review without carrying the material.
 */
const FINGERPRINT_EDGE = 4;

/** Placeholder used when there is nothing safe to fingerprint. */
const REDACTED = "***";

/**
 * Redact a single sensitive scalar into a short fingerprint.
 *
 * `sha256:0123...cdef` -> `sha256:0123…cdef`
 * A short value (nothing to fingerprint safely) -> `***`.
 */
export function redactValue(value: unknown): string {
  if (value === null || value === undefined) return REDACTED;
  const s = typeof value === "string" ? value : String(value);
  if (s.length === 0) return REDACTED;

  // Keep a recognisable scheme prefix if there is one ("sha256:", "argon2:").
  const colon = s.indexOf(":");
  const scheme = colon > 0 && /^[a-z0-9]+$/i.test(s.slice(0, colon)) ? s.slice(0, colon + 1) : "";
  const body = scheme ? s.slice(scheme.length) : s;

  // Too short to fingerprint safely — redact wholesale.
  if (body.length <= FINGERPRINT_EDGE * 2 + 1) return scheme ? `${scheme}${REDACTED}` : REDACTED;

  const head = body.slice(0, FINGERPRINT_EDGE);
  const tail = body.slice(body.length - FINGERPRINT_EDGE);
  return `${scheme}${head}…${tail}`;
}

/** True if the given params key names a credential-derived value. */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

/**
 * Recursively redact sensitive values in an audit `params` object.
 * Returns a NEW object; the input is not mutated.
 *
 * Non-object input is returned unchanged (it is not a params bag).
 */
export function redactAuditParams<T>(params: T): T {
  if (params === null || typeof params !== "object") return params;
  if (Array.isArray(params)) {
    return params.map((v) => redactAuditParams(v)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (isSensitiveKey(k)) {
      out[k] = redactValue(v);
      continue;
    }
    out[k] = v !== null && typeof v === "object" ? redactAuditParams(v) : v;
  }
  return out as unknown as T;
}

/**
 * Redact an audit entry's params in place-safe fashion — returns a
 * shallow copy of the entry with its `params` redacted. Every other
 * field is passed through untouched.
 */
export function redactAuditEntry<
  T extends { params: Record<string, unknown> },
>(entry: T): T {
  return { ...entry, params: redactAuditParams(entry.params) };
}
