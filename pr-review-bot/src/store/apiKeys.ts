import type { API_RATE_LIMIT } from "../../config/config.js";

/**
 * Keys live under their own Durable Object storage key, never in `StoreState`.
 * `readState()` hands `StoreState` to /health, /stats and every renderer, so a
 * hash stored there would travel down all of those paths; and a request's
 * rate-count write would re-put the whole state blob instead of this small one.
 */
export const API_KEYS_STORAGE_KEY = "apiKeys";

export interface ApiKeyEntry {
  userId: string;
  issuedAt: number;
  /** Start of the current fixed rate-limit window. */
  windowStart: number;
  /** Requests counted in the window starting at `windowStart`. */
  windowCount: number;
}

/**
 * Carries its own `version` rather than riding on `CURRENT_SCHEMA_VERSION`,
 * because it is stored apart from `StoreState`. `migrateApiKeys` is its one
 * migration seam, in the spirit of `migrateState`.
 */
export interface ApiKeyState {
  version: 1;
  byHash: Record<string, ApiKeyEntry>;
  /** One key per person: issuing a new one must find and drop the old hash. */
  byUser: Record<string, string>;
}

export type ApiKeyUse = { kind: "ok"; userId: string } | { kind: "limited"; retryAfterMs: number } | { kind: "unknown" };

export function emptyApiKeys(): ApiKeyState {
  return { version: 1, byHash: {}, byUser: {} };
}

export function migrateApiKeys(stored: unknown): ApiKeyState {
  // Only `undefined` means nothing is stored. A stored `null` is a value this
  // build cannot read, so it is refused below like an unknown version rather
  // than treated as empty and overwritten.
  if (stored === undefined) return emptyApiKeys();
  const version = (stored as { version?: unknown } | null)?.version;
  if (version === 1) return stored as ApiKeyState;
  // Same reasoning as `migrateState`'s refusal: an unknown version is a
  // rollback, and rewriting it would destroy what the newer build stored.
  throw new Error(`Stored api keys are at version ${String(version)}, which this build does not understand.`);
}

/**
 * The new key inherits the old one's rate-limit window, so the limit is per
 * person: running `/review-key` again must not hand a runaway client a fresh
 * allowance.
 */
export function issueKey(state: ApiKeyState, userId: string, hash: string, now: number): ApiKeyState {
  const byHash = { ...state.byHash };
  const previousHash = state.byUser[userId];
  const previous = previousHash === undefined ? undefined : byHash[previousHash];
  if (previousHash !== undefined) delete byHash[previousHash];
  byHash[hash] = {
    userId,
    issuedAt: now,
    windowStart: previous?.windowStart ?? now,
    windowCount: previous?.windowCount ?? 0,
  };
  return { ...state, byHash, byUser: { ...state.byUser, [userId]: hash } };
}

/**
 * Fixed window: every authenticated request counts, and the window restarts
 * on the first request at or after `windowStart + windowMs`. A limited request
 * leaves the entry as it was: the window's end is fixed, so counting it could
 * not change when the caller may retry.
 */
export function useKey(
  state: ApiKeyState,
  hash: string,
  now: number,
  limit: typeof API_RATE_LIMIT,
): { state: ApiKeyState; result: ApiKeyUse } {
  const entry = state.byHash[hash];
  if (entry === undefined) return { state, result: { kind: "unknown" } };

  const windowOpen = now - entry.windowStart < limit.windowMs;
  if (windowOpen && entry.windowCount >= limit.perWindow) {
    return { state, result: { kind: "limited", retryAfterMs: entry.windowStart + limit.windowMs - now } };
  }

  const next: ApiKeyEntry = windowOpen
    ? { ...entry, windowCount: entry.windowCount + 1 }
    : { ...entry, windowStart: now, windowCount: 1 };
  return { state: { ...state, byHash: { ...state.byHash, [hash]: next } }, result: { kind: "ok", userId: entry.userId } };
}

/**
 * Drops whatever key `userId` holds, for an admin who cannot know its hash.
 * `revoked` says whether there was one, so the reply can tell an admin they
 * named someone with no key.
 */
export function revokeUserKey(state: ApiKeyState, userId: string): { state: ApiKeyState; revoked: boolean } {
  const hash = state.byUser[userId];
  if (hash === undefined) return { state, revoked: false };
  return { state: revokeKey(state, hash), revoked: true };
}

export function revokeKey(state: ApiKeyState, hash: string): ApiKeyState {
  const entry = state.byHash[hash];
  if (entry === undefined) return state;
  const byHash = { ...state.byHash };
  delete byHash[hash];
  const byUser = { ...state.byUser };
  // Only drop the user's pointer if it still points here; it always should,
  // but a stale pointer must never take a newer key down with it.
  if (byUser[entry.userId] === hash) delete byUser[entry.userId];
  return { ...state, byHash, byUser };
}
