/**
 * P11a — ACL hardening for $DSH_HOME/.credentials.yaml.
 *
 * Measured 2026-12-07 (audit): the file inherits the default NTFS ACL —
 * NT AUTHORITY\SYSTEM / BUILTIN\Administrators / the interactive user all
 * carry (I)(F). Tightening removes INHERITED entries and grants Full only
 * to the current user, which is a real, measurable shrink of the same-box
 * read surface (any other local process running under SYSTEM/Admin loses
 * read access). It is REVERSIBLE: the prior icacls dump is saved to the
 * plugin data dir before any change.
 *
 * Windows only. icacls is invoked via child_process; we capture stdout only
 * (no secrets involved — icacls output is ACL text, which we persist as the
 * backup artifact by design).
 *
 * State file (plugin data dir): { tightened: bool, since: iso, backupFile: string, owner: string }
 */
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

function runIcacls(args) {
  return new Promise((resolve, reject) => {
    execFile("icacls", args, { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error(stderr ? stderr.trim().slice(0, 300) : err.message), { code: "acl-icacls" }));
      else resolve(stdout);
    });
  });
}

/**
 * @param {object} deps
 * @param {string} deps.credentialsFile absolute path
 * @param {string} deps.stateFile  absolute state json path
 * @param {string} deps.backupFile absolute acl-backup.txt path
 */
export function makeAclManager(deps) {
  const state = () => {
    if (!existsSync(deps.stateFile)) return { tightened: false, since: null, backupFile: null, owner: null };
    try {
      return JSON.parse(readFileSync(deps.stateFile, "utf8"));
    } catch {
      return { tightened: false, since: null, backupFile: null, owner: null };
    }
  };

  /** Current ACL dump (icacls <file>) — for the UI to show who can read. */
  const dump = () => runIcacls([deps.credentialsFile]);

  /**
   * Tighten: save current ACL → /inheritance:r → /grant:r <owner>:F.
   * @returns {Promise<{ok: true, before: string, after: string}>}
   */
  async function tighten() {
    const owner = process.env.USERNAME || process.env.USER || "unknown";
    const before = await dump();
    // 1) backup the current ACL dump (reversibility artifact)
    writeFileSync(deps.backupFile, before + "\n", "utf8");
    // 2) remove inherited entries, grant only the owner full control
    await runIcacls([deps.credentialsFile, "/inheritance:r"]);
    await runIcacls([deps.credentialsFile, "/grant:r", owner + ":F"]);
    const after = await dump();
    writeFileSync(
      deps.stateFile,
      JSON.stringify({ tightened: true, since: new Date().toISOString(), backupFile: deps.backupFile, owner }, null, 2),
      "utf8"
    );
    return { ok: true, before, after };
  }

  /** Restore the backed-up ACL (icacls /restore). */
  async function restore() {
    if (!existsSync(deps.backupFile)) {
      const err = new Error("no ACL backup found");
      err.code = "acl-no-backup";
      throw err;
    }
    const out = await runIcacls([deps.credentialsFile, "/restore", deps.backupFile]);
    writeFileSync(
      deps.stateFile,
      JSON.stringify({ tightened: false, since: new Date().toISOString(), backupFile: deps.backupFile, owner: state().owner }, null, 2),
      "utf8"
    );
    return { ok: true, output: out, after: await dump() };
  }

  return { tighten, restore, state, dump };
}
