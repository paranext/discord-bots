import { describe, expect, it } from "vitest";
import { API_RATE_LIMIT } from "../../config/config.js";
import { emptyApiKeys, issueKey, migrateApiKeys, revokeKey, revokeUserKey, useKey } from "../../src/store/apiKeys.js";

const T0 = 1_788_192_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LIMIT = API_RATE_LIMIT;

describe("api key storage", () => {
  it("issuing again for the same user drops the old hash", () => {
    let s = issueKey(emptyApiKeys(), "u1", "old", T0);
    s = issueKey(s, "u1", "new", T0 + MINUTE);

    expect(useKey(s, "old", T0 + 2 * MINUTE, LIMIT).result).toEqual({ kind: "unknown" });
    expect(useKey(s, "new", T0 + 2 * MINUTE, LIMIT).result).toEqual({ kind: "ok", userId: "u1" });
  });

  it("a re-issued key inherits the old key's window, so the limit is per person", () => {
    let s = issueKey(emptyApiKeys(), "u1", "old", T0);
    for (let i = 0; i < 20; i += 1) s = useKey(s, "old", T0 + i * 1000, LIMIT).state;

    s = issueKey(s, "u1", "new", T0 + MINUTE);

    expect(useKey(s, "new", T0 + 2 * MINUTE, LIMIT).result).toEqual({ kind: "limited", retryAfterMs: 58 * MINUTE });
    expect(useKey(s, "new", T0 + HOUR, LIMIT).result).toEqual({ kind: "ok", userId: "u1" });
  });

  it("counts 20 in a window and limits the 21st", () => {
    let s = issueKey(emptyApiKeys(), "u1", "h", T0);
    const start = T0;
    for (let i = 0; i < 20; i += 1) {
      const used = useKey(s, "h", start + i * 1000, LIMIT);
      expect(used.result).toEqual({ kind: "ok", userId: "u1" });
      s = used.state;
    }

    const limited = useKey(s, "h", start + 10 * MINUTE, LIMIT);
    expect(limited.result).toEqual({ kind: "limited", retryAfterMs: 50 * MINUTE });
  });

  it("opens a new window after windowMs", () => {
    let s = issueKey(emptyApiKeys(), "u1", "h", T0);
    const start = T0;
    for (let i = 0; i < 20; i += 1) s = useKey(s, "h", start + i * 1000, LIMIT).state;

    const used = useKey(s, "h", start + HOUR, LIMIT);
    expect(used.result).toEqual({ kind: "ok", userId: "u1" });
    expect(used.state.byHash.h?.windowCount).toBe(1);
  });

  it("revoke removes both indexes", () => {
    const s = revokeKey(issueKey(emptyApiKeys(), "u1", "h", T0), "h");
    expect(s.byHash).toEqual({});
    expect(s.byUser).toEqual({});
  });

  it("revoking by user drops that user's key and leaves others", () => {
    let s = issueKey(emptyApiKeys(), "u1", "h1", T0);
    s = issueKey(s, "u2", "h2", T0);
    const revoked = revokeUserKey(s, "u1");

    expect(revoked.revoked).toBe(true);
    expect(useKey(revoked.state, "h1", T0, LIMIT).result).toEqual({ kind: "unknown" });
    expect(useKey(revoked.state, "h2", T0, LIMIT).result).toEqual({ kind: "ok", userId: "u2" });
  });

  it("revoking by user reports a user with no key and changes nothing", () => {
    const s = issueKey(emptyApiKeys(), "u1", "h1", T0);
    expect(revokeUserKey(s, "u2")).toEqual({ state: s, revoked: false });
  });

  it("migrates undefined to empty", () => {
    expect(migrateApiKeys(undefined)).toEqual(emptyApiKeys());
  });

  it("refuses a version it does not understand rather than rewriting it", () => {
    expect(() => migrateApiKeys({ version: 2, byHash: {}, byUser: {} })).toThrow(/version 2/);
  });

  it("refuses a stored null with the same error rather than a TypeError", () => {
    expect(() => migrateApiKeys(null)).toThrow(/Stored api keys are at version undefined/);
  });
});
