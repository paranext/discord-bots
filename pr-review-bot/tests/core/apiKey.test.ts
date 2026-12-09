import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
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

describe("the gitleaks rule for leaked keys", () => {
  // `.gitleaks.toml` copies the key's shape by hand; if the two drift, the
  // secret scanner stops catching leaked keys and nothing else fails.
  it("matches exactly the keys generateApiKey produces", async () => {
    const toml = await readFile(fileURLToPath(new URL("../../../.gitleaks.toml", import.meta.url)), "utf8");
    const source = /id = "pr-review-bot-api-key"[\s\S]*?regex = '''(.+?)'''/.exec(toml)?.[1];
    expect(source).toBeDefined();
    const rule = new RegExp(`^${source ?? ""}$`);

    expect(rule.test(generateApiKey())).toBe(true);
    expect(rule.test(generateApiKey().slice(0, -1))).toBe(false);
  });
});
