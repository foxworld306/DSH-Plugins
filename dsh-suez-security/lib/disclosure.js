/**
 * P5 — outbound data-flow disclosure (settings-page data source).
 *
 * Builds a structured, READ-ONLY picture of "what can leave this machine"
 * from the profile composition (cordis.patch.yml) plus a curated table of
 * DSH's built-in channels. Two classes of switches are strictly separated:
 *   - host-owned (宿主直控): session-log-deepseek / otel etc. The plugin
 *     can only SHOW their current state, never change them.
 *   - plugin-owned (插件自有): e.g. the scanner itself.
 * Mixing the two in one UI would be dishonest; the response carries an
 * explicit `controlledBy` per row.
 *
 * No secret is ever returned: apiKeyEnv names yes, resolved values no.
 * The anonymous user id is shown masked (first 4 + last 4).
 */
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/**
 * @param {object} deps
 * @param {string} deps.profileDir  e.g. $DSH_HOME/profiles/web
 * @param {string} deps.dshHome
 * @param {string} deps.installRoot DSH package root (for reading plugin manifests of third-party rows)
 */
export function makeDisclosure(deps) {
  let yamlMod = null;
  try {
    yamlMod = require("yaml");
  } catch {
    yamlMod = null;
  }

  /** Parse the profile patch (array of {id?, name?, insert?, ...} entries). */
  function readProfilePatch() {
    const file = join(deps.profileDir, "cordis.patch.yml");
    if (!existsSync(file)) return { file: null, entries: [] };
    const doc = yamlMod ? yamlMod.parse(readFileSync(file, "utf8")) : null;
    if (Array.isArray(doc)) return { file, entries: doc };
    if (doc && Array.isArray(doc.rows)) return { file, entries: doc.rows };
    return { file, entries: [] };
  }

  /** Collect llm-pi-ai providers + active model route from the patch. */
  function modelRoutes() {
    const { entries } = readProfilePatch();
    const providers = new Map();
    let activeModel = null;
    let searchProvider = null;
    let fetchProvider = null;
    for (const row of entries) {
      if (!row || typeof row !== "object") continue;
      if (row.id === "llm-pi-ai" && row.config && row.config.providers) {
        for (const [name, p] of Object.entries(row.config.providers)) {
          providers.set(name, {
            name,
            baseURL: typeof p.baseURL === "string" ? p.baseURL : null,
            apiKeyEnv: typeof p.apiKeyEnv === "string" ? p.apiKeyEnv : null,
            api: typeof p.api === "string" ? p.api : null,
            allowInsecureHttp: p.allowInsecureHttp === true,
          });
        }
      }
      if (row.id === "agent-default-model" && row.config) {
        activeModel = { provider: row.config.provider || null, model: row.config.model || null };
      }
      if (row.id === "web" && row.config) {
        searchProvider = row.config.searchProvider ? { provider: row.config.searchProvider, config: plain(row.config.searchProvider) } : null;
        fetchProvider = row.config.fetchProvider ? { provider: row.config.fetchProvider } : null;
      }
    }
    return { providers: [...providers.values()], activeModel, searchProvider, fetchProvider };
  }

  /** Third-party plugin rows the profile INSERTS (not built-in ids). */
  function thirdPartyPlugins() {
    const { entries } = readProfilePatch();
    const out = [];
    for (const row of entries) {
      if (!row || typeof row !== "object" || !row.insert) continue;
      const ins = Array.isArray(row.insert) ? row.insert : [row.insert];
      for (const it of ins) {
        if (!it || typeof it !== "object") continue;
        const id = it.id || row.id || "?";
        const name = it.name || null;
        // try to read the installed package manifest for the plugin's own
        // declared channels (dsh.client / inject) — best effort
        let manifest = null;
        if (name) {
          // link installs resolve import.meta.url to the workspace, so the
          // profile's own node_modules is the most likely real location; the
          // passed installRoot (and its parent) are best-effort fallbacks.
          const cand = [
            join(deps.profileDir, "node_modules", name),
            join(deps.installRoot, name),
            join(dirname(deps.installRoot), name),
          ];
          for (const c of cand) {
            const pj = join(c, "package.json");
            if (existsSync(pj)) {
              try {
                const j = JSON.parse(readFileSync(pj, "utf8"));
                manifest = { version: j.version || null, client: j.dsh && j.dsh.client ? j.dsh.client : null, files: Array.isArray(j.files) ? j.files.length : null };
              } catch { /* best effort */ }
              break;
            }
          }
        }
        out.push({ id, name, inject: it.inject || null, configKeys: it.config && typeof it.config === "object" ? Object.keys(it.config).length : 0, manifest });
      }
    }
    return out;
  }

  function plain(v) {
    if (v === null || typeof v !== "object") return v;
    const o = {};
    for (const [k, val] of Object.entries(v)) {
      if (["apiKey", "token", "password", "secret"].includes(k)) continue;
      o[k] = val;
    }
    return o;
  }

  /** Masked anonymous user id (first 4 + last 4 of the uuid). */
  function anonymousId() {
    const f = join(deps.dshHome, ".anonymous-user-id");
    if (!existsSync(f)) return { present: false, masked: null };
    const v = readFileSync(f, "utf8").trim();
    if (!v) return { present: false, masked: null };
    const short = v.replace(/-/g, "");
    return { present: true, masked: short.slice(0, 4) + "……" + short.slice(-4), len: short.length };
  }

  /** Curated built-in channel table (host-owned switches the plugin can only show). */
  const BUILTIN_CHANNELS = [
    {
      id: "session-log-deepseek",
      controlledBy: "host",
      summary: "会话日志上报：DSH 的会话前缀上传通道，默认开启；仅当会话走 DeepSeek 官方路由时生效。",
      state: () => ({ note: "当前活动路由非 DeepSeek 时处于休眠（机制存在、默认开）" }),
    },
    {
      id: "otel-telemetry",
      controlledBy: "host",
      summary: "OTel 遥测：Resource 携带 user.id（匿名 id 文件）。",
      state: () => ({ note: "匿名 id 删除后重置" }),
    },
  ];

  /**
   * Full disclosure payload for GET /disclosure.
   */
  function report() {
    const routes = modelRoutes();
    const third = thirdPartyPlugins();
    const anon = anonymousId();
    // which providers could actually be "live" given the active route
    const activeName = routes.activeModel ? String(routes.activeModel.provider) : null;
    const providerRows = routes.providers.map((p) => ({
      ...p,
      active: activeName !== null && (p.name === activeName || String(activeName).includes(p.name)),
    }));
    return {
      generatedAt: new Date().toISOString(),
      modelRoutes: {
        active: routes.activeModel,
        providers: providerRows,
        note: "apiKeyEnv 为环境变量/凭据引用名；本接口永不返回其值。",
      },
      web: {
        search: routes.searchProvider ? { provider: routes.searchProvider.provider, config: routes.searchProvider.config } : null,
        fetch: routes.fetchProvider,
      },
      builtIn: BUILTIN_CHANNELS.map((c) => ({ ...c, state: c.state() })),
      thirdParty: third,
      anonymousId: anon,
      pluginOwned: [
        { id: "scanner", controlledBy: "plugin", summary: "本地敏感数据扫描（P3）：只读本地文件，无出机行为。" },
        { id: "vault", controlledBy: "plugin", summary: "DPAPI 凭据库（P11）：仅本机 PowerShell 子进程，无出机行为。" },
        { id: "acl", controlledBy: "plugin", summary: "ACL 收紧（P11a）：本机 Win32 安全描述符，无出机行为。" },
      ],
    };
  }

  return { report };
}
