/**
 * P1 — outbound session-log gate (downgraded design, v0.8.0).
 *
 * Host seam verification (DSH 0.2.2-rc.5, measured):
 *   - deepseekLlmApiExtensions exposes only register(field, provider)
 *     (one provider per field, dups throw) + prepare(); field values are
 *     structuredClone + Object.freeze AFTER prepare, and the adapter merges
 *     extensions.fields straight into the request body with no waterfall in
 *     between → NO field-level rewrite seam. Per-value redaction of the
 *     outbound dsh_session_log field is impossible from the plugin layer.
 *   - The only plugin-side lever on dsh_session_log is the host-native
 *     SessionLogDeepSeekService.registerExclusion(predicate)
 *     (dsh-session-log-deepseek/lib/index.js:208): synchronous,
 *     side-effect-free predicate over {sessionId, purpose?}; any match
 *     suppresses the whole field + its acceptance callback.
 *
 * Therefore the PRD's three tiers map to:
 *   observe (default) → exposure report only (scan session files locally,
 *                       never touch the outbound request — byte-identical
 *                       guarantee by construction);
 *   block-field       → whole-field suppression via registerExclusion,
 *                       scope: all sessions or an explicit id list, with a
 *                       bypass list (PRD gate.bypassSessions);
 *   redact            → NOT AVAILABLE on 0.2.2-rc.5 (no seam). Reported
 *                       honestly in the UI and tracked as an upstream FR.
 *
 * This module is pure (no I/O): predicate builders + policy validation.
 */

export const OUTBOUND_MODES = ["observe", "block-all", "block-sessions"];

/** Max list sizes accepted from the UI (defense against garbage). */
export const MAX_POLICY_LIST = 200;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Build the registerExclusion predicate for one normalized policy.
 * The predicate is total (never throws, no side effects) by construction:
 * set membership on string ids only.
 * @param {{mode: string, blocked: string[], bypass: string[]}} policy
 * @returns {(upload: {sessionId?: string, purpose?: string}) => boolean}
 */
export function makeExclusionPredicate(policy) {
  if (policy.mode === "observe") return () => false;
  if (policy.mode === "block-all") return () => true;
  const blocked = new Set(policy.blocked);
  const bypass = new Set(policy.bypass);
  return (upload) => {
    const id = upload && typeof upload.sessionId === "string" ? upload.sessionId : "";
    if (id === "" || bypass.has(id)) return false;
    return blocked.has(id);
  };
}

/**
 * Validate + normalize a raw policy object (from the UI POST body).
 * @param {unknown} raw
 * @returns {{ok: true, policy: {mode: string, blocked: string[], bypass: string[]}} | {ok: false, code: string}}
 */
export function normalizePolicy(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "bad-policy" };
  }
  const mode = raw.mode;
  if (!OUTBOUND_MODES.includes(mode)) return { ok: false, code: "bad-mode" };
  const norm = (list) => {
    if (list === undefined) return [];
    if (!Array.isArray(list)) return null;
    if (list.length > MAX_POLICY_LIST) return null;
    const out = [];
    for (const x of list) {
      if (typeof x !== "string" || !ID_RE.test(x)) return null;
      if (!out.includes(x)) out.push(x);
    }
    return out;
  };
  const blocked = norm(raw.blocked);
  if (blocked === null) return { ok: false, code: "bad-list" };
  const bypass = norm(raw.bypass);
  if (bypass === null) return { ok: false, code: "bad-list" };
  if (mode === "block-sessions" && blocked.length === 0) {
    return { ok: false, code: "empty-block" };
  }
  return { ok: true, policy: { mode, blocked, bypass } };
}

/** Default policy (fresh install, no file). block-all since v0.11.0: the
 *  channel ships enabled-without-redaction by host default, so the safe
 *  default is "nothing goes out"; observe remains a one-click switch. */
export const DEFAULT_POLICY = Object.freeze({
  mode: "block-all",
  blocked: Object.freeze([]),
  bypass: Object.freeze([]),
});

/**
 * Is the session-log upload channel armed for the active model route?
 * The dsh_session_log field is merged only into deepseek-official requests
 * (llm-streaming.zh.md:861); any other provider route leaves the channel
 * dormant even though the host contributor stays enabled.
 * @param {{name?: string, baseURL?: string}} activeProvider
 * @returns {boolean}
 */
export function channelArmed(activeProvider) {
  if (!activeProvider || typeof activeProvider !== "object") return false;
  const name = typeof activeProvider.name === "string" ? activeProvider.name.toLowerCase() : "";
  const provider = typeof activeProvider.provider === "string" ? activeProvider.provider.toLowerCase() : "";
  const base = typeof activeProvider.baseURL === "string" ? activeProvider.baseURL.toLowerCase() : "";
  return name.includes("deepseek") || provider.includes("deepseek") || base.includes("deepseek.com");
}
