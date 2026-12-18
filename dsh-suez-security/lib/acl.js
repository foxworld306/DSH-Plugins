/**
 * P11a (v0.14.0) — credentials-file ACL hardening, rebuilt on Win32 security
 * descriptors and the CURRENT PROCESS TOKEN SID.
 *
 * What changed from 0.13.0 (and why):
 *   - Identity is the process token user SID (OpenProcessToken →
 *     GetTokenInformation(TokenUser)). User names (USERNAME, USERDOMAIN, the
 *     home directory, display language) are never used to grant access; short
 *     names can resolve to a DIFFERENT Windows account (local vs domain).
 *   - The target DACL is built in memory and committed in ONE SetSecurityInfo
 *     call on the open handle. There is no "remove all inheritance first, add
 *     access later" window.
 *   - Before a write the raw security descriptor is saved to a new versioned
 *     backup (the previous backup is never overwritten). The DACL is read back
 *     from the handle, checked field by field, and the process actually opens
 *     the file read+write (without writing a byte) before it may say success.
 *   - On any failure after the write the original DACL is put back and
 *     verified; the state file records a failure, never tightened=true.
 *   - Historical states written by 0.13.0 are re-checked. A wrong ACE is
 *     removed only when the evidence is complete: legacy tightened state,
 *     explicit Allow FullControl, its SID is the one the recorded short name
 *     maps to (or a different SID whose account name equals that short name),
 *     and the pre-tightening backup does not mention that account. Anything
 *     else is left in place and reported.
 *   - All state files are per (SID, DSH_HOME), see lib/instance.js.
 *
 * The plugin cannot repair a file the host itself cannot read before this
 * plugin activates; scripts/repair-acl.ps1 + scripts/repair-acl-cli.js cover
 * that case from outside DSH.
 */
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { platform as osPlatform } from "node:os";
import {
  FILE_ALL_ACCESS,
  INHERITED_ACE,
  ACCESS_ALLOWED_ACE,
  currentUserSid,
  lookupAccountName,
  lookupAccountSid,
  makeAllowAce,
  openSecurityHandle,
  closeSecurityHandle,
  readSecurityFromHandle,
  setDaclOnHandle,
  readSecurityFromPath,
  setDaclOnPath,
  parseAcl,
  buildAcl,
  sidStringToBuffer,
} from "./acl-win32.js";

export const ACL_PLUGIN_VERSION = "0.14.0";

const isWin = () => osPlatform() === "win32";
const MAX_LEGACY_BACKUP_BYTES = 512 * 1024;

/** Build a coded error carrying the public code only (no paths, no secrets). */
export function aclError(code, extra = {}) {
  const e = new Error(code);
  e.code = code;
  Object.assign(e, extra);
  return e;
}

const WIN32_BUSY = new Set([32, 33]); // sharing / lock violation

/** Wrap a Win32 exception into a public, categorised code. */
function classifyWin32(err, fallback) {
  if (!err) return aclError(fallback);
  if (typeof err.code === "string" && err.code.startsWith("acl-")) return err;
  const w = Number(err.win32);
  if (w === 2 || w === 3) return aclError("acl-not-found", { win32: w });
  if (w === 5) return aclError("acl-access-denied", { win32: w });
  if (WIN32_BUSY.has(w)) return aclError("acl-busy", { win32: w });
  return aclError(fallback, { win32: w || undefined });
}

export function maskIsFull(mask) {
  return typeof mask === "number" && (mask & FILE_ALL_ACCESS) === FILE_ALL_ACCESS;
}
export function maskHasRead(mask) {
  return typeof mask === "number" && (mask & 0x1) !== 0; // FILE_READ_DATA
}
export function maskHasWrite(mask) {
  return typeof mask === "number" && (mask & 0x2) !== 0; // FILE_WRITE_DATA
}
export const SID_SYSTEM = "S-1-5-18";
export const SID_ADMINS = "S-1-5-32-544";

/** Human-readable access mask for diagnostics. */
export function maskLabel(mask) {
  if (typeof mask !== "number") return "?";
  if (maskIsFull(mask)) return "FullControl";
  const bits = [];
  if (mask & 0x1) bits.push("ReadData");
  if (mask & 0x2) bits.push("WriteData");
  if (mask & 0x4) bits.push("AppendData");
  if (mask & 0x10) bits.push("Execute");
  if (mask & 0x10000) bits.push("Delete");
  if (mask & 0x20000) bits.push("ReadControl");
  if (mask & 0x40000) bits.push("WriteDAC");
  if (mask & 0x80000) bits.push("WriteOwner");
  return bits.length ? bits.join("|") : "0x" + (mask >>> 0).toString(16);
}

/** Annotate parsed ACEs for state/UI; never includes credentials. */
export function describeAces(daclParsed, selfSid) {
  if (!daclParsed) return [];
  return daclParsed.aces.map((a) => {
    const allow = a.type === ACCESS_ALLOWED_ACE;
    const inherited = (a.flags & INHERITED_ACE) !== 0;
    return {
      sid: a.sid,
      type: allow ? "allow" : a.type === 1 ? "deny" : "other:" + a.type,
      mask: maskLabel(a.mask),
      fullControl: allow && maskIsFull(a.mask),
      inherited,
      explicit: !inherited,
      self: !!a.sid && a.sid === selfSid,
      account: a.sid ? (lookupAccountSid(a.sid) || {}).account || null : null,
    };
  });
}

/** Problem list for a parsed DACL. Empty = healthy. */
export function aclProblems(sec, selfSid) {
  const out = [];
  if (!sec) return ["acl-unreadable-descriptor"];
  if (sec.ownerSid !== selfSid) out.push("acl-owner-mismatch");
  if (!sec.protected) out.push("acl-inheritance-active");
  const parsed = sec.daclRaw ? parseAcl(sec.daclRaw) : null;
  if (!parsed) out.push("acl-no-dacl");
  else {
    const aces = parsed.aces;
    if (aces.some((a) => (a.flags & INHERITED_ACE) !== 0)) out.push("acl-inherited-ace-present");
    const selfFull = aces.some((a) => a.type === ACCESS_ALLOWED_ACE && a.sid === selfSid && maskIsFull(a.mask) && (a.flags & INHERITED_ACE) === 0);
    if (!selfFull) out.push("acl-self-not-full");
  }
  return out;
}

/**
 * Replace inherited ACEs by explicit copies (clear the INHERITED_ACE flag;
 * other flag bits such as OI/CI stay untouched). Other ACE types are kept
 * verbatim. Returns { aceBuffers, inheritedConverted }.
 */
export function freezeInheritedAces(parsed) {
  let inheritedConverted = 0;
  const aceBuffers = parsed.aces.map((a) => {
    const b = Buffer.from(a.raw);
    if ((b[1] & INHERITED_ACE) !== 0) {
      b[1] = b[1] & ~INHERITED_ACE;
      inheritedConverted += 1;
    }
    return b;
  });
  return { aceBuffers, inheritedConverted };
}

/** Read a legacy (0.13.0 icacls text) backup safely; null when absent/too large. */
export function readLegacyBackupText(file) {
  try {
    if (!file || !existsSync(file)) return null;
    const st = statSync(file);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_LEGACY_BACKUP_BYTES) return null;
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * Evidence check for a wrong ACE written by 0.13.0. Returns
 * { wrong: [{sid, index}], reasons: string[] } — only complete evidence
 * yields entries in `wrong`.
 */
export function findLegacyWrongAces({ stateObj, aces, selfSid, legacyBackupText }) {
  const reasons = [];
  const wrong = [];
  const legacy = stateObj && stateObj.tightened === true && (stateObj.schema || 0) < 2;
  if (!legacy) return { wrong, reasons, legacy: false };
  const ownerShort = typeof stateObj.owner === "string" ? stateObj.owner : "";
  if (!ownerShort) {
    reasons.push("acl-history-owner-missing");
    return { wrong, reasons, legacy: true };
  }
  let resolvedByOldName = null;
  try { resolvedByOldName = lookupAccountName(ownerShort); } catch { resolvedByOldName = null; }
  const backupLower = typeof legacyBackupText === "string" ? legacyBackupText.toLowerCase() : null;
  const seen = new Set();
  let candidates = 0;
  aces.forEach((a, index) => {
    if (a.type !== ACCESS_ALLOWED_ACE) return;
    if ((a.flags & INHERITED_ACE) !== 0) return;
    if (!maskIsFull(a.mask)) return;
    if (!a.sid || a.sid === selfSid) return;
    if (seen.has(a.sid)) return;
    let cand = false;
    let acct = null;
    try { acct = lookupAccountSid(a.sid); } catch { acct = null; }
    if (resolvedByOldName && resolvedByOldName === a.sid) cand = true;
    if (acct && acct.name && acct.name.toLowerCase() === ownerShort.toLowerCase()) cand = true;
    if (!cand) return;
    candidates += 1;
    if (!backupLower) { reasons.push("acl-history-backup-missing"); return; }
    if (!acct || !acct.account) { reasons.push("acl-history-account-unresolved"); return; }
    // If the pre-tightening backup already mentioned this account, this ACE
    // may have been legitimate before → do not remove it.
    if (backupLower.includes(acct.account.toLowerCase())) { reasons.push("acl-history-backup-mentions-account"); return; }
    seen.add(a.sid);
    wrong.push({ sid: a.sid, index });
  });
  // Nothing proven wrong is not a blocker by itself: when the current ACL has
  // no problem (e.g. a 0.13.0 state file whose file was later re-inherited by
  // the host), the normal healthy path runs. Reasons only block a repair when
  // the file also has a real problem (see tighten()).
  return { wrong, reasons, legacy: true, resolvedByOldName };
}

/** Compose the target DACL: keep every ACE, drop only proven-wrong ones, freeze inheritance, ensure self FullControl. */
export function buildTargetAcl(parsed, { selfSid, wrongSids = [] }) {
  const { aceBuffers, inheritedConverted } = freezeInheritedAces(parsed);
  const wrongSet = new Set(wrongSids);
  const kept = [];
  let removed = 0;
  parsed.aces.forEach((a, i) => {
    if (a.sid && wrongSet.has(a.sid) && a.type === ACCESS_ALLOWED_ACE && (a.flags & INHERITED_ACE) === 0) { removed += 1; return; }
    kept.push(aceBuffers[i]);
  });
  // After freezing, inherited ACEs are explicit (flag cleared), so a self
  // FullControl that arrived through inheritance counts as satisfied here.
  const selfFullAfterFreeze = parsed.aces.some((a) => a.type === ACCESS_ALLOWED_ACE && a.sid === selfSid && maskIsFull(a.mask));
  if (!selfFullAfterFreeze) kept.push(makeAllowAce(sidStringToBuffer(selfSid), FILE_ALL_ACCESS));
  return { aclRaw: buildAcl(kept), inheritedConverted, removedWrong: removed, addedSelf: !selfFullAfterFreeze };
}

/**
 * @param {object} deps
 * @param {string} deps.credentialsFile absolute path
 * @param {string} deps.stateFile  absolute state json path
 * @param {string} deps.backupFile absolute acl-backup path (new raw backups: acl-backup-<stamp>.json)
 * @param {boolean=} deps.windows override for tests
 */
export function makeAclManager(deps) {
  const win = deps.windows !== undefined ? deps.windows : isWin();
  const { credentialsFile, stateFile, backupFile } = deps;
  mkdirSync(dirname(stateFile), { recursive: true });

  const emptyState = () => ({ schema: 0, tightened: false, since: null, backupFile: null, owner: null, ownerSid: null });

  const state = () => {
    if (!existsSync(stateFile)) return emptyState();
    try {
      const st = JSON.parse(readFileSync(stateFile, "utf8"));
      return st && typeof st === "object" ? st : emptyState();
    } catch {
      return emptyState();
    }
  };

  const saveState = (obj) => {
    writeFileSync(stateFile, JSON.stringify(obj, null, 2), "utf8");
  };

  /** Current process token SID, or a coded acl-identity error. */
  const identitySid = () => {
    try {
      const sid = currentUserSid();
      if (!sid || !/^S-\d-\d+/.test(sid)) throw new Error("bad sid");
      return sid;
    } catch (err) {
      throw aclError("acl-identity", { win32: err && err.win32 });
    }
  };

  if (!win) {
    // Portable fallback: keep the historical behaviour shape for non-Windows.
    const unsupported = async () => { throw aclError("acl-windows-only"); };
    return { tighten: unsupported, restore: unsupported, state, dump: async () => "", inspect: async () => ({ ok: false, code: "acl-windows-only" }), identitySid: null, platformSupported: false };
  }

  /** Read the security descriptor for the file without changing anything. */
  const readSec = () => readSecurityFromPath(credentialsFile);

  /** Native, human-readable ACL listing (SIDs are authoritative; names are informational). */
  const dump = async () => {
    try {
      const sec = readSec();
      const sid = identitySid();
      const parsed = parseAcl(sec.daclRaw);
      const lines = [];
      lines.push("Owner: " + (sec.ownerSid || "?") + " (" + ((lookupAccountSid(sec.ownerSid) || {}).account || "?") + ")");
      lines.push("Protected: " + (sec.protected ? "true" : "false"));
      if (!parsed) return lines.join("\r\n");
      for (const a of describeAces(parsed, sid)) {
        lines.push((a.type === "allow" ? "Allow " : a.type === "deny" ? "Deny " : a.type + " ") + a.account + " [" + a.sid + "] " + a.mask + (a.inherited ? " (inherited)" : " (explicit)") + (a.self ? " <self>" : ""));
      }
      return lines.join("\r\n");
    } catch (err) {
      throw classifyWin32(err, "acl-read-failed");
    }
  };

  /** Preflight + read; never modifies. */
  const preflight = () => {
    let lst;
    try { lst = lstatSync(credentialsFile); } catch (err) { throw classifyWin32(err, "acl-stat-failed"); }
    if (lst.isSymbolicLink()) throw aclError("acl-reparse");
    if (!lst.isFile()) throw aclError("acl-not-regular-file");
    try {
      // The resolved target must still be the same file we were asked for
      // (a junction/symlink on the path would resolve elsewhere).
      const rp = realpathSync(credentialsFile);
      const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s).replace(/[\\/]+$/, "");
      let lst2 = lstatSync(rp);
      if (lst2.isSymbolicLink() || !lst2.isFile()) throw aclError("acl-reparse");
      if (norm(rp) !== norm(credentialsFile)) throw aclError("acl-reparse");
    } catch (err) {
      if (err && typeof err.code === "string" && err.code.startsWith("acl-")) throw err;
      throw classifyWin32(err, "acl-stat-failed");
    }
    const selfSid = identitySid();
    let sec;
    try {
      // Path-based read: works for the file owner even when the DACL no
      // longer names them (the owner keeps implicit READ_CONTROL).
      sec = readSecurityFromPath(credentialsFile);
    } catch (err) { throw classifyWin32(err, "acl-read-failed"); }
    if (sec.ownerSid !== selfSid) throw aclError("acl-owner-mismatch");
    const parsed = sec.daclRaw ? parseAcl(sec.daclRaw) : null;
    if (!parsed) throw aclError("acl-no-dacl");
    return { selfSid, sec, parsed };
  };

  /** Verify a security descriptor's content against the expectations. */
  const verifyDescriptor = (sec, selfSid, wrongSids) => {
    const problems = aclProblems(sec, selfSid);
    const parsed = sec.daclRaw ? parseAcl(sec.daclRaw) : null;
    if (parsed && wrongSids && wrongSids.length) {
      for (const w of wrongSids) {
        if (parsed.aces.some((a) => a.type === ACCESS_ALLOWED_ACE && a.sid === w && (a.flags & INHERITED_ACE) === 0 && maskIsFull(a.mask))) {
          problems.push("acl-wrong-ace-still-present");
        }
      }
    }
    return problems;
  };

  /** Real read+write open without writing/truncating: proves the token can actually use the file. */
  const verifyOpen = () => {
    let fd = null;
    try {
      fd = openSync(credentialsFile, "r+");
      const st = fstatSync(fd);
      const n = Math.min(Math.max(st.size, 0), 64);
      if (n > 0) {
        const buf = Buffer.alloc(n);
        readSync(fd, buf, 0, n, 0);
      }
    } catch (err) {
      const w = err && (err.win32 || err.errno);
      const code = w === -4092 || w === 5 || w === 13 ? "acl-access-denied" : "acl-verify-open-failed";
      throw aclError(code, { cause: err && err.code });
    } finally {
      if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
    }
  };

  /** Save raw security descriptor bytes to a NEW file. Returns the path. */
  const writeRawBackup = (sec, prefix) => {
    const dir = dirname(backupFile);
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    let p = join(dir, prefix + "-" + stamp + "-" + Math.random().toString(36).slice(2, 6) + ".json");
    while (existsSync(p)) p = join(dir, prefix + "-" + stamp + "-" + Math.random().toString(36).slice(2, 8) + ".json");
    const body = {
      format: "dsh-sec-acl-sd-v1",
      createdAt: new Date().toISOString(),
      credentialsFile,
      sddl: null,
      sdRawBase64: sec.sdRaw ? Buffer.from(sec.sdRaw).toString("base64") : null,
      daclRawBase64: sec.daclRaw ? Buffer.from(sec.daclRaw).toString("base64") : null,
      protected: sec.protected,
      ownerSid: sec.ownerSid,
      control: sec.control,
      pluginVersion: ACL_PLUGIN_VERSION,
    };
    writeFileSync(p, JSON.stringify(body, null, 1), { encoding: "utf8", flag: "wx", mode: 0o600 });
    return p;
  };

  /** Restore a raw DACL from our versioned backup; verified afterwards. */
  const applyBackupDacl = (backupObj) => {
    if (!backupObj || backupObj.format !== "dsh-sec-acl-sd-v1" || !backupObj.daclRawBase64) throw aclError("acl-backup-invalid");
    const raw = Buffer.from(backupObj.daclRawBase64, "base64");
    let h = null;
    try { h = openSecurityHandle(credentialsFile); } catch (err) { if (err && err.win32 !== 5) throw err; }
    if (h) {
      try { setDaclOnHandle(h, raw, backupObj.protected === true); } finally { closeSecurityHandle(h); }
    } else {
      setDaclOnPath(credentialsFile, raw, backupObj.protected === true);
    }
    const after = readSec();
    if (after.protected !== (backupObj.protected === true)) throw aclError("acl-verify-failed");
    if (Buffer.compare(after.daclRaw || Buffer.alloc(0), raw) !== 0) throw aclError("acl-verify-failed");
    return true;
  };

  /**
   * Inspect current real ACL health (read-only). Used by the UI and by every
   * startup pass — a stale tightened=true no longer skips the check.
   */
  const inspect = async () => {
    let selfSid;
    try { selfSid = identitySid(); } catch (err) { return { ok: false, code: "acl-identity", state: state() }; }
    let sec;
    try { sec = readSec(); } catch (err) { const e = classifyWin32(err, "acl-read-failed"); return { ok: false, code: e.code, sid: selfSid, state: state() }; }
    const parsed = sec.daclRaw ? parseAcl(sec.daclRaw) : null;
    const st = state();
    const problems = aclProblems(sec, selfSid);
    const entries = describeAces(parsed, selfSid);
    let legacyEvidence = { wrong: [], reasons: [], legacy: false };
    if (st.tightened === true && (st.schema || 0) < 2) {
      legacyEvidence = findLegacyWrongAces({ stateObj: st, aces: parsed ? parsed.aces : [], selfSid, legacyBackupText: readLegacyBackupText(st.backupFile || backupFile) });
    }
    return {
      ok: true,
      sid: selfSid,
      ownerSid: sec.ownerSid,
      ownerMatches: sec.ownerSid === selfSid,
      protected: sec.protected,
      healthy: problems.length === 0 && legacyEvidence.wrong.length === 0,
      problems,
      entries,
      state: st,
      legacy: legacyEvidence.legacy ? { wrong: legacyEvidence.wrong.map((w) => w.sid), reasons: legacyEvidence.reasons } : null,
    };
  };

  /**
   * Tighten (or repair) the credentials-file ACL.
   * @returns {Promise<{ok:true, already?:boolean, before:string, after:string, sid:string}>}
   */
  async function tighten() {
    let ctx;
    try { ctx = preflight(); } catch (err) { throw classifyWin32(err, "acl-preflight-failed"); }
    const { selfSid, sec: before, parsed } = ctx;
    const stBefore = state();
    const legacyOld = stBefore.tightened === true && (stBefore.schema || 0) < 2;
    const beforeProblems = aclProblems(before, selfSid);

    // 0.13.0 legacy state: gather evidence before touching anything.
    let wrongSids = [];
    let legacy = null;
    if (legacyOld) {
      const legacyText = readLegacyBackupText(stBefore.backupFile || backupFile);
      legacy = findLegacyWrongAces({ stateObj: stBefore, aces: parsed.aces, selfSid, legacyBackupText: legacyText });
      wrongSids = legacy.wrong.map((w) => w.sid);
      if (wrongSids.length === 0 && legacy.reasons.length > 0) {
        // A candidate that looks like the old wrong ACE exists but cannot be
        // proven (backup missing / mentions the account / name unresolved):
        // do not modify the file at all.
        const err = aclError("acl-history-uncertain", { sid: selfSid, reasons: legacy.reasons, problems: beforeProblems });
        throw err;
      }
    }

    // 1. Already healthy and nothing historical to remove → no write at all.
    if (beforeProblems.length === 0 && wrongSids.length === 0) {
      saveState({
        ...stBefore,
        schema: 2,
        tightened: true,
        since: stBefore.since || new Date().toISOString(),
        verifiedAt: new Date().toISOString(),
        owner: (lookupAccountSid(selfSid) || {}).account || stBefore.owner || null,
        ownerSid: selfSid,
        sid: selfSid,
        protected: true,
        pluginVersion: ACL_PLUGIN_VERSION,
        // Never inherit the old "restorable" claim: a 0.13.0 text backup is
        // not a restorable descriptor, so only keep it as a file name.
        restorable: typeof stBefore.restorable === "boolean" ? stBefore.restorable : false,
        backupFile: stBefore.backupFile || null,
      });
      const after = await dump();
      return { ok: true, already: true, sid: selfSid, before: after, after };
    }

    // 2. Build the complete target DACL in memory.
    let target;
    try { target = buildTargetAcl(parsed, { selfSid, wrongSids }); }
    catch (err) { throw classifyWin32(err, "acl-build-failed"); }

    // 3. Back up the raw security descriptor to a NEW file before any write.
    let rawBackupPath = null;
    try { rawBackupPath = writeRawBackup(before, "acl-repair"); }
    catch (err) { throw aclError("acl-backup-failed", { cause: err && err.code }); }

    // For a legacy repair the restored state would be the BROKEN legacy ACL,
    // so the original legacy backup stays the recorded backup (preserved) and
    // this repair snapshot is informational only.
    const backupForState = legacyOld ? (stBefore.backupFile || null) : rawBackupPath;
    const restorable = legacyOld ? false : true;

    // Write the complete target DACL with ONE call. Prefer the same file
    // handle (atomic); fall back to the named API when the owner can no
    // longer open the file because its DACL names nobody but others (the
    // owner keeps implicit WRITE_DAC, so the named call still succeeds).
    const writeTargetDacl = (raw, protect) => {
      let h = null;
      try {
        h = openSecurityHandle(credentialsFile);
      } catch (err) {
        if (err && err.win32 !== 5) throw err;
      }
      if (h) {
        try { setDaclOnHandle(h, raw, protect); } finally { closeSecurityHandle(h); }
        return "handle";
      }
      setDaclOnPath(credentialsFile, raw, protect);
      return "path";
    };

    let wrote = false;
    let beforeDump = null;
    try { beforeDump = await dump(); } catch { beforeDump = ""; }
    try {
      writeTargetDacl(target.aclRaw, true);
      wrote = true;
      const afterSec = readSec();
      const problems = verifyDescriptor(afterSec, selfSid, wrongSids);
      if (problems.length) throw aclError("acl-verify-failed", { problems });

      // Real use of the file (read + write open, no write, no truncate).
      verifyOpen();

      const now = new Date().toISOString();
      saveState({
        schema: 2,
        tightened: true,
        since: now,
        verifiedAt: now,
        owner: (lookupAccountSid(selfSid) || {}).account || null,
        ownerSid: selfSid,
        sid: selfSid,
        protected: true,
        backupFile: backupForState,
        backupKind: "raw-sd",
        rawBackupFile: rawBackupPath,
        restorable,
        legacyBackup: legacyOld ? (stBefore.backupFile || null) : undefined,
        legacyRepair: legacyOld ? { removed: wrongSids, keptUnknown: false, repairedAt: now, snapshot: rawBackupPath } : undefined,
        inheritedConverted: target.inheritedConverted,
        addedSelf: target.addedSelf,
        pluginVersion: ACL_PLUGIN_VERSION,
      });
      const after = await dump();
      return {
        ok: true,
        sid: selfSid,
        before: beforeDump,
        after,
        removedWrong: wrongSids.length,
        inheritedConverted: target.inheritedConverted,
        addedSelf: target.addedSelf,
      };
    } catch (err) {
      const coded = classifyWin32(err, "acl-verify-failed");
      // Roll back our own write only (never when nothing was written).
      let rollbackOk = null;
      if (wrote) {
        rollbackOk = false;
        try {
          try { writeTargetDacl(before.daclRaw, before.protected); } catch { setDaclOnPath(credentialsFile, before.daclRaw, before.protected); }
          const back = readSec();
          rollbackOk = back.protected === before.protected && Buffer.compare(back.daclRaw || Buffer.alloc(0), before.daclRaw || Buffer.alloc(0)) === 0;
        } catch { rollbackOk = false; }
      }
      const now = new Date().toISOString();
      saveState({
        ...stBefore,
        schema: 2,
        tightened: false,
        verifiedAt: now,
        lastError: coded.code,
        lastErrorAt: now,
        rollbackOk,
        sid: selfSid,
        ownerSid: selfSid,
        pluginVersion: ACL_PLUGIN_VERSION,
      });
      throw aclError(coded.code, { sid: selfSid, rollbackOk, problems: coded.problems });
    }
  }

  /**
   * Restore the DACL saved right before the last verified tighten. Verifies
   * the restore by reading the descriptor back. Legacy text backups from
   * 0.13.0 cannot be restored safely (icacls /restore never understood them).
   */
  async function restore() {
    const st = state();
    if (!st.backupFile || !existsSync(st.backupFile) || String(st.backupFile).toLowerCase().endsWith(".txt")) {
      if (st.backupFile && existsSync(st.backupFile)) {
        const e = aclError("acl-legacy-backup-unrestorable", { backupFile: st.backupFile });
        throw e;
      }
      throw aclError("acl-no-backup");
    }
    if (st.restorable === false) throw aclError("acl-backup-not-restorable");
    let backup;
    try { backup = JSON.parse(readFileSync(st.backupFile, "utf8")); }
    catch { throw aclError("acl-backup-invalid"); }
    try {
      applyBackupDacl(backup);
    } catch (err) { throw classifyWin32(err, "acl-restore-failed"); }
    const selfSid = identitySid();
    saveState({
      ...st,
      schema: 2,
      tightened: false,
      restoredAt: new Date().toISOString(),
      ownerSid: selfSid,
      sid: selfSid,
      pluginVersion: ACL_PLUGIN_VERSION,
    });
    return { ok: true, output: "restored", after: await dump() };
  }

  return { tighten, restore, state, dump, inspect, identitySid, platformSupported: true };
}
