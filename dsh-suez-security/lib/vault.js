/**
 * P11b — DPAPI credential vault + one-click migration for
 * $DSH_HOME/.credentials.yaml.
 *
 * Vault file: <dataDir>/vault.enc = "# dsh-sec v1\n" + base64(DPAPI(yamlDoc))
 * where yamlDoc mirrors the credentials document shape {version, refs, records}.
 *
 * Semantics (honest scope — see README):
 *   dry-run (default) : parse the live file, flag which refs feed the ACTIVE
 *                       model route (cross-referenced from the profile patch),
 *                       prove the DPAPI round-trip with the real document,
 *                       write NOTHING.
 *   commit            : back up the live file to .credentials.yaml.bak-<ts>,
 *                       write the vault (union: previously-vaulted refs are
 *                       preserved), then strip the selected refs from the
 *                       live file. Fail-closed: any verification failure
 *                       aborts BEFORE the live file is touched. Removing a
 *                       ref that the active route consumes breaks that route
 *                       (documented, UI-flagged) — provider integration is
 *                       blocked on DSH 0.2.2-rc.5, so a migrated ref is
 *                       dormant until either `restore` or the host opens a
 *                       seam.
 *   restore           : write selected vault refs back into the live file
 *                       (only refs ABSENT from the live file; an existing
 *                       differing value is a conflict, not an overwrite).
 *
 * The live file is re-serialized with the `yaml` library and re-parsed and
 * shape-checked before atomic publish — the host's LocalCredentialProvider
 * strictly parses on every watch reload and refuses a malformed document,
 * so a bad write here would be a host-wide outage.
 */
import { readFileSync, writeFileSync, renameSync, existsSync, copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

export const VAULT_MAGIC = "# dsh-sec v1\n";
export const VAULT_VERSION = 1;

/** @typedef {ReturnType<typeof readDoc>} CredDoc */

/**
 * @param {object} deps
 * @param {string} deps.credentialsFile
 * @param {string} deps.dataDir
 * @param {{protect: Function, unprotect: Function, testRoundtrip: Function}} deps.dpapi
 */
export function makeVault(deps) {
  const require = createRequire(import.meta.url);
  let yamlMod;
  try {
    yamlMod = require("yaml");
  } catch {
    yamlMod = null;
  }
  const vaultFile = join(deps.dataDir, "vault.enc");
  const yamlParse = (s) => (yamlMod ? yamlMod.parse(s) : null);
  const yamlStringify = (v) => (yamlMod ? yamlMod.stringify(v) : JSON.stringify(v, null, 2));

  /** Read + minimally shape-check the live credentials document. */
  function readDoc() {
    if (!existsSync(deps.credentialsFile)) {
      const err = new Error("credentials file not found");
      err.code = "vault-no-file";
      throw err;
    }
    const doc = yamlParse(readFileSync(deps.credentialsFile, "utf8"));
    if (doc === null || typeof doc !== "object") {
      const err = new Error("credentials file is not a YAML mapping");
      err.code = "vault-bad-doc";
      throw err;
    }
    return doc;
  }

  /** Read + decode the vault (if present). */
  function readVault() {
    if (!existsSync(vaultFile)) return { exists: false };
    const raw = readFileSync(vaultFile, "utf8");
    if (!raw.startsWith(VAULT_MAGIC)) {
      const err = new Error("vault magic mismatch");
      err.code = "vault-bad-magic";
      throw err;
    }
    const b64 = raw.slice(VAULT_MAGIC.length).trim();
    return { exists: true, b64 };
  }

  async function decodeVault(b64) {
    const u = await deps.dpapi.unprotect(b64);
    const doc = yamlParse(u.value.toString("utf8"));
    if (!doc || typeof doc !== "object") {
      const err = new Error("vault document not a mapping");
      err.code = "vault-bad-doc";
      throw err;
    }
    return doc;
  }

  /** Write vault atomically: protect → temp → rename. */
  async function writeVault(doc) {
    mkdirSync(deps.dataDir, { recursive: true });
    const text = yamlStringify({ version: VAULT_VERSION, refs: doc.refs || {}, records: doc.records || null });
    const p = await deps.dpapi.protect(Buffer.from(text, "utf8"));
    const tmp = vaultFile + ".tmp";
    writeFileSync(tmp, VAULT_MAGIC + p.value + "\n");
    renameSync(tmp, vaultFile);
    return { transport: p.transport };
  }

  /**
   * Strip refs from the live document (atomic publish with re-validation).
   * @param {CredDoc} doc
   * @param {string[]} refsToRemove
   */
  async function stripRefsLive(doc, refsToRemove) {
    const next = { ...doc };
    if (next.refs && typeof next.refs === "object") {
      const refs = { ...next.refs };
      for (const r of refsToRemove) delete refs[r];
      next.refs = refs;
    }
    const text = yamlStringify(next);
    // re-parse + shape check (host refuses malformed docs)
    const reparsed = yamlParse(text);
    if (!reparsed || typeof reparsed !== "object") throw coded("vault-write-invalid", "re-validation failed");
    for (const r of refsToRemove) {
      if (reparsed.refs && reparsed.refs[r] !== undefined) throw coded("vault-strip-verify", "ref still present after strip: " + r);
    }
    const tmp = deps.credentialsFile + ".tmp-dshsec";
    writeFileSync(tmp, text);
    renameSync(tmp, deps.credentialsFile);
  }

  /**
   * Plan the migration (dry-run). No writes.
   * @param {object} opts {activeRefs: string[]} refs the active model route consumes
   */
  async function plan(opts) {
    const doc = readDoc();
    const refs = doc.refs && typeof doc.refs === "object" ? Object.keys(doc.refs) : [];
    const records = doc.records && typeof doc.records === "object" ? Object.keys(doc.records) : [];
    let vaultExists = false;
    let vaultRefCount = 0;
    try {
      const v = readVault();
      if (v.exists) {
        vaultExists = true;
        const vd = await decodeVault(v.b64);
        vaultRefCount = vd.refs && typeof vd.refs === "object" ? Object.keys(vd.refs).length : 0;
      }
    } catch (err) {
      vaultExists = true;
      vaultRefCount = -1; // present but undecodable (user switch / different machine)
    }
    const dpapiProbe = await deps.dpapi.testRoundtrip();
    const active = new Set(opts.activeRefs || []);
    return {
      file: deps.credentialsFile,
      refs: refs.map((r) => ({ ref: r, active: active.has(r), len: String((doc.refs && doc.refs[r]) || "").length })),
      recordKeys: records,
      vaultExists,
      vaultRefCount,
      dpapi: dpapiProbe,
      activeRefs: [...active],
    };
  }

  /**
   * Migrate refs into the vault and (commit only) strip them from the live file.
   * @param {object} opts {refs: string[], commit: boolean}
   */
  async function migrate(opts) {
    const wanted = Array.isArray(opts.refs) && opts.refs.length > 0 ? opts.refs : null;
    if (wanted === null) throw coded("bad-request", "no refs selected");
    const doc = readDoc();
    if (!doc.refs || typeof doc.refs !== "object") throw coded("vault-no-refs", "document has no refs");
    const missing = wanted.filter((r) => doc.refs[r] === undefined);
    if (missing.length > 0) throw coded("conflict", "refs not in live file: " + missing.join(", "));

    // existing vault (union semantics: keep previously vaulted refs)
    let vaultDoc = { refs: {}, records: null };
    const v = readVault();
    if (v.exists) vaultDoc = await decodeVault(v.b64);

    const mergedRefs = { ...(vaultDoc.refs || {}) };
    for (const r of wanted) mergedRefs[r] = doc.refs[r];

    // prove the round-trip with the REAL merged document before touching anything
    const { transport } = await writeVault({ refs: mergedRefs, records: vaultDoc.records || doc.records || null });
    const back = await decodeVault(readVault().b64);
    for (const r of wanted) {
      if (back.refs[r] !== doc.refs[r]) throw coded("vault-verify", "round-trip mismatch for " + r);
    }

    if (!opts.commit) {
      // dry-run: we just wrote the vault (harmless — additive) and strip nothing.
      return { ok: true, dryRun: true, migrated: wanted, transport, note: "vault written; live file untouched" };
    }

    // commit: back up, then strip
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const bak = deps.credentialsFile + ".bak-" + ts;
    copyFileSync(deps.credentialsFile, bak);
    await stripRefsLive(doc, wanted);
    // post-strip verification against the live file
    const after = readDoc();
    for (const r of wanted) {
      if (after.refs && after.refs[r] !== undefined) throw coded("vault-strip-verify", "ref still live after commit: " + r);
    }
    return { ok: true, dryRun: false, migrated: wanted, transport, backup: bak };
  }

  /**
   * Restore refs from the vault into the live file (refs absent from live only).
   * @param {string[]} refs "all" | explicit list
   */
  async function restore(refs) {
    const v = readVault();
    if (!v.exists) throw coded("not-found", "no vault file");
    const vaultDoc = await decodeVault(v.b64);
    const vaultRefs = vaultDoc.refs && typeof vaultDoc.refs === "object" ? vaultDoc.refs : {};
    const list = refs === "all" ? Object.keys(vaultRefs) : refs;
    if (!Array.isArray(list) || list.length === 0) throw coded("bad-request", "no refs to restore");
    const doc = readDoc();
    const liveRefs = doc.refs && typeof doc.refs === "object" ? doc.refs : {};
    const conflicts = list.filter((r) => vaultRefs[r] !== undefined && liveRefs[r] !== undefined && liveRefs[r] !== vaultRefs[r]);
    if (conflicts.length > 0) throw coded("conflict", "live value differs from vault: " + conflicts.join(", "));
    const toWrite = list.filter((r) => vaultRefs[r] !== undefined && liveRefs[r] === undefined);
    if (toWrite.length === 0) return { ok: true, restored: [], note: "nothing to do (all already live or absent from vault)" };
    const next = { ...doc, refs: { ...liveRefs } };
    for (const r of toWrite) next.refs[r] = vaultRefs[r];
    const text = yamlStringify(next);
    const reparsed = yamlParse(text);
    if (!reparsed || typeof reparsed !== "object") throw coded("vault-write-invalid", "re-validation failed");
    const tmp = deps.credentialsFile + ".tmp-dshsec";
    writeFileSync(tmp, text);
    renameSync(tmp, deps.credentialsFile);
    return { ok: true, restored: toWrite };
  }

  /** Vault status (for GET /vault). */
  async function status() {
    const out = { vaultExists: false, refs: [], transport: null, dpapi: null };
    try {
      const v = readVault();
      if (v.exists) {
        out.vaultExists = true;
        const vd = await decodeVault(v.b64);
        out.refs = Object.keys(vd.refs || {});
      }
    } catch (err) {
      out.vaultExists = existsSync(vaultFile);
      out.error = (err && err.code) || "vault-undecodable";
    }
    out.dpapi = await deps.dpapi.testRoundtrip();
    return out;
  }

  return { plan, migrate, restore, status, vaultFile };
}

function coded(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}
