import { describe, expect, it } from "vitest";
import { API_KEY_PREFIX, generateApiKey, hashApiKey, isWellFormedApiKey } from "../../src/core/apiKey.js";

describe("generateApiKey", () => {
  it("produces a well-formed key", () => {
    const key = generateApiKey();
    expect(key).toMatch(/^prb_[A-Za-z0-9_-]{43}$/);
    expect(isWellFormedApiKey(key)).toBe(true);
  });

  it("produces a different key each call", () => {
    expect(generateApiKey()).not.toBe(generateApiKey());
  });
});

describe("hashApiKey", () => {
  it("is SHA-256 as lowercase hex", async () => {
    // `printf prb_x | shasum -a 256`. A literal rather than node:crypto's
    // createHash: the project has no @types/node, so that import fails typecheck.
    expect(await hashApiKey("prb_x")).toBe("558acc19d59f3d013304d48ada031e97fd99d24eb81418b572b5717f33ecb40b");
  });
});

describe("isWellFormedApiKey", () => {
  it("rejects the empty string", () => {
    expect(isWellFormedApiKey("")).toBe(false);
  });

  it("rejects a key that is too short", () => {
    expect(isWellFormedApiKey("prb_short")).toBe(false);
  });

  it("rejects a valid-length key with the wrong prefix", () => {
    const body = generateApiKey().slice(API_KEY_PREFIX.length);
    expect(isWellFormedApiKey(`xyz_${body}`)).toBe(false);
  });
});
