import { beforeEach, describe, expect, it } from "vitest";
import { config } from "../../config/config.js";
import { hashApiKey } from "../../src/core/apiKey.js";
import { EPHEMERAL_FLAG, type InteractionResponse } from "../../src/discord/components.js";
import { canManageServer, handleReviewKey, README_SETUP_URL } from "../../src/handlers/reviewKey.js";
import { MemoryStore } from "../../src/store/memory.js";
import type { DigestPublisher } from "../../src/store/types.js";

const NOW = 1_756_000_000_000;
const ORIGIN = "https://bot.example";
const CALLER = { id: "u-1", global_name: "Jolie", username: "jolie" };

/** Key issuance never touches the digest, so every publisher call is a no-op. */
const publisher: DigestPublisher = {
  listPinnedMessageIds: async () => [],
  patchDigest: async () => ({ ok: true }),
  createDigest: async () => ({ ok: true, messageId: "digest-1" }),
  postDaily: async () => ({ ok: true, messageId: "d" }),
  messageUrl: (id) => `https://discord.com/channels/g/c/${id}`,
};

function content(response: InteractionResponse): string {
  return response.data?.content ?? "";
}

function keyIn(response: InteractionResponse): string {
  const match = /prb_[A-Za-z0-9_-]{43}/.exec(content(response));
  if (match === null) throw new Error("no key in the reply");
  return match[0];
}

describe("handleReviewKey", () => {
  let store: MemoryStore;
  beforeEach(() => { store = new MemoryStore(config, publisher); });

  function run() {
    return handleReviewKey(CALLER, { store, now: () => NOW, origin: ORIGIN });
  }

  it("stores the hash, never the key", async () => {
    const key = keyIn(await run());
    expect(await store.useApiKey(await hashApiKey(key), NOW)).toEqual({ kind: "ok", userId: "u-1" });
    expect(await store.useApiKey(key, NOW)).toEqual({ kind: "unknown" });
  });

  it("replies ephemerally with the exact settings block", async () => {
    const response = await run();
    const key = keyIn(response);
    expect(content(response)).toBe(
      "Here is your key for requesting reviews from Claude Code. It is shown once, so store it like a password. Running `/review-key` again replaces it.\n" +
        "\n" +
        "Add these two lines to the `env` block of `~/.claude/settings.json` yourself, then restart Claude Code. Don't paste the key into a Claude conversation.\n" +
        "```json\n" +
        `"PR_REVIEW_BOT_URL": "${ORIGIN}",\n` +
        `"PR_REVIEW_BOT_KEY": "${key}"\n` +
        "```\n" +
        `If you have not installed the plugin yet, see "From Claude Code" in the bot's README: ${README_SETUP_URL}`,
    );
    expect((response.data?.flags ?? 0) & EPHEMERAL_FLAG).toBe(EPHEMERAL_FLAG);
  });

  it("a second run replaces the first key", async () => {
    const first = keyIn(await run());
    const second = keyIn(await run());
    expect(second).not.toBe(first);
    expect(await store.useApiKey(await hashApiKey(first), NOW)).toEqual({ kind: "unknown" });
    expect(await store.useApiKey(await hashApiKey(second), NOW)).toEqual({ kind: "ok", userId: "u-1" });
  });
});

describe("canManageServer", () => {
  it("allows Manage Server and Administrator", () => {
    expect(canManageServer("32")).toBe(true);
    expect(canManageServer("8")).toBe(true);
  });

  it("refuses missing permissions", () => {
    expect(canManageServer(undefined)).toBe(false);
  });

  it("refuses a permissions string that is not a decimal bitfield", () => {
    expect(canManageServer("not-a-number")).toBe(false);
    expect(canManageServer("0x20")).toBe(false);
  });
});
