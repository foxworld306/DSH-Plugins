/**
 * Per-instance data directory.
 *
 * State that belongs to one credentials file (ACL state, ACL backups, vault,
 * scan results, auto-setup result, gate files, quarantine, outbound policy and
 * the sandbox temp root) is keyed by the Windows user SID that runs the
 * process and by the absolute DSH_HOME. Two DSH_HOME trees of the same
 * Windows user therefore never share "tightened" state, backups or a vault.
 *
 * Non-Windows keeps the historical single directory (unchanged behaviour).
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Normalise a DSH_HOME for keying: absolute, no trailing separator, lower-case (Windows). */
export function normalizeDshHomeForKey(dshHome) {
  let p = resolve(String(dshHome));
  p = p.replace(/[\\/]+$/, "");
  return p.toLowerCase();
}

/** Stable 24-hex key for (SID, DSH_HOME). null sid keys by DSH_HOME only. */
export function instanceKey(sid, dshHome) {
  return createHash("sha256")
    .update("dsh-sec-instance\0")
    .update(String(sid || "no-sid"))
    .update("\0")
    .update(normalizeDshHomeForKey(dshHome))
    .digest("hex")
    .slice(0, 24);
}

/**
 * @param {{home?: string, dshHome: string, sid?: string|null, windows?: boolean}} o
 * @returns {{baseDataDir: string, dataDir: string, scoped: boolean, key: string|null}}
 */
export function resolveDataDir({ home = homedir(), dshHome, sid = null, windows = platform() === "win32" } = {}) {
  const baseDataDir = join(home, ".dsh-security");
  if (!windows) return { baseDataDir, dataDir: baseDataDir, scoped: false, key: null };
  const key = instanceKey(sid, dshHome);
  return { baseDataDir, dataDir: join(baseDataDir, "instances", key), scoped: true, key };
}

/**
 * Files copied from the old single ~/.dsh-security into a per-instance dir
 * on first use. The old files are left in place (safety copy, never deleted).
 * sandbox-temp/ is deliberately NOT copied: old sandbox directories belong to
 * the previous temp root and must not be adopted by another DSH_HOME.
 */
export const LEGACY_DATA_FILES = [
  "acl-state.json",
  "acl-backup.txt",
  "auto-setup.json",
  "gate-scan.json",
  "install-gate.jsonl",
  "scan-results.json",
  "scan-state.json",
  "vault.enc",
  "outbound-policy.json",
];

/**
 * Copy the legacy single-instance state into the scoped dataDir once.
 * Idempotent: existing destination files are never overwritten. Missing
 * legacy files are ignored. Returns {copied: string[], skipped: string[]}.
 */
export function migrateLegacyDataDir({ baseDataDir, dataDir, log = null }) {
  const result = { copied: [], skipped: [] };
  if (!baseDataDir || !dataDir) return result;
  mkdirSync(dataDir, { recursive: true });
  const marker = join(dataDir, ".legacy-migrated.json");
  if (existsSync(marker)) return result; // migration already done for this instance
  for (const name of LEGACY_DATA_FILES) {
    const src = join(baseDataDir, name);
    const dst = join(dataDir, name);
    try {
      if (!existsSync(src) || existsSync(dst)) { result.skipped.push(name); continue; }
      const st = statSync(src);
      if (!st.isFile()) { result.skipped.push(name); continue; }
      copyFileSync(src, dst);
      result.copied.push(name);
    } catch (err) {
      result.skipped.push(name);
      if (log) log.warn("dsh-sec: legacy data file not copied name=" + name + " code=" + ((err && err.code) || "internal"));
    }
  }
  try { writeFileSync(marker, JSON.stringify({ at: new Date().toISOString(), copied: result.copied }), "utf8"); } catch { /* retry next start */ }
  return result;
}
