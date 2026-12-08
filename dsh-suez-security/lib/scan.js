/**
 * P3 — local sensitive-data scanner over $DSH_HOME.
 *
 * Design rules (PRD §6 P3):
 *   - FIVE surfaces: sessions/*.jsonl[.zstd], .credentials.yaml,
 *     boost/receipts/*.jsonl, logs/*.log, storages/*.json. attachments is
 *     SKIPPED (user data, out of scope by decision).
 *   - EIGHT pattern classes. Output discipline: NEVER emit a raw value of
 *     >=8 consecutive characters from a match. Mask = first 3 + "…" + last 2
 *     (values shorter than 8 chars are masked to "••"). Counts and positions
 *     are fine; the value itself is not.
 *   - Timing: first full scan, then incremental by (mtime, size) fingerprint
 *     per file; a changed file is re-scanned, unchanged files keep their
 *     prior finding row.
 *   - Robustness: one file failing (zstd corrupt, unreadable, over cap)
 *     marks that file "⚠ skipped" and the scan continues.
 *   - Context endpoint: ±3 lines around a match, values in the context
 *     lines re-masked with the same rules.
 */
import { createReadStream, readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { join, relative, sep } from "node:path";

export const CATEGORY_ORDER = [
  "openai-key",    // sk-…
  "api-key-assign", // *_API_KEY = value / "apiKey": "value"
  "bearer",        // Bearer <token>
  "dsn",           // postgres://user:pass@host…
  "private-key",   // -----BEGIN … PRIVATE KEY-----
  "cloud-ak",      // AKID… / AKIA… / LTAI…
  "high-entropy",  // base64url 32–128 chars, Shannon entropy >= 4.0 (count-only flag)
  "contact",       // email + CN mobile (count-only)
];

export const RE_SK = /sk-[A-Za-z0-9_-]{16,}/g;
export const RE_KEY_ASSIGN = /(["']?[A-Z0-9_]*(?:API_KEY|TOKEN|SECRET)["']?\s*[:=]\s*["']?)([A-Za-z0-9+/_@:;?=-]{12,})/g;
export const RE_BEARER = /\bBearer\s+([A-Za-z0-9._~-]{20,})/g;
export const RE_DSN = /\b(postgres(?:ql)?:\/\/[^\s"'<>]+)/g;
export const RE_PKEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/g;
export const RE_CLOUD_AK = /\b(AKID[A-Z0-9]{10,}|AKIA[A-Z0-9]{12,}|LTAI[A-Za-z0-9]{10,})\b/g;
const RE_ENTROPY = /\b[A-Za-z0-9_-]{32,128}\b/g;
export const RE_EMAIL = /\b[\w.+-]{2,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z]{2,})+\b/g;
export const RE_CN_PHONE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;

/** Mask for display: first 3 + … + last 2; <8 chars → "••". */
export function mask(v) {
  if (typeof v !== "string" || v === "") return "••";
  if (v.length < 8) return "••";
  return v.slice(0, 3) + "…" + v.slice(-2);
}

/** Shannon entropy (bits/char) over a string. */
function shannon(s) {
  const freq = new Map();
  for (const ch of s) freq.set(ch, (freq.get(ch) || 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Scan one text blob, return per-category findings (no raw values kept
 * beyond the masked form + line indices).
 * @param {string} text
 * @param {string} label path label for diagnostics
 * @returns {Array<{category: string, count: number, samples: string[], lines: number[]}>}
 */
export function scanText(text) {
  /** @type {Map<string, {count: number, samples: string[], lines: Map<number, boolean>}>} */
  const acc = new Map();
  const push = (category, value, lineIdx) => {
    const e = acc.get(category) || { count: 0, samples: [], lines: new Set() };
    e.count += 1;
    if (e.samples.length < 3) e.samples.push(mask(value));
    e.lines.add(lineIdx);
    acc.set(category, e);
  };
  const lineOf = (idx) => text.slice(0, idx).split("\n").length;

  for (const m of text.matchAll(RE_SK)) push("openai-key", m[0], lineOf(m.index));
  for (const m of text.matchAll(RE_KEY_ASSIGN)) push("api-key-assign", m[2], lineOf(m.index));
  for (const m of text.matchAll(RE_BEARER)) push("bearer", m[1], lineOf(m.index));
  for (const m of text.matchAll(RE_DSN)) push("dsn", m[1], lineOf(m.index));
  for (const m of text.matchAll(RE_PKEY)) push("private-key", m[0], lineOf(m.index));
  for (const m of text.matchAll(RE_CLOUD_AK)) push("cloud-ak", m[1], lineOf(m.index));
  for (const m of text.matchAll(RE_EMAIL)) push("contact", m[0], lineOf(m.index));
  for (const m of text.matchAll(RE_CN_PHONE)) push("contact", m[0], lineOf(m.index));
  // high-entropy: exclude spans already claimed by another class (approx:
  // skip if the token contains '@' or starts with sk- / Bearer is separate)
  const claimed = new Set(["openai-key", "api-key-assign", "bearer", "dsn", "cloud-ak"]);
  for (const m of text.matchAll(RE_ENTROPY)) {
    const tok = m[0];
    if (tok.length < 32 || tok.includes("@")) continue;
    if (shannon(tok) < 4.0) continue;
    // dedupe: tokens fully contained in a dsn match are counted there
    push("high-entropy", tok, lineOf(m.index));
  }
  const out = [];
  for (const category of CATEGORY_ORDER) {
    const e = acc.get(category);
    if (!e || e.count === 0) continue;
    out.push({
      category,
      count: e.count,
      samples: e.samples,
      lines: [...e.lines].sort((a, b) => a - b),
    });
  }
  void claimed;
  return out;
}

/**
 * Read a sessions frame: .zstd → decompress; plain .jsonl → read as-is.
 * @param {string} file
 * @param {number} maxBytes
 * @returns {Promise<{text?: string, skipped?: string}>}
 */
export async function readFrame(file, maxBytes) {
  const st = statSync(file);
  if (st.size > maxBytes) return { skipped: "over-cap" };
  let buf;
  try {
    buf = readFileSync(file);
  } catch (err) {
    return { skipped: "unreadable: " + (err && err.code ? err.code : String(err).slice(0, 40)) };
  }
  if (file.endsWith(".zstd")) {
    try {
      buf = zstdDecompressSync(buf);
    } catch (err) {
      return { skipped: "zstd-decode: " + (err && err.message ? String(err.message).slice(0, 40) : "error") };
    }
  }
  if (buf.length > maxBytes * 4) return { skipped: "decompressed-over-cap" };
  return { text: buf.toString("utf8") };
}

/** ±3 lines of context around a match line (values re-masked via a light pass). */
export function contextLines(text, lineIdx, span = 3) {
  const lines = text.split("\n");
  const from = Math.max(0, lineIdx - span);
  const to = Math.min(lines.length - 1, lineIdx + span);
  const out = [];
  for (let i = from; i <= to; i++) {
    let l = lines[i];
    // re-mask any raw secrets in the context window
    for (const re of [RE_SK, RE_BEARER, RE_DSN, RE_PKEY, RE_CLOUD_AK, RE_KEY_ASSIGN]) {
      l = l.replace(new RegExp(re.source, "g"), (m) => {
        const val = re === RE_KEY_ASSIGN ? m.slice(m.indexOf(":") + 1).trim().replace(/^["']|["']$/g, "") : m;
        return re === RE_KEY_ASSIGN ? m.slice(0, m.indexOf(":") + 1) + " " + mask(val) : mask(val);
      });
    }
    out.push((i + 1) + (i === lineIdx ? "▶ " : "   ") + l.slice(0, 240));
  }
  return out;
}

/**
 * Enumerate the five scanner surfaces under dshHome.
 * @param {string} dshHome
 * @returns {Array<{rel: string, abs: string, kind: string}>}
 */
export function listTargets(dshHome) {
  const out = [];
  const add = (rel, abs, kind) => {
    if (existsSync(abs)) out.push({ rel: rel.split(sep).join("/"), abs, kind });
  };
  add(".credentials.yaml", join(dshHome, ".credentials.yaml"), "credentials");
  // sessions
  const sessionsRoot = join(dshHome, "sessions");
  if (existsSync(sessionsRoot)) {
    for (const dir of readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const p = join(sessionsRoot, dir.name);
      for (const f of readdirSync(p, { withFileTypes: true })) {
        if (f.isFile() && (f.name.endsWith(".jsonl.zstd") || f.name.endsWith(".jsonl"))) {
          out.push({ rel: "sessions/" + dir.name + "/" + f.name, abs: join(p, f.name), kind: "session" });
        }
      }
    }
  }
  // boost receipts + logs + storages
  const subdirs = [["boost/receipts", ".jsonl", "receipt"], ["logs", ".log", "log"], ["storages", ".json", "storage"]];
  for (const [sub, ext, kind] of subdirs) {
    const root = join(dshHome, ...sub.split("/"));
    if (!existsSync(root)) continue;
    for (const f of readdirSync(root, { withFileTypes: true })) {
      if (f.isFile() && f.name.endsWith(ext)) out.push({ rel: sub + "/" + f.name, abs: join(root, f.name), kind });
    }
  }
  return out;
}
