"use strict";
// DPAPI bridge test (sandbox-adapted): node -> powershell.exe ProtectedData.
// My pwsh tool sandbox forbids capturing child stdio via pipes (EPERM), so
// this test variant passes input via a temp file and collects output via a
// temp file (stdio all 'ignore'). The fake value here is a test string, not
// a real credential — file I/O is fine for the test. lib/dpapi.js uses STDIN
// at plugin runtime (the DSH host process is not confined); that exact path
// is verified post-install via the /dsh-sec/vault/dpapi-test route.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dpapi-test-"));
const inFile = path.join(dir, "in.b64");
const outEnc = path.join(dir, "enc.b64");
const outDec = path.join(dir, "dec.txt");
try {
  const plain = "DPAPI-BRIDGE-TEST-42-zhongwen-checg";
  fs.writeFileSync(inFile, Buffer.from(plain, "utf8").toString("base64"));

  const PROTECT = [
    "$ErrorActionPreference = 'Stop'",
    "try { [void][System.Reflection.Assembly]::LoadWithPartialName('System.Security') } catch {}",
    "try { [void][System.Reflection.Assembly]::LoadWithPartialName('System.Core') } catch {}",
    "$in = (Get-Content -Raw -LiteralPath '" + inFile + "').Trim()",
    "$b = [System.Convert]::FromBase64String($in)",
    "$enc = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[System.IO.File]::WriteAllText('" + outEnc + "', [System.Convert]::ToBase64String($enc))",
  ].join("\n");
  const UNPROTECT = [
    "$ErrorActionPreference = 'Stop'",
    "try { [void][System.Reflection.Assembly]::LoadWithPartialName('System.Security') } catch {}",
    "try { [void][System.Reflection.Assembly]::LoadWithPartialName('System.Core') } catch {}",
    "$in = (Get-Content -Raw -LiteralPath '" + outEnc + "').Trim()",
    "$b = [System.Convert]::FromBase64String($in)",
    "$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[System.IO.File]::WriteAllText('" + outDec + "', [System.Text.Encoding]::UTF8.GetString($dec), (New-Object System.Text.UTF8Encoding($false)))",
  ].join("\n");

  for (const [name, script] of [["protect", PROTECT], ["unprotect", UNPROTECT]]) {
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      stdio: "ignore",
      timeout: 25000,
      windowsHide: true,
    });
    if (r.error) throw new Error(name + " spawn: " + r.error.message);
    if (r.status !== 0) throw new Error(name + " exit " + r.status);
  }

  const encB64 = fs.readFileSync(outEnc, "utf8").trim();
  const dec = fs.readFileSync(outDec, "utf8", "utf8");
  console.log("encLen=" + encB64.length);
  console.log("encHead=" + encB64.slice(0, 24));
  console.log("roundtrip=" + (dec === plain ? "true" : "false"));
  if (dec !== plain) {
    console.log("gotLen=" + dec.length);
    process.exitCode = 1;
  } else {
    console.log("OK: powershell.exe child + ProtectedData works (file-IO variant)");
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
