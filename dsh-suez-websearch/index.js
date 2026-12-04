/**
 * dsh-suez-websearch — register the SUEZ intranet SearXNG instance as the
 * DeepSeek Harness built-in `web_search` provider (the `ctx.web` seam).
 *
 * Zero bare imports by design. `@deepseek-ai/dsh-web` lives only in the dsh
 * installation and is NOT resolvable from a linked (workspace) plugin — pnpm
 * does not link it into the profile store (it is a missing peer even for the
 * reference `@anysearch/anysearch-dsh`). So this module uses only web-platform
 * globals (`fetch`, `URL`, `URLSearchParams`, `AbortController`) and throws
 * plain `Error`s carrying a `.code` field instead of the seam's `WebError`
 * class. The `web_search` tool consumer does not `instanceof`-check `WebError`
 * (it rethrows and reads `result.isError`), so plain errors are equivalent.
 * The seam is reached via the injected `ctx.web`, never by import.
 *
 * The provider id deliberately stays "searxng" (not the package name): it is
 * the stable seam between this plugin and any profile user-patch that pins
 * `searchProvider: searxng` on the `web` row. Renaming the package must not
 * rename the id.
 */

/** Provider id selected through `ctx.web` / the profile `web` row. */
export const PROVIDER_ID = "searxng";

/** Default intranet SearXNG endpoint (JSON format enabled). */
const DEFAULT_BASE_URL = "http://10.52.198.57:8080";
/** Per-search budget; the intranet instance is slow (≈10s) so this is generous. */
const DEFAULT_TIMEOUT_MS = 30000;

/** Cordis plugin name used in loader diagnostics. */
export const name = "dsh-suez-websearch";
/** Capability seam required to register a search provider. */
export const inject = ["web"];

/** Strip a trailing slash so `${base}/search` never produces a doubled slash. */
function trimBase(url) {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

/**
 * Build a plain routable error with a `WebError`-shaped `.code`/`.cause`.
 * A plain `Error` (not the seam's `WebError` class, which is not importable
 * here) is consumed identically by the `web_search` tool.
 */
function webError(message, code, cause) {
  const err = new Error(message);
  err.code = code;
  if (cause !== undefined) err.cause = cause;
  return err;
}

/** Wrap provider failures into a routable error; aborts map to `WEB_ABORTED`. */
function toWebError(error, aborted) {
  const message =
    error instanceof Error && error.message.length > 0
      ? error.message
      : `SearXNG search failed: ${String(error)}`;
  return webError(message, aborted ? "WEB_ABORTED" : "WEB_PROVIDER_ERROR", error);
}

/** Map one SearXNG `results[]` item to the provider-neutral web source. */
function mapSource(r) {
  if (!r || typeof r.url !== "string" || r.url.length === 0) return null;
  let http;
  try {
    http = /^https?:\/\//i.test(r.url);
  } catch {
    http = false;
  }
  if (!http) return null;
  const title = typeof r.title === "string" ? r.title.trim() : "";
  const content = typeof r.content === "string" ? r.content.trim() : "";
  const publishedAt =
    typeof r.publishedDate === "string" && r.publishedDate.length > 0
      ? r.publishedDate
      : undefined;
  return {
    url: r.url,
    ...(title.length > 0 ? { title } : {}),
    ...(content.length > 0 ? { snippet: content, summary: content } : {}),
    ...(publishedAt !== undefined ? { publishedAt } : {}),
  };
}

/** SearXNG implementation of the `ctx.web` search provider. */
class SearxngProvider {
  id = PROVIDER_ID;
  title = "SearXNG (内网)";
  description = { en: "Intranet SearXNG metasearch", zh: "公司内网 SearXNG 元搜索" };
  #base;
  #timeoutMs;

  constructor(base, timeoutMs) {
    this.#base = base;
    this.#timeoutMs = timeoutMs;
  }

  /** Structurally available (no API key required). Live reachability is reported at search time. */
  available() {
    return this.#base !== undefined && this.#base.length > 0;
  }

  async search(request, signal) {
    const query = request && typeof request.query === "string" ? request.query : "";
    if (query.length === 0) {
      throw webError("SearXNG search requires a non-empty query", "WEB_PROVIDER_ERROR");
    }
    const base = this.#base;
    const params = new URLSearchParams({ q: query, format: "json" });
    const url = `${base}/search?${params.toString()}`;
    const timeoutMs = this.#timeoutMs;

    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort(signal.reason);
    if (signal && typeof signal.addEventListener === "function") {
      if (signal.aborted) {
        ctrl.abort(signal.reason);
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const snippet = body.length > 200 ? `${body.slice(0, 200)}…` : body;
        throw webError(
          `SearXNG returned HTTP ${res.status}${snippet ? `: ${snippet}` : ""}`,
          "WEB_PROVIDER_ERROR"
        );
      }
      const data = await res.json();
      if (!data || !Array.isArray(data.results)) {
        throw webError(
          "SearXNG response did not include a `results` array (is JSON format enabled?)",
          "WEB_PROVIDER_ERROR"
        );
      }
      const sources = data.results.map(mapSource).filter(Boolean);
      return { sources, truncated: false };
    } catch (error) {
      const aborted =
        (signal && signal.aborted) ||
        (ctrl.signal && ctrl.signal.aborted) ||
        (error && error.name === "AbortError");
      throw toWebError(error, aborted);
    } finally {
      clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === "function") {
        signal.removeEventListener("abort", onAbort);
      }
    }
  }
}

/**
 * Resolve the base URL at mount time. Precedence:
 *   1. explicit `config.baseUrl` (when a valid http(s) URL),
 *   2. the `SEARXNG_BASE_URL` environment variable (when a valid http(s) URL)
 *      — lets colleagues with a different SearXNG instance point DSH at it
 *      without editing any file,
 *   3. the company intranet default (zero configuration for the usual case).
 */
function validBase(value) {
  if (typeof value !== "string") return undefined;
  const t = value.trim();
  if (t.length === 0) return undefined;
  try {
    const p = new URL(t);
    if (p.protocol === "http:" || p.protocol === "https:") return trimBase(t);
  } catch {
    /* not a URL */
  }
  return undefined;
}

/**
 * Register the SearXNG search provider with the `ctx.web` seam.
 * `config` arrives as the row's plain object (no schema is declared); values
 * are validated defensively so a hand-edited row cannot crash activation.
 */
export function apply(ctx, config) {
  const base =
    validBase(config && config.baseUrl) ??
    validBase(typeof process !== "undefined" ? process.env.SEARXNG_BASE_URL : undefined) ??
    DEFAULT_BASE_URL;
  const timeoutMs =
    config && typeof config.timeoutMs === "number" && Number.isSafeInteger(config.timeoutMs)
      ? config.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  if (timeoutMs < 1) timeoutMs = DEFAULT_TIMEOUT_MS;

  if (!ctx || typeof ctx.web?.registerSearchProvider !== "function") {
    const message =
      "dsh-suez-websearch: ctx.web registerSearchProvider is unavailable; not registering.";
    ctx?.logger?.warn?.(message);
    throw new Error(message);
  }

  ctx.web.registerSearchProvider(new SearxngProvider(trimBase(base), timeoutMs));
}
