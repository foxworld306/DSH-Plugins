/**
 * P4 — credential hygiene check.
 *
 * Cross-references the CURRENT credential values (read from
 * $DSH_HOME/.credentials.yaml) against every DSH data surface the P3
 * scanner covers. A value that still appears in historical files is
 * reported as "seen in N files · last seen <date>". The UI renders the
 * finding and offers a copy-paste rotation request (built client-side
 * from i18n strings — the host stays locale-free; this plugin NEVER
 * performs the rotation itself).
 *
 * Discipline (PRD §6 P4 + audit threat model):
 *   - Credential values are read into memory for the duration of one
 *     check only. They are NEVER written to disk by this module, NEVER
 *     included in the response (only the first-3…last-2 mask), and never
 *     logged.
 *   - Matching is by EXACT value (text.includes(value)) inside memory.
 *     The PRD's first-4/last-4 fingerprint was a conservative assumption;
 *     exact matching is strictly more precise and still never persists
 *     the value (deviation recorded in the delivery report).
 *   - Values shorter than 8 characters are NOT matched (a short exact
 *     substring is meaningless and noisy) — reported as "tooShort".
 *   - The credentials file itself is excluded from the hit count: a hit
 *     there is expected, that is where the value lives.
 *   - Read-only: this module never writes anything. It does not depend
 *     on a P3 scan having run (standalone pass over the same surfaces),
 *     which is more robust than the PRD's "waiting for first scan" gate.
 *   - "last seen" is the mtime of the newest file that contains the
 *     value — an honest proxy for "when the file the value sits in was
 *     last written".
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { mask, listTargets, readFrame } from "./scan.js";

export const MIN_MATCH_LEN = 8;

/**
 * Run the hygiene check.
 * @param {object} deps
 * @param {string} deps.dshHome
 * @param {string} deps.credentialsFile
 * @param {number} deps.maxBytes per-file decompressed cap (bytes)
 * @returns {Promise<object>} report — contains NO raw credential value
 */
export async function runHygiene(deps) {
  const require = createRequire(import.meta.url);
  const yamlMod = require("yaml");
  const checkedAt = new Date().toISOString();
  const empty = { ok: true, noCredentials: true, refs: [], skippedShort: [] };

  if (!existsSync(deps.credentialsFile)) return { checkedAt, ...empty };
  let doc;
  try {
    doc = yamlMod.parse(readFileSync(deps.credentialsFile, "utf8"));
  } catch {
    return { checkedAt, ok: false, code: "hygiene-bad-doc", refs: [], skippedShort: [] };
  }
  const refs = doc && doc.refs && typeof doc.refs === "object" ? doc.refs : {};
  const names = Object.keys(refs);
  if (names.length === 0) return { checkedAt, ...empty };

  const watch = names.filter((n) => String(refs[n]).length >= MIN_MATCH_LEN);
  const skippable = names.filter((n) => String(refs[n]).length < MIN_MATCH_LEN);
  /** @type {Map<string, {sessions: number, files: string[]}>} */
  const hits = new Map(watch.map((n) => [n, { sessions: 0, files: [] }]));
  /** @type {Map<string, number>} rel → mtimeMs of the first hit */
  const mtimeByRel = new Map();

  const targets = listTargets(deps.dshHome).filter((t) => t.kind !== "credentials");
  for (const t of targets) {
    const r = await readFrame(t.abs, deps.maxBytes);
    if (r.skipped) continue;
    const text = r.text;
    let anyHit = false;
    for (const n of watch) {
      if (text.includes(String(refs[n]))) {
        anyHit = true;
        const h = hits.get(n);
        h.files.push(t.rel);
        if (t.kind === "session") h.sessions += 1;
      }
    }
    if (anyHit) {
      try {
        mtimeByRel.set(t.rel, statSync(t.abs).mtimeMs);
      } catch {
        /* file vanished mid-scan; mtime is optional */
      }
    }
  }

  return {
    checkedAt,
    ok: true,
    noCredentials: false,
    refs: names.map((n) => {
      const h = hits.get(n);
      let lastSeen = null;
      if (h && h.files.length > 0) {
        let max = 0;
        for (const rel of h.files) {
          const m = mtimeByRel.get(rel) || 0;
          if (m > max) max = m;
        }
        if (max > 0) lastSeen = new Date(max).toISOString();
      }
      return {
        ref: n,
        masked: mask(String(refs[n])),
        tooShort: skippable.includes(n),
        sessions: h ? h.sessions : 0,
        files: h ? h.files.slice(0, 10) : [],
        moreFiles: h && h.files.length > 10 ? h.files.length - 10 : 0,
        lastSeen,
      };
    }),
    skippedShort: skippable,
  };
}
