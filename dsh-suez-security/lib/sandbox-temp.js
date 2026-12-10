/**
 * P12 sandbox-temp guard (v0.13.0) — keeps the Windows sandbox's private
 * temp directory alive and out of reach of external cleaners.
 *
 * Background (measured incident, 2026-12-08, user AEC192):
 *   @deepseek-ai/dsh-sandbox-local materializes one private temp dir per
 *   session/workspace — mkdtempSync(join(os.tmpdir(), "dsh-")) under the
 *   system Temp — and caches {dir, writeSid, grant} for the provider's whole
 *   lifetime WITHOUT re-checking existence (dsh-sandbox-local/src/index.ts
 *   :464-466). When an external cleaner (temp-cleanup tool, Windows storage
 *   sense, AV) deleted that directory, every subsequent constrained command
 *   failed closed: the runner's requireDirectory("--temp") exits 127, and
 *   the model escalated to danger-full-access on every following command.
 *
 * Two defenses (both process-local, zero user action, no system settings):
 *   1. relayoutTempRoot — points THIS process's TMP/TEMP at
 *      <dataDir>/sandbox-temp before any sandbox command runs. Node's
 *      os.tmpdir() re-reads the env on every call (no boot cache —
 *      measured), so every provider mkdtemp lands in the new root; runner
 *      child processes inherit the modified env; Win32 GetTempPathW (which
 *      the ACL package uses for its per-path lock dir) reads the same
 *      variables — the whole chain follows the relocation. Cleaners that
 *      sweep %TEMP% no longer see the sandbox dirs.
 *   2. makeSandboxTempGuard — a poller that watches the temp root for
 *      dsh-XXXXXX directories. When one disappears between ticks it is
 *      recreated under the SAME name and its ACLs are replayed through
 *      @deepseek-ai/dsh-sandbox-windows-acl's AclWriteGrant (capability-SID
 *      write ACE + world ambient-delete deny + Low no-write-up mandatory
 *      label — bit-identical to the original materialization, because the
 *      temp write SID is a deterministic sha256 of the directory path,
 *      workspace-sid.ts:49-53). The provider keeps its cached {dir,
 *      writeSid, grant}; the runner only requires the directory to exist —
 *      so the next command simply works and the user sees no interruption.
 *
 * Honest limits (surfaced in the UI):
 *   - A command racing the 5 s poll window between the delete and the
 *     rebuild fails once (the model retries).
 *   - File CONTENT already deleted is gone — the guard restores the
 *     directory + permissions, equivalent to the upstream self-heal.
 *   - A cleaner that deletes on a cadence faster than the poll cannot be
 *     out-raced; the relocation (defense 1) is the durable fix.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * A sandbox private-temp dir is "dsh-" + exactly six [A-Za-z0-9] chars —
 * the mkdtemp random suffix length. This filter excludes the ACL package's
 * own dsh-acl-locks dir and dsh-acl-skill-* dirs (longer / contain dashes).
 */
export const SANDBOX_TEMP_NAME_RE = /^dsh-[A-Za-z0-9]{6}$/;
export const isSandboxTempName = (name) => typeof name === "string" && SANDBOX_TEMP_NAME_RE.test(name);

/** Default guard poll cadence (ms). */
export const DEFAULT_GUARD_INTERVAL_MS = 5000;
/** dsh-* dirs older than this are treated as leftovers of crashed providers. */
export const STALE_DIR_AGE_DAYS = 7;
/** Sub-directory of the plugin data dir that becomes the sandbox temp root. */
export const SANDBOX_TEMP_DIR = "sandbox-temp";

const noopLog = { info: () => {}, warn: () => {}, error: () => {} };

/** @returns {string} the relocated temp root for a plugin data dir. */
export const sandboxTempRoot = (dataDir) => join(dataDir, SANDBOX_TEMP_DIR);

/**
 * Remove top-level dsh-XXXXXX dirs in `dir` whose mtime is older than
 * maxAgeDays. Never touches dsh-acl-locks / dsh-acl-skill-* (name filter),
 * anything not a directory, or fresh dirs. Best-effort: unreadable roots
 * yield 0, a failed individual removal is skipped.
 * @returns {number} number of dirs removed
 */
export function cleanupStaleDirs(dir, { maxAgeDays = STALE_DIR_AGE_DAYS, now = Date.now() } = {}) {
  if (!dir || !existsSync(dir)) return 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const cutoff = now - maxAgeDays * 24 * 3600 * 1000;
  let cleaned = 0;
  for (const e of entries) {
    if (!e.isDirectory() || !isSandboxTempName(e.name)) continue;
    const p = join(dir, e.name);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.mtimeMs >= cutoff) continue;
    try {
      rmSync(p, { recursive: true, force: true });
      cleaned++;
    } catch {
      /* leave it — a busy dir is not worth an error */
    }
  }
  return cleaned;
}

/**
 * Point one env object's TMP/TEMP at <dataDir>/sandbox-temp (created), then
 * clean stale dsh-* dirs from both the previous root and the new root.
 * Idempotent: re-running when the env already points at the root returns
 * relocated:false and only cleans.
 *
 * Safe at process boot: the sandbox provider is in-process and only
 * materializes temp dirs AFTER apply() returns, so no live provider dir
 * exists in the previous root at relocation time — everything found there
 * belongs to dead processes (or other software), and only >7-day-old dirs
 * are removed.
 *
 * @param {{dataDir: string, env?: NodeJS.ProcessEnv, log?: object}} deps
 * @returns {{relocated: boolean, root: string, cleaned: number, previousRoot: string|null}}
 */
export function relayoutTempRoot({ dataDir, env = process.env, log = noopLog } = {}) {
  if (!dataDir) throw new Error("relayoutTempRoot: dataDir is required");
  const root = sandboxTempRoot(dataDir);
  mkdirSync(root, { recursive: true });
  const previousRoot = env.TMP || env.TEMP || null;
  let relocated = false;
  if (env.TMP !== root || env.TEMP !== root) {
    env.TMP = root;
    env.TEMP = root;
    relocated = true;
  }
  let cleaned = 0;
  // stale leftovers in the NEW root (crashed providers skip their dispose)
  cleaned += cleanupStaleDirs(root);
  // one-time sweep of the PREVIOUS root; the next boot finds it already
  // empty of dsh-* and the work degrades to a no-op
  if (previousRoot && previousRoot !== root && existsSync(previousRoot)) {
    cleaned += cleanupStaleDirs(previousRoot);
  }
  if (cleaned > 0) log.info("dsh-sec: sandbox-temp: cleaned " + cleaned + " stale dir(s)");
  return { relocated, root, cleaned, previousRoot };
}

/**
 * Watch one temp root and rebuild sandbox temp dirs that an external
 * process deleted, replaying their ACLs.
 *
 * The first tick only establishes a baseline (records what exists, never
 * rebuilds) so a restart never "restores" dirs that were never seen.
 * After that, every dir present in the last baseline but missing now is
 * recreated under the same name; if the ACL replay fails the half-built dir
 * is rolled back so the next tick retries (a present-but-ACE-less dir would
 * turn the runner's clean "missing" failure into a confusing access error).
 *
 * @param {{
 *   root: string,
 *   log?: object,
 *   intervalMs?: number,          // 0/null = no timer (call tick() manually)
 *   grantFactory?: (dir: string) => Promise<{sid: string, add?: Function, paths?: string[]}>,
 * }} deps
 *   grantFactory default = the real @deepseek-ai/dsh-sandbox-windows-acl
 *   AclWriteGrant (create(tempWriteSid(dir)) + add(dir)) — bit-identical
 *   ACEs. The returned grant is intentionally NOT disposed: its ACEs must
 *   stay on the rebuilt directory; the provider disposes only the grant
 *   object it cached itself.
 */
export function makeSandboxTempGuard({
  root,
  log = noopLog,
  intervalMs = DEFAULT_GUARD_INTERVAL_MS,
  grantFactory = null,
} = {}) {
  if (!root) throw new Error("makeSandboxTempGuard: root is required");

  let aclPkg = null;
  const loadAcl = async () => {
    if (aclPkg === null) aclPkg = await import("@deepseek-ai/dsh-sandbox-windows-acl");
    return aclPkg;
  };
  const realGrantFactory = async (dir) => {
    const m = await loadAcl();
    const sid = m.tempWriteSid(dir);
    const grant = m.AclWriteGrant.create(sid);
    grant.add(dir);
    return { sid, dir, paths: [...grant.paths], grant };
  };
  const factory = grantFactory || realGrantFactory;

  /** null = baseline not yet established. */
  let baseline = null;
  let lastTickAt = null;
  let lastRestoredAt = null;
  let lastError = null;
  /** dir -> {sid, at} — every dir this guard rebuilt (in memory). */
  const restored = new Map();

  const observed = () => {
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries.filter((e) => e.isDirectory() && isSandboxTempName(e.name)).map((e) => join(root, e.name));
  };

  const tick = async () => {
    try {
      if (baseline === null) {
        baseline = observed();
        lastTickAt = new Date().toISOString();
        return;
      }
      const current = observed();
      const nowSet = new Set(current);
      const rebuiltThisTick = [];
      for (const dir of baseline) {
        if (nowSet.has(dir)) continue;
        try {
          mkdirSync(dir, { recursive: true });
          let g;
          try {
            g = await factory(dir);
          } catch (err) {
            // roll the half-built dir back: keep the state "missing" so the
            // next tick retries, instead of a present dir without ACEs
            try {
              rmSync(dir, { recursive: true, force: true });
            } catch {
              /* best effort */
            }
            throw err;
          }
          const at = new Date().toISOString();
          restored.set(dir, { sid: g.sid, at });
          lastRestoredAt = at;
          rebuiltThisTick.push(dir);
          log.info("dsh-sec: sandbox-temp guard restored dir=" + dir + " sid=" + g.sid);
        } catch (err) {
          lastError = (err && err.code) || String(err.message || err).slice(0, 160);
          log.warn("dsh-sec: sandbox-temp guard restore failed dir=" + dir + " code=" + lastError);
          // keep the failed dir in the baseline so the NEXT tick retries it
          rebuiltThisTick.push(dir);
        }
      }
      baseline = [...current, ...rebuiltThisTick];
      lastTickAt = new Date().toISOString();
    } catch (err) {
      lastError = (err && err.code) || String(err.message || err).slice(0, 160);
      log.warn("dsh-sec: sandbox-temp guard tick failed code=" + lastError);
    }
  };

  const state = () => ({
    root,
    intervalMs,
    observed: baseline === null ? [] : baseline,
    restored: [...restored.entries()].map(([dir, v]) => ({ dir, sid: v.sid, at: v.at })),
    lastTickAt,
    lastRestoredAt,
    lastError,
  });

  let timer = null;
  const start = () => {
    if (timer === null && intervalMs && intervalMs > 0) {
      timer = setInterval(() => {
        void tick();
      }, intervalMs);
    }
  };
  const stop = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  return { tick, start, stop, state };
}
