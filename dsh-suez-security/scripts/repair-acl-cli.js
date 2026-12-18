#!/usr/bin/env node
/**
 * dsh-suez-security 0.14.0 — standalone credentials-file ACL tool.
 *
 * Runs OUTSIDE DSH (before the host starts, from the client launcher), for the
 * case where the host itself cannot read ~/.dsh/.credentials.yaml any more and
 * the plugin never gets to activate. It uses the same code as the plugin
 * (lib/acl.js): process-token SID, one-shot DACL commit, raw-descriptor
 * backup, read-back verification, evidence-gated legacy cleanup.
 *
 * Usage:
 *   node scripts/repair-acl-cli.js [--dsh-home <dir>] --action inspect|repair|restore [--json]
 *
 * Actions:
 *   inspect  read-only: report the real ACL health, identity SID, entries.
 *   repair   tighten / heal the ACL (same as the plugin "Lock" button).
 *   restore  put back the DACL saved right before the last verified repair.
 *
 * Exit codes: 0 ok (inspect: healthy), 1 inspect found problems,
 *             2 usage / not supported, 3 the action failed (code printed).
 *
 * Never prints credential values.
 */
import { homedir, platform } from "node:os";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { resolveDataDir, migrateLegacyDataDir } from "../lib/instance.js";
import { makeAclManager } from "../lib/acl.js";
import { currentUserSid } from "../lib/acl-win32.js";

function parseArgs(argv) {
  const out = { dshHome: process.env.DSH_HOME || join(homedir(), ".dsh"), action: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dsh-home" || a === "--dshHome") { out.dshHome = argv[++i]; }
    else if (a === "--action") { out.action = argv[++i]; }
    else if (a === "--json") { out.json = true; }
    else if (a === "--help" || a === "-h") { out.action = "help"; }
    else { out.error = "unknown argument: " + a; }
  }
  if (!out.dshHome || !out.action) out.error = "missing --dsh-home or --action";
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.action === "help") {
  console.log("node scripts/repair-acl-cli.js [--dsh-home <dir>] --action inspect|repair|restore [--json]");
  process.exit(0);
}
if (args.error || !["inspect", "repair", "restore"].includes(args.action)) {
  console.error(args.error || "invalid --action");
  process.exit(2);
}
if (platform() !== "win32") {
  console.error("acl-windows-only");
  process.exit(2);
}
const dshHome = resolve(args.dshHome);
const credentialsFile = join(dshHome, ".credentials.yaml");
const emit = (obj) => {
  if (args.json) console.log(JSON.stringify(obj));
  else process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
};

let sid = null;
try { sid = currentUserSid(); } catch { sid = null; }
const roots = resolveDataDir({ home: homedir(), dshHome, sid, windows: true });
try { migrateLegacyDataDir({ baseDataDir: roots.baseDataDir, dataDir: roots.dataDir }); } catch { /* continue with fresh state */ }
const acl = makeAclManager({
  credentialsFile,
  stateFile: join(roots.dataDir, "acl-state.json"),
  backupFile: join(roots.dataDir, "acl-backup.txt"),
});

if (!existsSync(credentialsFile)) {
  // existsSync uses stat; the owner keeps implicit rights for the path-based
  // security APIs, but a stat can still fail. Fall through to inspect which
  // uses GetNamedSecurityInfoW and reports acl-not-found cleanly.
  const probe = await acl.inspect();
  if (probe && probe.code === "acl-not-found") {
    emit({ ok: false, code: "acl-not-found", dshHome });
    process.exit(3);
  }
}

if (args.action === "inspect") {
  const r = await acl.inspect();
  emit(r);
  if (!r.ok) process.exit(3);
  process.exit(r.healthy ? 0 : 1);
}
if (args.action === "restore") {
  try {
    const r = await acl.restore();
    emit({ ok: true, after: r.after });
    process.exit(0);
  } catch (err) {
    emit({ ok: false, code: (err && err.code) || "acl-restore-failed", rollbackOk: err && err.rollbackOk });
    process.exit(3);
  }
}
try {
  const r = await acl.tighten();
  emit({ ok: true, already: r.already === true, sid: r.sid, removedWrong: r.removedWrong || 0, inheritedConverted: r.inheritedConverted || 0, addedSelf: r.addedSelf === true, after: r.after });
  process.exit(0);
} catch (err) {
  emit({ ok: false, code: (err && err.code) || "acl-repair-failed", reasons: err && err.reasons, problems: err && err.problems, rollbackOk: err && err.rollbackOk });
  process.exit(3);
}
