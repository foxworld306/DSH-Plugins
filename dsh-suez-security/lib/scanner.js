/**
 * P3 — stateful scanner orchestrator.
 *
 * lib/scan.js holds the pure primitives (patterns, masking, frame reading);
 * this module adds:
 *   - INCREMENTAL runs via (mtimeMs, size) fingerprints: unchanged files
 *     keep their previous finding row, changed/removed files are rescanned
 *     or dropped.
 *   - persistence: results → <dataDir>/scan-results.json, fingerprints →
 *     <dataDir>/scan-state.json (both in $HOME/.dsh-security, never in the
 *     OneDrive-synced workspace).
 *   - the context endpoint (±3 lines around a match line, re-masked).
 *
 * Output discipline is inherited from scan.js: no raw secret value >=8 chars
 * ever lands in the results file or a response.
 */
import { existsSync, readFileSync, writeFileSync, renameSync, readdirSync, statSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { scanText, listTargets, readFrame, contextLines, CATEGORY_ORDER } from "./scan.js";

/** @typedef {{rel: string, kind: string, size: number, mtimeMs: number}} FileEntry */

function loadJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function saveJsonAtomic(file, value) {
  const tmp = file + ".tmp";
  writeFileSync(tmp, JSON.stringify(value, null, 1));
  renameSync(tmp, file);
}

/**
 * @param {object} deps
 * @param {string} deps.dshHome
 * @param {string} deps.dataDir
 * @param {number} deps.maxBytes
 * @param {{info: Function, warn: Function}} deps.log
 */
export function makeScanner(deps) {
  mkdirSync(deps.dataDir, { recursive: true });
  const resultsFile = join(deps.dataDir, "scan-results.json");
  const stateFile = join(deps.dataDir, "scan-state.json");

  const fingerprint = (abs) => {
    try {
      const st = statSync(abs);
      return { mtimeMs: st.mtimeMs, size: st.size };
    } catch {
      return null;
    }
  };

  /**
   * Scan one target file; returns its results row.
   * @param {{rel: string, abs: string, kind: string}} t
   * @returns {Promise<object>}
   */
  async function processFile(t) {
    const fp = fingerprint(t.abs);
    const row = { rel: t.rel, kind: t.kind, file: !!fp, fingerprint: fp };
    if (!fp) {
      row.status = "gone";
      row.findings = [];
      return row;
    }
    row.size = fp.size;
    const r = await readFrame(t.abs, deps.maxBytes);
    if (r.skipped) {
      row.status = "skipped";
      row.skipReason = r.skipped;
      row.findings = [];
      return row;
    }
    row.status = "ok";
    const started = Date.now();
    const findings = scanText(r.text);
    row.ms = Date.now() - started;
    row.findings = findings;
    row.hits = findings.reduce((n, f) => n + f.count, 0);
    return row;
  }

  /**
   * Full scan (rescans everything, resets fingerprints).
   * @returns {Promise<{summary: object}>}
   */
  async function runFull() {
    const targets = listTargets(deps.dshHome);
    const prev = loadJson(resultsFile) || { files: {} };
    /** @type {Record<string, object>} */
    const files = {};
    let skipped = 0;
    for (const t of targets) {
      const row = await processFile(t);
      files[t.rel] = row;
      if (row.status === "skipped") skipped += 1;
    }
    const scanned = targets.length - skipped;
    const totals = aggregate(files);
    const payload = {
      version: 1,
      full: true,
      generatedAt: new Date().toISOString(),
      totals,
      files,
    };
    saveJsonAtomic(resultsFile, payload);
    saveJsonAtomic(stateFile, { at: payload.generatedAt, full: true });
    return { summary: { files: targets.length, scanned, skipped, ...totals, generatedAt: payload.generatedAt } };
  }

  /**
   * Incremental scan: only (re)scan files whose (mtimeMs,size) changed or
   * that are new; drop rows for files that vanished.
   * @returns {Promise<{summary: object}>}
   */
  async function runIncremental() {
    const targets = listTargets(deps.dshHome);
    const prevPayload = loadJson(resultsFile);
    /** @type {Record<string, object>} */
    const files = prevPayload && prevPayload.files ? { ...prevPayload.files } : {};
    let rescanned = 0;
    let skipped = 0;
    for (const t of targets) {
      const fp = fingerprint(t.abs);
      const prevRow = files[t.rel];
      const unchanged = fp && prevRow && prevRow.status === "ok" && prevRow.fingerprint && prevRow.fingerprint.mtimeMs === fp.mtimeMs && prevRow.fingerprint.size === fp.size;
      if (unchanged) {
        continue;
      }
      const row = await processFile(t);
      files[t.rel] = row;
      rescanned += 1;
      if (row.status === "skipped") skipped += 1;
    }
    // drop vanished files
    for (const rel of Object.keys(files)) {
      if (!targets.some((t) => t.rel === rel)) delete files[rel];
    }
    const totals = aggregate(files);
    const payload = {
      version: 1,
      full: false,
      generatedAt: new Date().toISOString(),
      totals,
      files,
    };
    saveJsonAtomic(resultsFile, payload);
    saveJsonAtomic(stateFile, { at: payload.generatedAt, full: false });
    return {
      summary: { files: targets.length, rescanned, skipped, ...totals, generatedAt: payload.generatedAt, incremental: true },
    };
  }

  function aggregate(files) {
    const byCategory = {};
    let hits = 0;
    let filesWithHits = 0;
    for (const rel of Object.keys(files)) {
      const row = files[rel];
      const rowHits = row.hits || 0;
      if (rowHits > 0) filesWithHits += 1;
      hits += rowHits;
      for (const f of row.findings || []) {
        byCategory[f.category] = (byCategory[f.category] || 0) + f.count;
      }
    }
    const categories = CATEGORY_ORDER.map((c) => ({ category: c, count: byCategory[c] || 0 })).filter((c) => c.count > 0);
    return { hits, filesWithHits, categories };
  }

  /** Results payload (GET /scan), or null if no scan has run. */
  function results() {
    return loadJson(resultsFile);
  }

  /** Last-run marker (GET /state). */
  function lastScan() {
    const st = loadJson(stateFile);
    const res = loadJson(resultsFile);
    return {
      at: st ? st.at : null,
      full: st ? st.full : null,
      generatedAt: res ? res.generatedAt : null,
      totals: res ? res.totals : null,
    };
  }

  /**
   * Context around a match line for one result file (±3 lines, re-masked).
   * @param {string} rel result key
   * @param {number} line 1-based line number
   * @returns {Promise<{rel: string, line: number, lines: string[]}>}
   */
  async function context(rel, line) {
    const abs = join(deps.dshHome, ...rel.split("/"));
    if (!abs.startsWith(deps.dshHome)) {
      const err = new Error("path escapes dshHome");
      err.code = "bad-request";
      throw err;
    }
    if (!existsSync(abs)) {
      const err = new Error("file no longer exists");
      err.code = "not-found";
      throw err;
    }
    const r = await readFrame(abs, deps.maxBytes);
    if (r.skipped) {
      const err = new Error("file cannot be read for context: " + r.skipped);
      err.code = "conflict";
      throw err;
    }
    const textLines = r.text.split("\n").length;
    if (line > textLines) {
      const err = new Error("line out of range (file has " + textLines + " lines)");
      err.code = "bad-request";
      throw err;
    }
    return { rel, line, lines: contextLines(r.text, line - 1) };
  }

  return { runFull, runIncremental, results, lastScan, context, resultsFile };
}

export { CATEGORY_ORDER };
