/**
 * DPAPI bridge — protect/unprotect via a child powershell.exe
 * (System.Security.Cryptography.ProtectedData, CurrentUser scope).
 *
 * Transport policy:
 *   1. PRIMARY  = STDIN in / STDOUT out. The plaintext never appears on a
 *      command line (no process-list / argv leak) and never touches disk.
 *   2. FALLBACK = temp file (mkdtemp + 0600-equivalent + immediate delete),
 *      used only when the runtime refuses piped stdio for the child (EPERM
 *      from a confined sandbox). The fallback is reported as
 *      transport="file" so the UI can show the degradation honestly.
 *
 * Windows only. On other platforms every operation rejects with
 * {code:"dpapi-unplatform"} — the caller surfaces an honest "unsupported"
 * state instead of pretending.
 *
 * Log discipline: never log the plaintext, the ciphertext, or their lengths
 * beyond a coarse bound; log transport + duration only.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TIMEOUT_MS = 15_000;

/** Shared PowerShell prologue: strict mode + explicit assembly loads
 * (LoadWithPartialName('System.Security') is required — a bare
 * [System.Security.Cryptography.ProtectedData] reference does not load the
 * assembly in -NoProfile pwsh 7. Measure 2026-12-07: TypeNotFound without it). */
const PROLOGUE = [
  "$ErrorActionPreference = 'Stop'",
  "try { [void][System.Reflection.Assembly]::LoadWithPartialName('System.Security') } catch {}",
  "try { [void][System.Reflection.Assembly]::LoadWithPartialName('System.Core') } catch {}",
].join("\n");

const PROTECT_STDIN =
  PROLOGUE +
  "\n" +
  "$in = [Console]::In.ReadToEnd()" +
  "\n$b = [System.Convert]::FromBase64String($in)" +
  "\n$enc = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)" +
  "\n[Console]::Out.Write([System.Convert]::ToBase64String($enc))";

const UNPROTECT_STDIN =
  PROLOGUE +
  "\n" +
  "$in = [Console]::In.ReadToEnd()" +
  "\n$b = [System.Convert]::FromBase64String($in)" +
  "\n$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)" +
  "\n[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($dec))";

/** @typedef {{code: string, message: string}} DpapiError */

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * Run powershell with input on stdin, capturing stdout.
 * @param {string} script
 * @param {string} inputBase64
 * @returns {Promise<string>} stdout (trimmed)
 */
function runStdin(script, inputBase64) {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
    });
    let out = "";
    let errOut = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* already dead */ }
      reject(fail("dpapi-timeout", "powershell exceeded " + TIMEOUT_MS + "ms"));
    }, TIMEOUT_MS);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { errOut += d; });
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(fail("dpapi-spawn", "spawn powershell failed: " + e.code));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) reject(fail("dpapi-powershell", "powershell exit " + code + ": " + errOut.slice(0, 300)));
      else resolve(out.trim());
    });
    child.stdin.on("error", (e) => {
      // EPERM/EACCES from a confined runtime = the file-fallback signal.
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const err = fail("dpapi-stdio", "stdin refused: " + e.code);
      err.code = "dpapi-stdio";
      reject(err);
    });
    child.stdin.end(inputBase64);
  });
}

/** File-IO fallback (no child stdio): input/output via temp files. */
function runFile(scriptBody, inFile, outFile) {
  const script =
    PROLOGUE +
    "\n$in = (Get-Content -Raw -LiteralPath '" + inFile + "').Trim()" +
    "\n" + scriptBody +
    "\n[System.IO.File]::WriteAllText('" + outFile + "', $out)";
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      stdio: "ignore",
      windowsHide: true,
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* already dead */ }
      reject(fail("dpapi-timeout", "powershell exceeded " + TIMEOUT_MS + "ms"));
    }, TIMEOUT_MS);
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(fail("dpapi-spawn", "spawn powershell failed: " + e.code));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) reject(fail("dpapi-powershell", "powershell exit " + code));
      else resolve(readFileSync(outFile, "utf8").trim());
    });
  });
}

/**
 * DPAPI-protect a buffer (CurrentUser scope).
 * @param {Buffer} buf plaintext
 * @returns {Promise<{value: string, transport: "stdin"|"file"}>} base64 ciphertext
 */
export async function protect(buf) {
  if (process.platform !== "win32") throw fail("dpapi-unplatform", "DPAPI is Windows-only");
  const input = buf.toString("base64");
  try {
    const value = await runStdin(PROTECT_STDIN, input);
    if (!/^[A-Za-z0-9+/=]+$/.test(value) || value.length < 16) throw fail("dpapi-shape", "protect: unexpected output shape");
    return { value, transport: "stdin" };
  } catch (err) {
    if (err && err.code !== "dpapi-stdio") throw err;
    // confined-stdio fallback
    const dir = mkdtempSync(join(tmpdir(), "dsh-sec-dpapi-"));
    try {
      const inFile = join(dir, "in.b64");
      const outFile = join(dir, "out.b64");
      writeFileSync(inFile, input, { mode: 0o600 });
      const value = await runFile("$b = [System.Convert]::FromBase64String($in)\n$enc = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)\n$out = [System.Convert]::ToBase64String($enc)", inFile, outFile);
      if (!/^[A-Za-z0-9+/=]+$/.test(value)) throw fail("dpapi-shape", "protect(file): unexpected output shape");
      return { value, transport: "file" };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/**
 * DPAPI-unprotect a base64 ciphertext (CurrentUser scope).
 * @param {string} value base64 ciphertext
 * @returns {Promise<{value: Buffer, transport: "stdin"|"file"}>} plaintext
 */
export async function unprotect(value) {
  if (process.platform !== "win32") throw fail("dpapi-unplatform", "DPAPI is Windows-only");
  try {
    const text = await runStdin(UNPROTECT_STDIN, value);
    return { value: Buffer.from(text, "utf8"), transport: "stdin" };
  } catch (err) {
    if (err && err.code !== "dpapi-stdio") throw err;
    const dir = mkdtempSync(join(tmpdir(), "dsh-sec-dpapi-"));
    try {
      const inFile = join(dir, "in.b64");
      const outFile = join(dir, "out.bin");
      writeFileSync(inFile, value, { mode: 0o600 });
      await runFile(
        "$b = [System.Convert]::FromBase64String($in)\n$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)\n[System.IO.File]::WriteAllBytes('" + outFile + "', $dec)\n$out = ''",
        inFile,
        outFile
      );
      return { value: readFileSync(outFile), transport: "file" };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/**
 * Round-trip self-test (drives the /dsh-sec/vault/dpapi-test route).
 * Uses a synthetic value — never a real credential.
 * @returns {Promise<{ok: boolean, transport: "stdin"|"file", ms: number, encLen: number, note?: string}>}
 */
export async function testRoundtrip() {
  const probe = Buffer.from("dsh-sec dpapi probe " + Date.now(), "utf8");
  const t0 = Date.now();
  let p;
  try {
    p = await protect(probe);
  } catch (err) {
    return { ok: false, transport: "none", ms: Date.now() - t0, note: (err && err.code) || String(err) };
  }
  try {
    const u = await unprotect(p.value);
    const ok = u.value.equals(probe);
    return {
      ok,
      transport: p.transport === "file" ? "file" : u.transport,
      ms: Date.now() - t0,
      encLen: p.value.length,
      note: p.transport === "file" ? "stdin refused by runtime; temp-file transport in use" : undefined,
    };
  } catch (err) {
    return { ok: false, transport: p.transport, ms: Date.now() - t0, note: "unprotect: " + ((err && err.code) || String(err)) };
  }
}
