/**
 * EFS (Encrypting File System) wrapper — Windows transparent encryption for
 * the host credentials file.
 *
 * Why EFS (measured on this host, 2026-12-07):
 *   - `cipher /e` sets the per-file EFS attribute; ANY process running as the
 *     file's owner (including the DSH host, via Node fs) reads the PLAINTEXT
 *     transparently — verified: same-user read after /e returned the exact
 *     probe value, no driver/patch needed.
 *   - A stolen RAW file (disk image, OneDrive cloud copy) decrypts only with
 *     the owner's certificate / a recovery certificate.
 *   - Domain recovery certs already exist for this machine (cipher /c showed
 *     an Administrator recovery certificate), so the file is not lost to
 *     other admin accounts.
 *   - Caveat measured: the host rewrites the file atomically (temp+rename,
 *     @deepseek-ai/dsh-atomic-write via dsh-credentials-local\lib\index.js:7),
 *     which DROPS the EFS flag. The guard re-encrypts on a 30s cadence; the
 *     host watcher treats unchanged content as a no-op (reconcileFromDisk,
 *     dsh-credentials-local\lib\index.js:721), so re-encryption never
 *     invalidates the live document.
 *
 * Safety: encrypt only the file the user pointed at via config; never touch
 * other files; every state change is reported back verbatim (cipher /c).
 */
import { spawn } from "node:child_process";
import { platform } from "node:os";
import { existsSync, readFileSync } from "node:fs";

const TIMEOUT_MS = 15_000;

/** Run cipher.exe with an args array; resolves {code, out} (stdout+stderr). */
function runCipher(args, file) {
  return new Promise((resolve, reject) => {
    if (platform() !== "win32") {
      reject(Object.assign(new Error("EFS is Windows-only"), { code: "efs-unplatform" }));
      return;
    }
    const child = spawn("cipher", args, { windowsHide: true });
    let out = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      reject(Object.assign(new Error("cipher timed out"), { code: "efs-timeout" }));
    }, TIMEOUT_MS);
    const push = (chunk) => { out += chunk.toString("binary"); };
    child.stdout.on("data", push);
    child.stderr.on("data", push);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(Object.assign(new Error("cipher spawn failed: " + err.message), { code: "efs-spawn" }));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 0, out: decodeCipherOut(out) });
    });
  });
}

/**
 * cipher.exe emits GBK/CP936 text on Chinese Windows. Node's "binary" (latin1)
 * round-trips every byte; decode utf8 first, fall back to a best-effort
 * GBK-ish interpretation when the output contains non-ascii and is not valid
 * utf8 (detected via the replacement character). ASCII paths/usernames survive
 * either way.
 */
function decodeCipherOut(raw) {
  const asUtf8 = Buffer.from(raw, "latin1").toString("utf8");
  if (asUtf8.indexOf("\uFFFD") === -1) return asUtf8;
  // Invalid utf8 → keep the latin1 bytes as-is (ASCII portions still exact;
  // CJK labels degrade but the machine-parseable parts — U/E letters, paths,
  // "Encrypted Data:" — are always pure ASCII in our use).
  return raw;
}

/**
 * Parse `cipher /c <file>` output into a stable state object.
 * The parseable lines are ASCII: "U <name>" / "E <name>", "Users who can
 * decrypt:", "Recovery Certificates:".
 */
export function parseCipherC(out, file) {
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const name = file.split(/[\\/]/).pop();
  let encrypted = null;
  for (const l of lines) {
    if (l === "U " + name || l.startsWith("U ")) { encrypted = false; break; }
    if (l === "E " + name || l.startsWith("E ")) { encrypted = true; break; }
  }
  const canDecrypt = [];
  const recovery = [];
  let section = null;
  for (const l of lines) {
    if (l === "Users who can decrypt:") { section = canDecrypt; continue; }
    if (l === "Recovery Certificates:") { section = recovery; continue; }
    if (section && (l.startsWith("Certificate thumbprint") || l.startsWith("Compatibility") || l.startsWith("Algorithm") || l.startsWith("Key"))) {
      section = null;
      continue;
    }
    if (section && l && !l.startsWith("Listing") && !l.startsWith("New files") && !l.startsWith("E ") && !l.startsWith("U ")) {
      section.push(l);
    }
  }
  return {
    present: true,
    encrypted: encrypted === true,
    canDecrypt,
    recoveryCerts: recovery,
  };
}

/** Read the file's EFS state (metadata only; never reads content). */
export async function efsState(file) {
  if (platform() !== "win32") return { present: false, encrypted: null, reason: "non-windows" };
  if (!existsSync(file)) return { present: false, encrypted: null, reason: "no-file" };
  const r = await runCipher(["/c", file], file);
  const st = parseCipherC(r.out, file);
  st.cipherExit = r.code;
  return st;
}

/** Encrypt the file (idempotent if already encrypted). */
export async function efsEncrypt(file) {
  const before = await efsState(file);
  if (before.encrypted === true) return { ok: true, skipped: true, state: before };
  const r = await runCipher(["/e", file], file);
  if (/Access is denied/i.test(r.out)) {
    throw Object.assign(new Error("cipher /e denied: " + r.out.slice(0, 160)), { code: "efs-denied" });
  }
  // The EFS flag itself is the source of truth, not cipher's exit code.
  const after = await efsState(file);
  if (after.encrypted !== true) {
    throw Object.assign(new Error("EFS flag not set after cipher /e (exit " + r.code + ")"), { code: "efs-flag" });
  }
  return { ok: true, state: after };
}

/** Decrypt the file (reversible; restores plaintext-on-disk behavior). */
export async function efsDecrypt(file) {
  await runCipher(["/d", file], file);
  const after = await efsState(file);
  if (after.encrypted === true) {
    throw Object.assign(new Error("EFS flag still set after cipher /d"), { code: "efs-flag" });
  }
  return { ok: true, state: after };
}

/**
 * Guard step for auto-setup / manual run: if the file exists and is not
 * encrypted, encrypt it. Returns a plain-language-friendly result object.
 * Non-fatal by contract: callers wrap in try/catch and keep going.
 */
export async function efsEnsureEncrypted(file) {
  return efsEncrypt(file);
}

/**
 * Read a raw file without EFS (only used for the plugin's OWN recovery-key
 * PFX if we generate one later; never used for the credentials file).
 */
export function readRaw(file) {
  return readFileSync(file);
}
