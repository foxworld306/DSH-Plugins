/**
 * P2 — outbound telemetry redaction (PRD §6 P2).
 *
 * Mount point: the `session-telemetry/record` waterfall (host
 * `dsh-session-telemetry\lib\index.js:161-162` — the coordinator's `redact()`
 * is exactly `ctx.waterfall("session-telemetry/record", record, () => record)`
 * inside its containment, so a throwing listener withholds that one record
 * fail-closed and never reaches the agent loop). The host ships NO rules of
 * its own (docs\subsystems\session-telemetry.zh.md:142-144), so this plugin
 * is the only listener on this deployment: with it enabled, every exported
 * copy is redacted; the canonical session log is never rewritten by us.
 *
 * Record shape (dsh-session-telemetry\src\index.ts:65-91):
 *   { sourceEvent?: {sessionId, envelope(no data)}, channel: 'ledger'|'ops',
 *     time, severity, attributes: Record<string,string|number>, body: unknown }
 *
 * Discipline (same as P3, stricter where it matters):
 *   - Shared patterns from ./scan.js (single source, no drift); 8 classes.
 *   - Replace with a fixed placeholder `[REDACTED]` — for EXPORTED data we
 *     do not even keep the first3…last2 preview (mask() is for on-screen
 *     display only; a partial preview of a leaked key is still a partial
 *     leak).
 *   - The record is never mutated: a new object is returned, unchanged
 *     subtrees are shared by reference (we never write to any of it).
 *   - Metadata: when >0 values were redacted, one extra attribute
 *     `dsh-sec.redacted = "<count>"` is added to the copy (existence =
 *     "redaction happened", value = how many).
 *   - Pure function, no I/O, no logging (the host-side listener logs).
 */
import {
  RE_SK, RE_KEY_ASSIGN, RE_BEARER, RE_DSN, RE_PKEY, RE_CLOUD_AK,
  RE_EMAIL, RE_CN_PHONE,
} from "./scan.js";

export const PLACEHOLDER = "[REDACTED]";

function shannon(s) {
  const freq = new Map();
  for (const ch of s) freq.set(ch, (freq.get(ch) || 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

const RE_ENTROPY = /\b[A-Za-z0-9_-]{32,128}\b/g;

/**
 * Redact one string. Returns the new string (or the same reference when
 * nothing matched — callers rely on identity for change detection) and
 * records per-class hits into `counts`.
 * @param {string} s
 * @param {Object<string, number>} counts
 */
function redactString(s, counts) {
  if (typeof s !== "string" || s.length < 8) return s;
  let out = s;
  const bump = (cat) => { counts[cat] = (counts[cat] || 0) + 1; };

  // Order matters: assignment pattern first so `API_KEY: "sk-…"` is eaten
  // whole; the sk- pass then cannot re-match the already-replaced value.
  out = out.replace(new RegExp(RE_KEY_ASSIGN.source, "g"), (m, prefix) => {
    bump("api-key-assign");
    return prefix + PLACEHOLDER;
  });
  out = out.replace(new RegExp(RE_SK.source, "g"), () => { bump("openai-key"); return PLACEHOLDER; });
  out = out.replace(new RegExp(RE_BEARER.source, "g"), () => { bump("bearer"); return PLACEHOLDER; });
  out = out.replace(new RegExp(RE_DSN.source, "g"), () => { bump("dsn"); return PLACEHOLDER; });
  out = out.replace(new RegExp(RE_PKEY.source, "g"), () => { bump("private-key"); return PLACEHOLDER; });
  out = out.replace(new RegExp(RE_CLOUD_AK.source, "g"), () => { bump("cloud-ak"); return PLACEHOLDER; });
  out = out.replace(new RegExp(RE_EMAIL.source, "g"), () => { bump("contact"); return PLACEHOLDER; });
  out = out.replace(new RegExp(RE_CN_PHONE.source, "g"), () => { bump("contact"); return PLACEHOLDER; });
  // high-entropy blobs (base64url 32–128, entropy >= 4.0): run last so the
  // concrete classes have already claimed their spans.
  out = out.replace(new RegExp(RE_ENTROPY.source, "g"), (tok) => {
    if (tok.length < 32 || tok.includes("@")) return tok;
    if (shannon(tok) < 4.0) return tok;
    bump("high-entropy");
    return PLACEHOLDER;
  });
  return out;
}

/**
 * Walk any JSON-serializable value; redact every string; return a new
 * structure where changed nodes are copies and unchanged nodes keep their
 * reference. Never mutates the input.
 * @param {*} v
 * @param {Object<string, number>} counts
 */
function walk(v, counts) {
  if (typeof v === "string") return redactString(v, counts);
  if (Array.isArray(v)) {
    let changed = false;
    const out = v.map((x) => {
      const nx = walk(x, counts);
      if (nx !== x) changed = true;
      return nx;
    });
    return changed ? out : v;
  }
  if (v !== null && typeof v === "object") {
    let changed = false;
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      const nv = walk(val, counts);
      if (nv !== val) changed = true;
      out[k] = nv;
    }
    return changed ? out : v;
  }
  return v;
}

/**
 * Redact one session-telemetry record (see header for the shape).
 * @param {object} record the candidate record (already the host's own copy)
 * @returns {{record: object, redacted: number, counts: Object<string, number>}}
 *   `record` is a new object when anything changed, the same reference when
 *   clean (identity is meaningful to the caller).
 */
export function redactRecord(record) {
  const counts = {};
  if (record === null || typeof record !== "object") {
    return { record, redacted: 0, counts };
  }
  const body = walk(record.body, counts);
  const attrsIn = (record.attributes && typeof record.attributes === "object") ? record.attributes : {};
  let attrChanged = false;
  const attrs = {};
  for (const [k, v] of Object.entries(attrsIn)) {
    const nv = typeof v === "string" ? redactString(v, counts) : v;
    if (nv !== v) attrChanged = true;
    attrs[k] = nv;
  }
  let total = 0;
  for (const n of Object.values(counts)) total += n;
  if (total === 0 && body === record.body && !attrChanged) {
    return { record, redacted: 0, counts };
  }
  const out = { ...record, body, attributes: attrs };
  if (total > 0) out.attributes = { ...attrs, "dsh-sec.redacted": String(total) };
  return { record: out, redacted: total, counts };
}
