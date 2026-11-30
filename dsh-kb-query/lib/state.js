/**
 * dsh-kb-query — session → active knowledge-base SET map (pure, in-memory).
 *
 * The host keeps one entry per session id, holding the SET of KB ids +
 * display-name snapshots the user picked in the composer (multi-select
 * since 0.3.0: one session may search several knowledge bases at once —
 * retrieval fans out over the set and the rerank stage ranks the union).
 * Per-session isolation is the whole point: one session on {A, B} and
 * another on {C} never see each other's mapping. The browser half re-arms
 * the current session on every render (localStorage + POST /kb/select),
 * so a host restart loses at most one render's selection and self-heals
 * (plan R7).
 */

/**
 * @typedef {{ids: string[], names: Record<string, string>}} ActiveKbSet
 *   ids — the selected KB identifiers in selection order (the OWUI UUIDs;
 *   the retrieval collection_names);
 *   names — display-name snapshots keyed by id (fall back to the id when
 *   absent).
 */

/**
 * @returns {{
 *   set: (sessionId: string, kbs: Array<{id: string, name?: string}> | null, allowedIds?: string[] | Set<string>) => boolean,
 *   get: (sessionId: string | unknown) => ActiveKbSet | null,
 *   clear: (sessionId: string) => void,
 *   clearAll: () => void,
 *   size: number,
 * }}
 */
export function makeSessionKbState() {
  /** @type {Map<string, ActiveKbSet>} */
  const map = new Map();
  return {
    /**
     * Set (or clear, with null / an empty list) a session's active KB set.
     * @param {string} sessionId
     * @param {Array<{id: string, name?: string}> | null} kbs the selected
     *        KBs (null / empty list = clear the session)
     * @param {string[] | Set<string>} [allowedIds] KB whitelist; any id
     *        outside it is refused (fail-closed against arbitrary
     *        collection names). Omitted = no whitelist check (tests).
     * @returns {boolean} true when the map changed
     * @throws {TypeError} malformed sessionId/kbs, or a whitelist miss
     */
    set(sessionId, kbs, allowedIds) {
      if (typeof sessionId !== "string" || sessionId === "") {
        throw new TypeError("state.set: sessionId must be a non-empty string");
      }
      if (kbs === null || kbs === undefined) {
        map.delete(sessionId);
        return true;
      }
      if (!Array.isArray(kbs)) {
        throw new TypeError("state.set: kbs must be an array of {id: string, name?: string} or null");
      }
      const ids = [];
      const names = {};
      for (const entry of kbs) {
        if (entry === null || typeof entry !== "object" || typeof entry.id !== "string" || entry.id === "") {
          throw new TypeError("state.set: every kb must be {id: string, name?: string}");
        }
        if (!ids.includes(entry.id)) ids.push(entry.id);
        if (typeof entry.name === "string" && entry.name !== "" && names[entry.id] === undefined) {
          names[entry.id] = entry.name;
        }
      }
      if (ids.length === 0) {
        map.delete(sessionId);
        return true;
      }
      if (allowedIds !== undefined) {
        const allowed = allowedIds instanceof Set ? allowedIds : new Set(allowedIds);
        for (const id of ids) {
          if (!allowed.has(id)) {
            throw new TypeError("state.set: a kbId is not in the allowed knowledge bases");
          }
        }
      }
      for (const id of ids) {
        if (names[id] === undefined) names[id] = id;
      }
      map.set(sessionId, { ids, names });
      return true;
    },
    /**
     * @param {string | unknown} sessionId
     * @returns {ActiveKbSet | null} the session's active KB set (non-string
     * session ids read as absent instead of throwing).
     */
    get(sessionId) {
      if (typeof sessionId !== "string") return null;
      return map.get(sessionId) ?? null;
    },
    /** @param {string} sessionId */
    clear(sessionId) {
      map.delete(sessionId);
    },
    /** @returns {void} */
    clearAll() {
      map.clear();
    },
    get size() {
      return map.size;
    },
  };
}
