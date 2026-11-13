/**
 * Per-person API keys for `POST /review-request`. Pure: the global WebCrypto
 * exists in Workers and in the node test project alike, so nothing here needs
 * the Worker runtime.
 */

/** Marks a string as one of this bot's keys, so a leaked one is recognisable
 *  in a paste or a secret scanner. */
export const API_KEY_PREFIX = "prb_";

const KEY_BYTES = 32;
/** 32 bytes as base64url without padding is exactly 43 characters. */
const WELL_FORMED = /^prb_[A-Za-z0-9_-]{43}$/;

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function generateApiKey(): string {
  return API_KEY_PREFIX + base64url(crypto.getRandomValues(new Uint8Array(KEY_BYTES)));
}

/**
 * What the store keeps instead of the key. A plain SHA-256 rather than a slow
 * password hash: the key is 256 random bits, so there is nothing to brute
 * force, and the hash is computed on every request.
 */
export async function hashApiKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A cheap shape check, so garbage is turned away before it costs a hash and a
 *  store call. */
export function isWellFormedApiKey(value: string): boolean {
  return WELL_FORMED.test(value);
}
