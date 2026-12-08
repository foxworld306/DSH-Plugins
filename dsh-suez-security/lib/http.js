/**
 * Shared same-origin route helpers (modeled on dsh-kb-query lib patterns):
 * trust fence gate, JSON responses (no-store), bounded POST body, coded 5xx.
 */
import { isTrustedApiRequest } from "./fence.js";

const MAX_BODY_BYTES = 64 * 1024;

/**
 * @param {{log: {warn: Function, info: Function}, trustedHosts: string[]}} deps
 */
export function makeHttp({ log, trustedHosts }) {
  /**
   * Trust fence gate (403 on refuse). The host SSO gate, when mounted, wraps
   * these handlers too — this fence is the SECOND layer for cross-site /
   * cross-origin requests that somehow pass authentication.
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   * @returns {boolean} false = already answered 403
   */
  const passFence = (req, res) => {
    if (isTrustedApiRequest(req, trustedHosts)) return true;
    log.warn("dsh-sec: fence refused host=" + (req.headers.host ?? "?") + " from=" + (req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : "?"));
    sendJson(res, 403, { error: "forbidden" });
    return false;
  };

  /** @param {import("node:http").ServerResponse} res @param {number} code @param {object} body */
  const sendJson = (res, code, body) => {
    res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  /**
   * Read and JSON-parse one POST body (64 KiB cap).
   * @param {import("node:http").IncomingMessage} req
   * @returns {Promise<object | null>} null = bad-request
   */
  const readJsonBody = (req) =>
    new Promise((resolve) => {
      let data = "";
      let overflow = false;
      req.on("data", (chunk) => {
        data += chunk;
        if (data.length > MAX_BODY_BYTES) {
          overflow = true;
          req.removeAllListeners("data");
          resolve(null);
          return;
        }
      });
      req.on("end", () => {
        if (overflow) return resolve(null);
        try {
          const body = JSON.parse(data);
          resolve(body !== null && typeof body === "object" && !Array.isArray(body) ? body : null);
        } catch {
          resolve(null);
        }
      });
      req.on("error", () => resolve(null));
    });

  /** @param {import("node:http").ServerResponse} res */
  const badRequest = (res) => sendJson(res, 400, { error: "bad-request" });

  /** @param {import("node:http").ServerResponse} res */
  const methodNot = (res) => sendJson(res, 405, { error: "method-not-allowed" });

  /**
   * Uniform error answer: coded errors pass their code through; unknown
   * errors become "internal" (the message is logged, never sent — messages
   * may embed paths the fence should not leak to arbitrary callers).
   * @param {unknown} err @param {import("node:http").ServerResponse} res @param {string} phase
   */
  const answerError = (err, res, phase) => {
    const code =
      err !== null && typeof err === "object" && typeof err.code === "string" && err.code !== ""
        ? err.code
        : "internal";
    log.warn("dsh-sec: " + phase + " failed code=" + code + " " + (err && err.message ? String(err.message).slice(0, 200) : ""));
    const status = code === "not-found" ? 404 : code === "conflict" ? 409 : code === "bad-request" ? 400 : 503;
    sendJson(res, status, { error: code });
  };

  return { passFence, sendJson, readJsonBody, badRequest, methodNot, answerError };
}
