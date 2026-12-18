/**
 * dsh-suez-security — host-side entry (v1.0 MVP: P3 scanner + P11 vault/ACL
 * + P5 disclosure).
 *
 * Threat model (honest, per PRD):
 *   - This plugin can read every plaintext session and credential on this
 *     host: it is itself a sensitive surface. Mitigations: all routes are
 *     same-origin behind the host SSO gate AND our own trust fence; output
 *     is masked (first3…last2, never >=8 raw chars); the plugin has ZERO
 *     outbound endpoints (no fetch, no telemetry, no "phone home"); all
 *     artifacts live under $HOME/.dsh-security (NOT under the OneDrive-
 *     synced workspace, NOT under $DSH_HOME which the host watches).
 *   - P11 provider integration is BLOCKED on DSH 0.2.2-rc.5 (composition
 *     row name-assertion, no crypto hook in credentials-local Config,
 *     launchEnvironment frozen at boot). The vault + ACL features are real;
 *     the "connected to DSH model resolution" claim is deliberately absent.
 *
 *   - Best-practice auto-setup (POST /auto-setup, GET /auto-setup):
 *     first-run convenience for non-technical colleagues — incremental
 *     scan + ACL tighten (Windows, reversible, snapshot first) + vault
 *     dry-run (encrypted vault copy of the refs; the live credentials file
 *     is NEVER touched) + EFS transparent encryption (Windows: the file on
 *     disk is ciphertext to everyone but the owner user, who — including the
 *     DSH host process — reads plaintext transparently; the host's atomic
 *     rewrites drop the flag, so a 30s guard re-encrypts; the host watcher
 *     treats unchanged content as a no-op, so this never invalidates the
 *     live document). State: $HOME/.dsh-security/auto-setup.json.
 */
import z from "@deepseek-ai/schemastery";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, renameSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, platform } from "node:os";
import { makeHttp } from "./lib/http.js";
import { makeVault } from "./lib/vault.js";
import { makeAclManager } from "./lib/acl.js";
import { makeDisclosure } from "./lib/disclosure.js";
import { makeScanner, CATEGORY_ORDER } from "./lib/scanner.js";
import * as dpapi from "./lib/dpapi.js";
import * as efs from "./lib/efs.js";
import { runHygiene } from "./lib/hygiene.js";
import { scanAll, installedNamesFromPatch, itSummary } from "./lib/gate.js";
import { redactRecord } from "./lib/redact.js";
import { makeExclusionPredicate, normalizePolicy, DEFAULT_POLICY, channelArmed, OUTBOUND_MODES } from "./lib/outbound.js";
import { relayoutTempRoot, makeSandboxTempGuard, sandboxTempRoot, DEFAULT_GUARD_INTERVAL_MS } from "./lib/sandbox-temp.js";
import { resolveDataDir, migrateLegacyDataDir } from "./lib/instance.js";
import { currentUserSid } from "./lib/acl-win32.js";

export const inject = ["webServer"];

export const Config = z.object({
  /** Master switch; false unmounts all routes. */
  enabled: z.boolean().default(true),
  /** Route prefix for all same-origin endpoints. */
  routePrefix: z.string().default("/dsh-sec"),
  /** Extra trusted Hostnames for the trust fence (loopback always trusted). */
  trustedHosts: z.array(z.string()).default([]),
  /** P3: enable the sensitive-data scanner. */
  scanEnabled: z.boolean().default(true),
  /** P3: off | daily | weekly — incremental scan cadence. */
  scanInterval: z.union([z.const("off"), z.const("daily"), z.const("weekly")]).default("daily"),
  /** "" = env DSH_HOME else ~/.dsh. Override for tests. */
  dshHome: z.string().default(""),
  /** "" = env DSH_PROFILE else "web". */
  profileName: z.string().default(""),
  /** Per-file decompressed size cap (MiB) before the scanner skips a frame. */
  scanMaxFileMiB: z.number().default(64),
  /** P11b: transparent-encrypt the credentials file (EFS, Windows) + guard. */
  efsEnabled: z.boolean().default(true),
  /** Guard cadence for re-encrypting after the host's atomic rewrites (ms). */
  efsGuardIntervalMs: z.number().min(5000).default(30000),
  /**
   * Run the one-click auto-setup (scan + ACL + vault + EFS) automatically a
   * few seconds after the plugin loads (i.e. at DSH start / plugin install),
   * so users never have to open the settings page and click anything.
   * Fully idempotent — safe to re-run on every restart.
   */
  autoSetupOnStart: z.boolean().default(true),
  /** Delay before the on-start run fires (ms); gives the host time to settle. */
  autoSetupDelayMs: z.number().min(0).default(15000),
  /** P7b: enable the install-time gate (static scan of installed plugins + skills). */
  gateEnabled: z.boolean().default(true),
  /** P7b: corporate domains counted as "whitelisted endpoints" (not flagged). */
  gateCorpDomains: z.array(z.string()).default(["suezasia.com", "suez-asia.local", "suez-asia.cn"]),
  /** P7b: names (package or skill dir) trusted as-is — banner suppressed. */
  gateTrustList: z.array(z.string()).default([]),
  /** P7b: how often the watcher re-scans when the installed set changes (ms). */
  gateWatchIntervalMs: z.number().min(10000).default(60000),
  /**
   * P2: mount the outbound redaction rule on the host's
   * `session-telemetry/record` waterfall. The host ships no rules of its
   * own, so this is the only listener on this deployment: every record the
   * telemetry backend exports (feedback-only capture today) is stripped of
   * the 8 sensitive classes before it can leave this machine. The canonical
   * session log is never rewritten. A throwing listener withholds that one
   * record (host-side fail-closed), it cannot crash the agent loop.
   */
  redactEnabled: z.boolean().default(true),
  /**
   * P1: outbound session-log gate. observe = exposure report only (never
   * touches the outbound request); block-all / block-sessions = host-native
   * whole-field suppression of dsh_session_log via
   * sessionLogDeepSeek.registerExclusion (no field-level rewrite seam exists
   * on DSH 0.2.2-rc.5, so per-value redaction of this channel is unavailable).
   */
  outboundGateEnabled: z.boolean().default(true),
  /**
   * P12: relocate this process's TMP/TEMP to <dataDir>/sandbox-temp at
   * plugin load so the sandbox's private temp dirs (dsh-XXXXXX) no longer
   * live under the system Temp that external cleaners sweep, and watch
   * that root to rebuild + re-ACL a dir an external process deletes
   * (same name, same derived SID — the provider's cached grant stays
   * valid). Windows only; no-op elsewhere.
   */
  sandboxTempGuardEnabled: z.boolean().default(true),
  /** P12: guard poll cadence (ms). */
  sandboxTempGuardIntervalMs: z.number().min(1000).default(DEFAULT_GUARD_INTERVAL_MS),
});

export function apply(ctx, config) {
  if (config.enabled === false) return;

  const server = ctx.get("webServer");
  const log = ctx.logger("dsh-sec");
  const prefix = config.routePrefix || "/dsh-sec";

  const dshHome = config.dshHome || process.env.DSH_HOME || join(homedir(), ".dsh");
  const profileName = config.profileName || process.env.DSH_PROFILE || "web";
  const profileDir = join(dshHome, "profiles", profileName);
  // v0.14.0: all plugin state is per (Windows user SID, DSH_HOME) so that two
  // DSH_HOME trees never share acl/tightened state, vault or backups. The old
  // single ~/.dsh-security directory is copied (not moved) into the new place
  // on first use; the old files stay as a safety copy.
  let identitySid = null;
  if (platform() === "win32") {
    try { identitySid = currentUserSid(); } catch { identitySid = null; }
  }
  const dataRoots = resolveDataDir({ home: homedir(), dshHome, sid: identitySid, windows: platform() === "win32" });
  const dataDir = dataRoots.dataDir;
  mkdirSync(dataDir, { recursive: true });
  if (dataRoots.scoped) {
    try { migrateLegacyDataDir({ baseDataDir: dataRoots.baseDataDir, dataDir, log }); }
    catch (err) { log.warn("dsh-sec: legacy data migration incomplete code=" + ((err && err.code) || "internal")); }
  }

  // ---------- P12 sandbox-temp relocation (Windows only) -------------------
  // Must run BEFORE any sandbox command can fire: the provider materializes
  // its private temp dir from os.tmpdir() on first use, which reads TMP/TEMP
  // (no boot cache — measured). Relocating to <dataDir>/sandbox-temp moves
  // the dirs out of the system Temp that external cleaners sweep; the
  // runner child inherits the modified env, and Win32 GetTempPathW (ACL
  // lock dir) reads the same variables, so the chain stays consistent.
  const sandboxTempEnabled = config.sandboxTempGuardEnabled !== false && platform() === "win32";
  let sandboxTemp = null; // relayout result
  let sandboxGuard = null;
  if (sandboxTempEnabled) {
    sandboxTemp = relayoutTempRoot({ dataDir, log });
    if (sandboxTemp.relocated) {
      log.info("dsh-sec: sandbox-temp relocated to " + sandboxTemp.root);
    }
  }

  const credentialsFile = join(dshHome, ".credentials.yaml");
  // Host install root (best effort): the host resolves this package via a
  // link, so node_modules/<name> next to our lib dir is the plugin root and
  // its parent holds the host packages for disclosure's third-party manifest
  // reads (a wrong guess just degrades to "manifest unknown").
  const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const installRoot = dirname(pluginRoot);
  const autoSetupFile = join(dataDir, "auto-setup.json");
  const http = makeHttp({ log, trustedHosts: config.trustedHosts || [] });
  const vault = makeVault({ credentialsFile, dataDir, dpapi });
  const acl = makeAclManager({
    credentialsFile,
    stateFile: join(dataDir, "acl-state.json"),
    backupFile: join(dataDir, "acl-backup.txt"),
  });
  const disclosure = makeDisclosure({ profileDir, dshHome, installRoot });
  const scanner = makeScanner({ dshHome, dataDir, maxBytes: (config.scanMaxFileMiB || 64) * 1024 * 1024, log });

  // ---------- P7b install-time gate ---------------------------------------
  // Read-only static scan of the installed plugin rows (profile
  // cordis.patch.yml) + skill directories. Result cached in
  // $HOME/.dsh-security/gate-scan.json; every scan appends to the
  // install-gate.jsonl audit log (feeds P10 / P7 baseline later).
  // Quarantine moves a package dir to $HOME/.dsh-security/quarantine/
  // (reversible; the host row stays — a quarantined row degrades to a
  // "row without local dir" skip, and the UI names that state).
  const gateScanFile = join(dataDir, "gate-scan.json");
  const gateAuditFile = join(dataDir, "install-gate.jsonl");
  const quarantineDir = join(dataDir, "quarantine");
  const skillRoots = [join(dshHome, "skills"), join(profileDir, "skills")];
  const patchFile = join(profileDir, "cordis.patch.yml");
  let gateBusy = false;
  // UI-facing view of a scan: the raw scan + the plain-text IT review summary
  // (copy-paste friendly; the summary is the exact thing IT should receive).
  const gateView = (scan) => {
    if (!scan || !Array.isArray(scan.items)) return scan;
    let summary = null;
    try {
      summary = itSummary(scan, { dshHome });
    } catch { /* summary is convenience-only */ }
    return { ...scan, summary };
  };
  const readGate = () => {
    if (!existsSync(gateScanFile)) return null;
    try {
      return JSON.parse(readFileSync(gateScanFile, "utf8"));
    } catch {
      return null;
    }
  };
  const runGate = async () => {
    if (gateBusy) return readGate() || { scannedAt: null, error: "gate-busy" };
    gateBusy = true;
    try {
      const installed = [...installedNamesFromPatch(patchFile)];
      const scan = scanAll({
        profileDir,
        skillRoots,
        installedNames: installed,
        corpDomains: config.gateCorpDomains || [],
        trustList: config.gateTrustList || [],
        selfName: "dsh-suez-security",
      });
      // audit log: one line per scan, one line per non-ok item (append-only)
      try {
        const line = JSON.stringify({ ts: new Date().toISOString(), gateVersion: scan.gateVersion, counts: scan.counts, scope: scan.scope.length, elapsedMs: scan.elapsedMs });
        appendFileSync(gateAuditFile, line + "\n", "utf8");
        for (const it of scan.items) {
          if (it.verdict === "ok") continue;
          const l = JSON.stringify({
            ts: new Date().toISOString(),
            item: it.name,
            kind: it.kind,
            version: it.version || null,
            source: it.source || null,
            sha256: it.sha256,
            verdict: it.verdict,
            endpoints: it.endpoints,
            signals: it.signals.filter((s) => s.tier !== "green").map((s) => ({ id: s.id, tier: s.tier, file: s.file || null })),
          });
          appendFileSync(gateAuditFile, l + "\n", "utf8");
        }
      } catch { /* audit append failure must not break the scan */ }
      writeFileSync(gateScanFile, JSON.stringify(scan, null, 2), "utf8");
      log.info("dsh-sec: gate scan ok=" + scan.counts.ok + " warn=" + scan.counts.warn + " block=" + scan.counts.block + " ms=" + scan.elapsedMs);
      return scan;
    } catch (err) {
      log.warn("dsh-sec: gate scan failed code=" + ((err && err.code) || "internal"));
      const prev = readGate();
      return prev ? { ...prev, error: (err && err.code) || "gate-failed" } : { scannedAt: null, error: (err && err.code) || "gate-failed" };
    } finally {
      gateBusy = false;
    }
  };
  const quarantineDirOf = (name) => join(quarantineDir, name.replace(/[\\/:*?"<>|]/g, "_"));
  const isQuarantined = (name) => existsSync(quarantineDirOf(name));
  // List quarantined items. The original package name is kept in a sidecar
  // (`.name`) because the dir name is the sanitized form (scoped names have
  // "/" → "_"); without the sidecar the restore route could not map back.
  const listQuarantined = () => {
    const names = [];
    if (!existsSync(quarantineDir)) return names;
    let entries;
    try {
      entries = readdirSync(quarantineDir, { withFileTypes: true });
    } catch {
      return names;
    }
    for (const en of entries) {
      if (!en.isDirectory()) continue;
      const dir = join(quarantineDir, en.name);
      let name = en.name;
      try {
        const side = readFileSync(join(dir, ".name"), "utf8").trim();
        if (side) name = side;
      } catch { /* pre-sidecar quarantine — use the dir name */ }
      names.push({ name, dir: en.name });
    }
    return names;
  };
  // Restore: move the quarantined dir back to <profileDir>/node_modules/<name>.
  // Scoped paths only; name is validated against the row set before we touch
  // anything (the host's restart-required state then re-activates the row).
  const restorePackage = (name) => {
    if (typeof name !== "string" || !/^[A-Za-z0-9@/_.-]+$/.test(name)) throw Object.assign(new Error("bad package name"), { code: "bad-request" });
    const from = quarantineDirOf(name);
    if (!existsSync(from)) throw Object.assign(new Error("not quarantined"), { code: "not-found" });
    const nm = join(profileDir, "node_modules");
    const segs = name.split("/");
    const to = join(nm, ...segs);
    mkdirSync(dirname(to), { recursive: true });
    if (existsSync(to)) throw Object.assign(new Error("target already exists — rename the quarantine dir manually"), { code: "conflict" });
    renameSync(from, to);
    log.info("dsh-sec: gate restored " + name + " to " + to);
    return { ok: true, restored: to };
  };

  // ---------- DPAPI probe cache (avoids spawning powershell per UI load) --
  let dpapiCache = { at: 0, value: null };
  const dpapiProbe = async () => {
    if (Date.now() - dpapiCache.at < 5 * 60 * 1000 && dpapiCache.value) return dpapiCache.value;
    const value = await dpapi.testRoundtrip();
    dpapiCache = { at: Date.now(), value };
    return value;
  };

  // ---------- EFS state cache (cipher /c spawns a process; 60s TTL) --------
  let efsCache = { at: 0, value: null };
  const efsProbe = async (force) => {
    if (!force && Date.now() - efsCache.at < 60 * 1000 && efsCache.value) return efsCache.value;
    try {
      const value = await efs.efsState(credentialsFile);
      efsCache = { at: Date.now(), value };
      return value;
    } catch (err) {
      return efsCache.value || { present: false, encrypted: null, reason: (err && err.code) || "efs-error" };
    }
  };

  // ---------- active-route refs (vault plan warnings) -----------------------
  const activeRefs = () => {
    try {
      const rep = disclosure.report();
      const set = new Set();
      const active = rep.modelRoutes.active;
      for (const p of rep.modelRoutes.providers) {
        if (p.apiKeyEnv && active && (p.name === active.provider || String(active.provider).includes(p.name))) set.add(p.apiKeyEnv);
      }
      return [...set];
    } catch {
      return [];
    }
  };

  // ---------- method + fence gate (answers the error, returns false) -------
  const getOnly = (req, res) => {
    if (req.method !== "GET") {
      http.methodNot(res);
      return false;
    }
    return http.passFence(req, res);
  };
  const postOnly = (req, res) => {
    if (req.method !== "POST") {
      http.methodNot(res);
      return false;
    }
    return http.passFence(req, res);
  };

  // ---------- GET {p}/state -------------------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/state",
        handler: async (req, res) => {
          if (!getOnly(req, res)) return;
          try {
            const dp = await dpapiProbe();
            const efsSt = await efsProbe(false);
            http.sendJson(res, 200, {
              name: "dsh-suez-security",
              version: "0.14.0",
              platform: platform(),
              dshHome,
              profileName,
              dataDir,
              scan: { enabled: config.scanEnabled, interval: config.scanInterval, lastRun: scanner.lastScan(), categories: CATEGORY_ORDER },
              vault: { exists: existsSync(vault.vaultFile), credentialsFilePresent: existsSync(credentialsFile) },
              acl: acl.state(),
              dpapi: dp,
              efs: { enabled: config.efsEnabled, ...efsSt },
              redact: { enabled: config.redactEnabled },
              outbound: { enabled: config.outboundGateEnabled !== false },
              sandbox: {
                enabled: sandboxTempEnabled,
                relocated: sandboxTemp ? sandboxTemp.relocated : false,
                root: sandboxTempEnabled ? sandboxTempRoot(dataDir) : null,
                guard: sandboxGuard ? sandboxGuard.state() : null,
              },
            });
          } catch (err) {
            http.answerError(err, res, "state");
          }
        },
      }),
    "dsh-sec: state route"
  );

  // ---------- P12: GET {p}/sandbox-temp ------------------------------------
  // Live view of the sandbox-temp relocation + guard. Read-only.
  if (sandboxTempEnabled) {
    sandboxGuard = makeSandboxTempGuard({
      root: sandboxTempRoot(dataDir),
      log,
      intervalMs: Math.max(1000, config.sandboxTempGuardIntervalMs || DEFAULT_GUARD_INTERVAL_MS),
    });
    ctx.effect(
      () => {
        sandboxGuard.start();
        return () => sandboxGuard.stop();
      },
      "dsh-sec: sandbox-temp guard"
    );
  }
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/sandbox-temp",
        handler: async (req, res) => {
          if (!getOnly(req, res)) return;
          try {
            const st = sandboxTempEnabled
              ? {
                  enabled: true,
                  relocated: sandboxTemp ? sandboxTemp.relocated : false,
                  root: sandboxTempRoot(dataDir),
                  intervalMs: Math.max(1000, config.sandboxTempGuardIntervalMs || DEFAULT_GUARD_INTERVAL_MS),
                  guard: sandboxGuard
                    ? sandboxGuard.state()
                    : { observed: [], restored: [], lastTickAt: null, lastRestoredAt: null, lastError: null, intervalMs: 0, root: sandboxTempRoot(dataDir) },
                }
              : { enabled: false, root: null, guard: null };
            http.sendJson(res, 200, st);
          } catch (err) {
            http.answerError(err, res, "sandbox-temp");
          }
        },
      }),
    "dsh-sec: sandbox-temp route"
  );

  // ---------- P2 outbound redaction (v0.7.0) ---------------------------------
  // Mount the only redaction rule on the host's `session-telemetry/record`
  // waterfall (dsh-session-telemetry\lib\index.js:161-162; docs say the host
  // ships NO rules of its own). Every exported record copy passes through
  // here; the canonical session log is never rewritten. ctx.on is an
  // effect, so the listener unwinds with the plugin.
  if (config.redactEnabled !== false) {
    ctx.on("session-telemetry/record", (record, next) => {
      try {
        const down = next();
        const r = redactRecord(down);
        if (r.redacted > 0) log.info("dsh-sec: redacted " + r.redacted + " value(s) in outbound record");
        return r.record;
      } catch (err) {
        // Re-throw inside the host's containment → that one record is
        // withheld fail-closed (documented host behavior), never the loop.
        log.warn("dsh-sec: redact listener error code=" + ((err && err.code) || "internal"));
        throw err;
      }
    });
  }

  // ---------- P1 outbound session-log gate (v0.8.0, downgraded design) ------
  // Seam verified on 0.2.2-rc.5: deepseekLlmApiExtensions has NO field-level
  // rewrite hook (register = sole provider per field; values are cloned +
  // Object.freeze after prepare; the adapter merges fields straight into the
  // body — dsh-llm-deepseek/lib/index.js:1431-1438). The only plugin-side
  // lever is host-native registerExclusion: whole-field suppression of
  // dsh_session_log (its value is a structuredClone, so rewriting the value
  // would not touch the canonical log — but there is no seam to intercept it
  // in flight). Hence: observe = local exposure report (byte-identical
  // guarantee by construction); block = whole-field suppression, scope all
  // or explicit session ids, with a bypass list (PRD gate.bypassSessions).
  // Redaction of this channel stays unavailable; the UI says so honestly.
  const outboundPolicyFile = join(dataDir, "outbound-policy.json");
  const readOutboundPolicy = () => {
    if (!existsSync(outboundPolicyFile)) return { ...DEFAULT_POLICY };
    try {
      const raw = JSON.parse(readFileSync(outboundPolicyFile, "utf8"));
      const norm = normalizePolicy(raw);
      return norm.ok ? norm.policy : { ...DEFAULT_POLICY };
    } catch {
      return { ...DEFAULT_POLICY };
    }
  };
  const saveOutboundPolicy = (policy) => {
    writeFileSync(outboundPolicyFile, JSON.stringify(policy, null, 1), "utf8");
  };
  // Live predicate holder: registerExclusion takes ONE static predicate, so
  // we register a closure over this holder and swap the holder in place on
  // policy change (no re-registration needed; the effect unwinds at unload).
  const outboundHolder = { predicate: makeExclusionPredicate(readOutboundPolicy()) };
  if (config.outboundGateEnabled !== false) {
    const svc = (() => {
      try {
        return ctx.get("sessionLogDeepSeek");
      } catch {
        return null;
      }
    })();
    if (svc && typeof svc.registerExclusion === "function") {
      ctx.effect(
        () => svc.registerExclusion((upload) => outboundHolder.predicate(upload)),
        "dsh-sec: outbound registerExclusion"
      );
      const initial = readOutboundPolicy();
      if (initial.mode !== "observe") log.info("dsh-sec: outbound gate armed mode=" + initial.mode + " blocked=" + initial.blocked.length);
    } else {
      log.warn("dsh-sec: outbound gate: sessionLogDeepSeek service unavailable — observe-only, block mode inert");
    }
  }
  /** Recompute the live predicate from a saved policy. @returns {string|null} error code */
  const applyOutboundPolicy = (policy) => {
    try {
      outboundHolder.predicate = makeExclusionPredicate(policy);
      return null;
    } catch {
      return "predicate-build-failed";
    }
  };
  const outboundView = () => {
    const policy = readOutboundPolicy();
    const scan = scanner.results();
    let exposure = null;
    if (scan && scan.files) {
      // Exposure surface: which session logs would ride the dsh_session_log
      // field if a DeepSeek-official request left this machine, and how many
      // sensitive values sit inside them. Local computation only — the
      // outbound request is never read or altered in observe mode.
      let files = 0;
      let hits = 0;
      const byCategory = {};
      for (const rel of Object.keys(scan.files)) {
        const row = scan.files[rel];
        if (row.kind !== "sessions" || row.status !== "ok" || !Array.isArray(row.findings)) continue;
        files += 1;
        for (const f of row.findings) {
          hits += f.count || 0;
          byCategory[f.category] = (byCategory[f.category] || 0) + (f.count || 0);
        }
      }
      const categories = Object.keys(byCategory)
        .map((c) => ({ category: c, count: byCategory[c] }))
        .sort((a, b) => b.count - a.count);
      exposure = { files, hits, categories, lastScanAt: scan.generatedAt || null };
    }
    const disc = (() => {
      try {
        const r = disclosure.report();
        return channelArmed(r.modelRoutes.active || {});
      } catch {
        return false;
      }
    })();
    const svcAvailable = (() => {
      try {
        const s = ctx.get("sessionLogDeepSeek");
        return !!(s && typeof s.registerExclusion === "function");
      } catch {
        return false;
      }
    })();
    return {
      mode: policy.mode,
      blocked: policy.blocked,
      bypass: policy.bypass,
      modes: OUTBOUND_MODES,
      redactAvailable: false,
      redactNote: "当前宿主版本无字段级改写缝隙：该通道只能整字段拦截或放行，逐值打码需宿主开放扩展点（已记入上游 FR）",
      channelArmed: disc,
      exclusionAvailable: svcAvailable,
      gateEnabled: config.outboundGateEnabled !== false,
      exposure,
      policySavedAt: null,
    };
  };

  // ---------- GET {p}/outbound ------------------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/outbound",
        handler: async (req, res) => {
          if (!getOnly(req, res)) return;
          try {
            http.sendJson(res, 200, outboundView());
          } catch (err) {
            http.answerError(err, res, "outbound");
          }
        },
      }),
    "dsh-sec: outbound view route"
  );

  // ---------- POST {p}/outbound/policy ----------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/outbound/policy",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          try {
            const body = await http.readJsonBody(req);
            const norm = normalizePolicy(body || {});
            if (!norm.ok) {
              const err = new Error("bad policy: " + norm.code);
              err.code = "bad-request";
              throw err;
            }
            const code = applyOutboundPolicy(norm.policy);
            if (code) {
              const err = new Error(code);
              err.code = "conflict";
              throw err;
            }
            saveOutboundPolicy(norm.policy);
            log.info("dsh-sec: outbound policy mode=" + norm.policy.mode + " blocked=" + norm.policy.blocked.length + " bypass=" + norm.policy.bypass.length);
            http.sendJson(res, 200, { ok: true, policy: norm.policy });
          } catch (err) {
            http.answerError(err, res, "outbound-policy");
          }
        },
      }),
    "dsh-sec: outbound policy route"
  );

  // ---------- GET {p}/scan ----------------------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/scan",
        handler: async (req, res) => {
          if (!getOnly(req, res)) return;
          try {
            const r = scanner.results();
            if (!r) return http.sendJson(res, 404, { error: "not-found", note: "no scan yet — run POST /scan/run" });
            http.sendJson(res, 200, r);
          } catch (err) {
            http.answerError(err, res, "scan-results");
          }
        },
      }),
    "dsh-sec: scan results route"
  );

  // ---------- POST {p}/scan/run -------------------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/scan/run",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          try {
            const r = await scanner.runFull();
            log.info("dsh-sec: manual full scan files=" + r.summary.files + " hits=" + r.summary.hits);
            http.sendJson(res, 200, r.summary);
          } catch (err) {
            http.answerError(err, res, "scan-run");
          }
        },
      }),
    "dsh-sec: run scan route"
  );

  // ---------- GET {p}/scan/context?rel=…&line=N ----------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/scan/context",
        handler: async (req, res) => {
          if (!getOnly(req, res)) return;
          try {
            const u = new URL(req.url, "http://localhost");
            const rel = u.searchParams.get("rel") || "";
            const line = parseInt(u.searchParams.get("line") || "", 10);
            if (!rel || !Number.isInteger(line) || line < 1) return http.badRequest(res);
            const r = await scanner.context(rel, line);
            http.sendJson(res, 200, r);
          } catch (err) {
            http.answerError(err, res, "scan-context");
          }
        },
      }),
    "dsh-sec: scan context route"
  );

  // ---------- GET {p}/hygiene (P4: credential hygiene check) ---------------
  // Standalone read-only pass: compares the current credential values
  // (in-memory only) against every DSH data surface. The response carries
  // masked values and file lists — never a raw credential.
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/hygiene",
        handler: async (req, res) => {
          if (!getOnly(req, res)) return;
          try {
            const r = await runHygiene({ dshHome, credentialsFile, maxBytes: (config.scanMaxFileMiB || 64) * 1024 * 1024 });
            log.info("dsh-sec: hygiene refs=" + (r.refs || []).length + " withHits=" + (r.refs || []).filter((x) => x.files.length > 0).length);
            http.sendJson(res, 200, r);
          } catch (err) {
            http.answerError(err, res, "hygiene");
          }
        },
      }),
    "dsh-sec: hygiene route"
  );

  // ---------- GET {p}/disclosure ----------------------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/disclosure",
        handler: async (req, res) => {
          if (!getOnly(req, res)) return;
          try {
            http.sendJson(res, 200, disclosure.report());
          } catch (err) {
            http.answerError(err, res, "disclosure");
          }
        },
      }),
    "dsh-sec: disclosure route"
  );

  // ---------- GET {p}/vault -----------------------------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/vault",
        handler: async (req, res) => {
          if (!getOnly(req, res)) return;
          try {
            const plan = await vault.plan({ activeRefs: activeRefs() });
            const dp = await dpapiProbe();
            http.sendJson(res, 200, { ...plan, dpapi: dp });
          } catch (err) {
            http.answerError(err, res, "vault-plan");
          }
        },
      }),
    "dsh-sec: vault plan route"
  );

  // ---------- POST {p}/vault/dpapi-test --------------------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/vault/dpapi-test",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          try {
            dpapiCache = { at: 0, value: null };
            const r = await dpapi.testRoundtrip();
            http.sendJson(res, r.ok ? 200 : 503, r);
          } catch (err) {
            http.answerError(err, res, "dpapi-test");
          }
        },
      }),
    "dsh-sec: dpapi test route"
  );

  // ---------- POST {p}/vault/migrate {refs, commit?} ----------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/vault/migrate",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          const body = await http.readJsonBody(req);
          if (!body) return http.badRequest(res);
          try {
            const refs = Array.isArray(body.refs) ? body.refs.map(String).filter(Boolean) : [];
            if (refs.length === 0) return http.badRequest(res);
            const r = await vault.migrate({ refs, commit: body.commit === true });
            log.info("dsh-sec: vault migrate refs=" + refs.length + " commit=" + String(r.dryRun === false));
            http.sendJson(res, 200, r);
          } catch (err) {
            http.answerError(err, res, "vault-migrate");
          }
        },
      }),
    "dsh-sec: vault migrate route"
  );

  // ---------- POST {p}/vault/restore {refs} -----------------------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/vault/restore",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          const body = await http.readJsonBody(req);
          if (!body) return http.badRequest(res);
          try {
            const refs = body.refs === "all" || (Array.isArray(body.refs) && body.refs.length > 0) ? body.refs : null;
            if (!refs) return http.badRequest(res);
            const r = await vault.restore(refs);
            log.info("dsh-sec: vault restore refs=" + (Array.isArray(r.restored) ? r.restored.length : 0));
            http.sendJson(res, 200, r);
          } catch (err) {
            http.answerError(err, res, "vault-restore");
          }
        },
      }),
    "dsh-sec: vault restore route"
  );

  // ---------- GET {p}/acl ------------------------------------------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/acl",
        handler: async (req, res) => {
          if (!getOnly(req, res)) return;
          try {
            const st = acl.state();
            let current = null;
            try { current = (await acl.dump()).trim(); } catch { current = null; }
            let inspect = null;
            try { inspect = await acl.inspect(); } catch { inspect = null; }
            http.sendJson(res, 200, { ...st, currentAcl: current, inspect });
          } catch (err) {
            http.answerError(err, res, "acl-state");
          }
        },
      }),
    "dsh-sec: acl state route"
  );

  // ---------- POST {p}/acl/tighten ------------------------------------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/acl/tighten",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          try {
            const r = await acl.tighten();
            const st = acl.state();
            log.info("dsh-sec: acl " + (r.already ? "verified" : "tightened") + " sid=" + (r.sid || st.sid || "?") + (r.removedWrong ? " removedWrong=" + r.removedWrong : ""));
            http.sendJson(res, 200, { ok: true, already: r.already === true, before: r.before.trim(), after: r.after.trim(), sid: r.sid || st.sid || null, removedWrong: r.removedWrong || 0, inheritedConverted: r.inheritedConverted || 0, addedSelf: r.addedSelf === true });
          } catch (err) {
            if (err && err.reasons) http.sendJson(res, 503, { error: err.code, reasons: err.reasons, problems: err.problems || [] });
            else http.answerError(err, res, "acl-tighten");
          }
        },
      }),
    "dsh-sec: acl tighten route"
  );

  // ---------- POST {p}/acl/restore ---------------------------------------------------------------------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/acl/restore",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          try {
            const r = await acl.restore();
            log.info("dsh-sec: acl restored sid=" + ((acl.state() && acl.state().sid) || "?"));
            http.sendJson(res, 200, { ok: true, after: r.after.trim() });
          } catch (err) {
            http.answerError(err, res, "acl-restore");
          }
        },
      }),
    "dsh-sec: acl restore route"
  );

  // ---------- EFS: transparent encryption of the credentials file -----------
  // Windows-only. The DSH host reads the file transparently (same owner user);
  // a stolen raw file decrypts only with the owner cert or a recovery cert.
  // GET {p}/efs?fresh=1 — state (60s cache; fresh=1 bypasses)
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/efs",
        handler: async (req, res) => {
          if (!getOnly(req, res)) return;
          const u = new URL(req.url, "http://localhost");
          const st = await efsProbe(u.searchParams.get("fresh") === "1");
          http.sendJson(res, 200, { enabled: config.efsEnabled, ...st });
        },
      }),
    "dsh-sec: efs state route"
  );

  // POST {p}/efs/encrypt — idempotent; safe to call any time
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/efs/encrypt",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          try {
            const r = await efs.efsEncrypt(credentialsFile);
            efsCache = { at: 0, value: null };
            log.info("dsh-sec: efs encrypt skipped=" + String(r.skipped === true));
            http.sendJson(res, 200, { ok: true, skipped: r.skipped === true, state: r.state });
          } catch (err) {
            http.answerError(err, res, "efs-encrypt");
          }
        },
      }),
    "dsh-sec: efs encrypt route"
  );

  // POST {p}/efs/decrypt — reversible back to plaintext-on-disk
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/efs/decrypt",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          try {
            const r = await efs.efsDecrypt(credentialsFile);
            efsCache = { at: 0, value: null };
            log.info("dsh-sec: efs decrypted");
            http.sendJson(res, 200, { ok: true, state: r.state });
          } catch (err) {
            http.answerError(err, res, "efs-decrypt");
          }
        },
      }),
    "dsh-sec: efs decrypt route"
  );

  // ---------- P7b gate routes ---------------------------------------------
  // GET  {p}/gate — latest scan (runs a fresh scan on disk-miss; ?fresh=1 forces)
  // POST {p}/gate/run — force a fresh scan, returns it
  // POST {p}/gate/quarantine {name} — move a plugin package dir to quarantine
  // POST {p}/gate/restore {name} — move it back (row re-activates on restart)
  // POST {p}/gate/trust {name} / {name, remove:true} — no-op: trustList is a
  //   static config (host-managed, restart to apply); the route reports that
  //   honestly instead of writing a runtime override that the watcher would
  //   ignore anyway.
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/gate",
        handler: async (req, res) => {
          if (req.method !== "GET") {
            http.methodNot(res);
            return;
          }
          if (!http.passFence(req, res)) return;
          const u = new URL(req.url, "http://localhost");
          if (u.searchParams.get("fresh") === "1") {
            const scan = await runGate();
            return http.sendJson(res, 200, gateView(scan));
          }
          const st = readGate();
          if (!st) {
            // disk-miss: run a scan once so the UI always has content
            const scan = await runGate();
            return http.sendJson(res, 200, gateView(scan));
          }
          http.sendJson(res, 200, gateView(st));
        },
      }),
    "dsh-sec: gate state route"
  );
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/gate/run",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          const scan = await runGate();
          http.sendJson(res, 200, gateView(scan));
        },
      }),
    "dsh-sec: gate run route"
  );
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/gate/quarantine",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          const body = await http.readJsonBody(req);
          if (!body) return http.badRequest(res);
          const name = typeof body.name === "string" ? body.name : "";
          if (!/^[A-Za-z0-9@/_.-]+$/.test(name)) return http.badRequest(res);
          try {
            if (isQuarantined(name)) return http.sendJson(res, 200, { ok: true, skipped: true, note: "already quarantined" });
            const src = join(profileDir, "node_modules", ...name.split("/"));
            if (!existsSync(src)) {
              return http.sendJson(res, 404, { error: "not-found", note: "no local package dir for this name (it may be a skill or already missing)" });
            }
            const dest = quarantineDirOf(name);
            mkdirSync(dirname(dest), { recursive: true });
            if (existsSync(dest)) return http.sendJson(res, 409, { error: "conflict", note: "quarantine slot occupied — restore or rename it first" });
            renameSync(src, dest);
            try {
              writeFileSync(join(dest, ".name"), name, "utf8");
              appendFileSync(gateAuditFile, JSON.stringify({ ts: new Date().toISOString(), action: "quarantine", item: name, dest }) + "\n", "utf8");
            } catch { /* audit is best-effort */ }
            // rescan so the UI reflects the new state (the quarantined row
            // now has no local dir and is skipped; the banner says so)
            void runGate();
            log.info("dsh-sec: gate quarantined " + name + " -> " + dest);
            http.sendJson(res, 200, { ok: true, quarantined: dest, note: "The row stays registered; restart the workbench so the plugin does not load. Restore it from the settings page any time." });
          } catch (err) {
            http.answerError(err, res, "gate-quarantine");
          }
        },
      }),
    "dsh-sec: gate quarantine route"
  );
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/gate/restore",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          const body = await http.readJsonBody(req);
          if (!body) return http.badRequest(res);
          const name = typeof body.name === "string" ? body.name : "";
          try {
            const r = restorePackage(name);
            try {
              appendFileSync(gateAuditFile, JSON.stringify({ ts: new Date().toISOString(), action: "restore", item: name }) + "\n", "utf8");
            } catch { /* audit is best-effort */ }
            void runGate();
            http.sendJson(res, 200, r);
          } catch (err) {
            http.answerError(err, res, "gate-restore");
          }
        },
      }),
    "dsh-sec: gate restore route"
  );
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/gate/trust",
        handler: async (req, res) => {
          if (!postOnly(req, res)) return;
          const body = await http.readJsonBody(req);
          if (!body) return http.badRequest(res);
          http.sendJson(res, 200, {
            ok: true,
            note: "trustList is a static plugin config (gateTrustList). Add the name there and restart the workbench — a runtime toggle would be silently ignored by the next watcher scan.",
          });
        },
      }),
    "dsh-sec: gate trust route"
  );

  // GET {p}/gate/quarantine/list — list quarantined package names (UI restore list)
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/gate/quarantine/list",
        handler: async (req, res) => {
          if (req.method !== "GET") {
            http.methodNot(res);
            return;
          }
          if (!http.passFence(req, res)) return;
          http.sendJson(res, 200, { names: listQuarantined() });
        },
      }),
    "dsh-sec: gate quarantine list route"
  );

  // ---------- auto-setup (one-click best practice) -------------------------
  // Read-only scan + reversible ACL tighten + vault dry-run of the refs that
  // do NOT feed the active model route (active refs are skipped and reported:
  // moving them would break the live route on 0.2.2-rc.5). The live
  // credentials file is NEVER stripped by auto-setup. Idempotent: tightened
  // ACL is skipped, the vault write is an additive union.
  let autoBusy = false;
  const readAutoSetup = () => {
    if (!existsSync(autoSetupFile)) return { ranAt: null, steps: null };
    try {
      return JSON.parse(readFileSync(autoSetupFile, "utf8"));
    } catch {
      return { ranAt: null, steps: null };
    }
  };
  const runAutoSetup = async () => {
    const steps = { scan: null, acl: null, vault: null, efs: null, sandboxTemp: null };
    // 1) incremental scan (fast, read-only)
    try {
      const r = await scanner.runIncremental();
      steps.scan = { ok: true, files: r.summary.files, hits: r.summary.hits, filesWithHits: r.summary.filesWithHits };
    } catch (err) {
      steps.scan = { ok: false, code: (err && err.code) || "scan-failed" };
    }
    // 2) ACL tighten (Windows only, reversible backup, non-fatal)
    //    v0.14.0: always check the REAL ACL. A stale tightened=true from the
    //    old version must not skip the check (the file may have been rewritten
    //    by the host, or carry an old wrongly granted ACE).
    if (platform() !== "win32" || !existsSync(credentialsFile)) {
      steps.acl = { ok: true, skipped: true, reason: platform() !== "win32" ? "non-windows" : "no-credentials-file" };
    } else {
      try {
        const ins = await acl.inspect();
        if (ins.ok && ins.healthy && !(ins.legacy && ins.legacy.wrong.length)) {
          await acl.tighten(); // state-only upgrade, no write when healthy
          const st = acl.state();
          steps.acl = { ok: true, skipped: ins.state && ins.state.tightened === true, owner: st.owner || null, sid: st.sid || ins.sid || null };
        } else {
          const r = await acl.tighten();
          const st = acl.state();
          steps.acl = { ok: true, owner: st.owner || null, sid: r.sid || st.sid || null, removedWrong: r.removedWrong || 0 };
        }
      } catch (err) {
        steps.acl = { ok: false, code: (err && err.code) || "acl-failed" };
        if (err && err.reasons) steps.acl.reasons = err.reasons;
      }
    }
    // 3) vault dry-run for non-active refs (live file untouched)
    try {
      const plan = await vault.plan({ activeRefs: activeRefs() });
      const eligible = plan.refs.filter((r) => !r.active).map((r) => r.ref);
      const skippedActive = plan.refs.filter((r) => r.active).map((r) => r.ref);
      if (eligible.length > 0) {
        await vault.migrate({ refs: eligible, commit: false });
        steps.vault = { ok: true, dryRun: true, migrated: eligible.length, skippedActive };
      } else {
        steps.vault = { ok: true, dryRun: true, migrated: 0, skippedActive };
      }
    } catch (err) {
      const code = (err && err.code) || "vault-failed";
      steps.vault = code === "vault-no-file" ? { ok: true, skipped: true, reason: "no-credentials-file" } : { ok: false, code };
    }
    // 4) EFS transparent encryption (Windows only; the host keeps reading
    //    plaintext; a guard re-encrypts after the host's atomic rewrites)
    if (config.efsEnabled === false) {
      steps.efs = { ok: true, skipped: true, reason: "disabled" };
    } else if (platform() !== "win32" || !existsSync(credentialsFile)) {
      steps.efs = { ok: true, skipped: true, reason: platform() !== "win32" ? "non-windows" : "no-credentials-file" };
    } else {
      try {
        const r = await efs.efsEncrypt(credentialsFile);
        efsCache = { at: 0, value: null };
        steps.efs = { ok: true, skipped: r.skipped === true };
      } catch (err) {
        steps.efs = { ok: false, code: (err && err.code) || "efs-failed" };
      }
    }
    // 5) sandbox-temp relocation + guard baseline (Windows only; the env
    //    move already happened at apply() — this step confirms the root and
    //    establishes the guard's first baseline so a delete is detected on
    //    the NEXT tick, never a restart)
    if (config.sandboxTempGuardEnabled === false) {
      steps.sandboxTemp = { ok: true, skipped: true, reason: "disabled" };
    } else if (platform() !== "win32") {
      steps.sandboxTemp = { ok: true, skipped: true, reason: "non-windows" };
    } else {
      try {
        const st = relayoutTempRoot({ dataDir, log });
        if (sandboxGuard) await sandboxGuard.tick();
        steps.sandboxTemp = { ok: true, root: st.root, observed: sandboxGuard ? sandboxGuard.state().observed.length : 0 };
      } catch (err) {
        steps.sandboxTemp = { ok: false, code: (err && err.code) || "sandbox-temp-failed" };
      }
    }
    const result = { ranAt: new Date().toISOString(), steps };
    writeFileSync(autoSetupFile, JSON.stringify(result, null, 2), "utf8");
    return result;
  };

  // ---------- GET/POST {p}/auto-setup (one route, method dispatch) ----------
  ctx.effect(
    () =>
      server.register({
        kind: "exact",
        path: prefix + "/auto-setup",
        handler: async (req, res) => {
          if (req.method !== "GET" && req.method !== "POST") {
            http.methodNot(res);
            return;
          }
          if (!http.passFence(req, res)) return;
          if (req.method === "GET") {
            http.sendJson(res, 200, readAutoSetup());
            return;
          }
          if (autoBusy) {
            http.sendJson(res, 409, { error: "conflict", note: "auto-setup already running" });
            return;
          }
          autoBusy = true;
          try {
            const r = await runAutoSetup();
            log.info("dsh-sec: auto-setup scan=" + (r.steps.scan && r.steps.scan.ok ? "ok" : "fail") + " acl=" + (r.steps.acl && r.steps.acl.ok ? (r.steps.acl.skipped ? "skip" : "ok") : "fail") + " vault=" + (r.steps.vault && r.steps.vault.ok ? (r.steps.vault.skipped ? "skip" : "ok") : "fail") + " efs=" + (r.steps.efs && r.steps.efs.ok ? (r.steps.efs.skipped ? "skip" : "ok") : "fail") + " sandboxTemp=" + (r.steps.sandboxTemp && r.steps.sandboxTemp.ok ? (r.steps.sandboxTemp.skipped ? "skip" : "ok") : "fail"));
            http.sendJson(res, 200, r);
          } catch (err) {
            http.answerError(err, res, "auto-setup");
          } finally {
            autoBusy = false;
          }
        },
      }),
    "dsh-sec: auto-setup route"
  );

  // ---------- P3 scheduler -----------------------------------------------------------------------------
  if (config.scanEnabled) {
    ctx.effect(
      () => {
        let busy = false;
        const tick = async () => {
          if (busy) return;
          busy = true;
          try {
            const r = await scanner.runIncremental();
            log.info("dsh-sec: scan tick files=" + r.summary.files + " rescanned=" + r.summary.rescanned + " hits=" + r.summary.hits);
          } catch (err) {
            log.warn("dsh-sec: scan tick failed code=" + ((err && err.code) || "internal") + " " + String((err && err.message) || "").slice(0, 120));
          } finally {
            busy = false;
          }
        };
        const initial = setTimeout(() => {
          void tick();
        }, 10_000);
        let interval = null;
        if (config.scanInterval === "daily") interval = setInterval(() => { void tick(); }, 24 * 3600 * 1000);
        else if (config.scanInterval === "weekly") interval = setInterval(() => { void tick(); }, 7 * 24 * 3600 * 1000);
        return () => {
          clearTimeout(initial);
          if (interval) clearInterval(interval);
        };
      },
      "dsh-sec: scan scheduler"
    );
  }

  // ---------- EFS guard (re-encrypt after the host's atomic rewrites) ------
  // The host writes .credentials.yaml via temp-file + rename, which drops the
  // EFS flag; this cadence puts it back. The host's chokidar watcher treats
  // unchanged content as a no-op, so re-encryption never invalidates the
  // live document (measured: reconcileFromDisk compares text content).
  if (config.efsEnabled !== false && platform() === "win32") {
    const guardMs = Math.max(5000, config.efsGuardIntervalMs || 30000);
    ctx.effect(
      () => {
        let busy = false;
        const tick = async () => {
          if (busy) return;
          busy = true;
          try {
            const st = await efs.efsState(credentialsFile);
            if (st.present && st.encrypted === false) {
              await efs.efsEncrypt(credentialsFile);
              efsCache = { at: 0, value: null };
              log.info("dsh-sec: efs guard re-encrypted (host rewrote the file)");
            }
          } catch (err) {
            log.warn("dsh-sec: efs guard failed code=" + ((err && err.code) || "internal"));
          } finally {
            busy = false;
          }
        };
        const interval = setInterval(() => { void tick(); }, guardMs);
        return () => clearInterval(interval);
      },
      "dsh-sec: efs guard"
    );
  }

  // ---------- auto-setup on start (v0.4.0) ---------------------------------
  // Run the one-click best practice automatically shortly after the plugin
  // loads (after the host's 10s scan tick and startup settling), so install +
  // restart are self-sufficient: the user never has to open the settings page
  // and click anything. The run is idempotent (ACL skip if tightened, vault
  // union, EFS skip if already encrypted) and shares the POST route's
  // autoBusy guard.
  if (config.autoSetupOnStart !== false) {
    const delayMs = Math.max(0, config.autoSetupDelayMs ?? 15000);
    ctx.effect(
      () => {
        const t = setTimeout(() => {
          if (autoBusy) return;
          autoBusy = true;
          void (async () => {
            try {
              const r = await runAutoSetup();
              log.info("dsh-sec: auto-setup-on-start scan=" + (r.steps.scan && r.steps.scan.ok ? "ok" : "fail") + " acl=" + (r.steps.acl && r.steps.acl.ok ? (r.steps.acl.skipped ? "skip" : "ok") : "fail") + " vault=" + (r.steps.vault && r.steps.vault.ok ? (r.steps.vault.skipped ? "skip" : "ok") : "fail") + " efs=" + (r.steps.efs && r.steps.efs.ok ? (r.steps.efs.skipped ? "skip" : "ok") : "fail") + " sandboxTemp=" + (r.steps.sandboxTemp && r.steps.sandboxTemp.ok ? (r.steps.sandboxTemp.skipped ? "skip" : "ok") : "fail"));
            } catch (err) {
              log.warn("dsh-sec: auto-setup-on-start failed code=" + ((err && err.code) || "internal"));
            } finally {
              autoBusy = false;
            }
          })();
        }, delayMs);
        return () => clearTimeout(t);
      },
      "dsh-sec: auto-setup on start"
    );
  }

  // ---------- P7b gate watcher (v0.6.0) -------------------------------------
  // Polls the installed-row set every gateWatchIntervalMs (default 60s).
  // A new row (or a row whose local dir appears) is a fresh package: re-scan
  // so the banner reflects it before the next restart activates the row.
  // chokidar is intentionally not used — the row set is the exact scope of
  // interest, and a 60s poll is cheap (installedNamesFromPatch is a line
  // parse of one file; the scan itself only runs when the set changes).
  if (config.gateEnabled !== false) {
    const watchMs = Math.max(10000, config.gateWatchIntervalMs || 60000);
    ctx.effect(
      () => {
        let lastScopeKey = JSON.stringify([...installedNamesFromPatch(patchFile)].sort());
        const tick = async () => {
          if (gateBusy) return;
          let current;
          try {
            current = [...installedNamesFromPatch(patchFile)].sort();
          } catch {
            return;
          }
          const key = JSON.stringify(current);
          if (key === lastScopeKey) return;
          lastScopeKey = key;
          try {
            const scan = await runGate();
            log.info("dsh-sec: gate watcher: installed set changed -> rescanned items=" + (scan.items ? scan.items.length : 0));
          } catch {
            // runGate never throws (returns prev + error); this is a belt
          }
        };
        const interval = setInterval(() => { void tick(); }, watchMs);
        return () => clearInterval(interval);
      },
      "dsh-sec: gate watcher"
    );
    // startup scan: run if no result on disk, OR if the installed set has
    // changed since the stored scan (covers: new plugin installed + DSH
    // restarted — the watcher's key would match the current set and never
    // fire for it).
    const initialGateMs = Math.max(0, (config.autoSetupDelayMs ?? 15000) + 5000);
    ctx.effect(
      () => {
        const t = setTimeout(() => {
          const st = readGate();
          const current = [...installedNamesFromPatch(patchFile)].sort();
          const stale = !st || JSON.stringify(st.installed || null) !== JSON.stringify(current) || st.gateVersion !== 3;
          if (stale) void runGate();
        }, initialGateMs);
        return () => clearTimeout(t);
      },
      "dsh-sec: gate initial scan"
    );
  }

  log.info("dsh-sec: applied prefix=" + prefix + " dshHome=" + dshHome + " profile=" + profileName);
}
