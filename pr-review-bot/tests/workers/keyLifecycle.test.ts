import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config as baseConfig } from "../../config/config.js";
import type { PrSnapshot } from "../../src/core/exit.js";
import { DiscordRest } from "../../src/discord/rest.js";
import { CredentialProvider } from "../../src/github/credentials.js";
import type { FetchOutcome } from "../../src/github/query.js";
import { handleApiReviewRequest } from "../../src/handlers/apiRequest.js";
import { handleInteraction } from "../../src/handlers/interactions.js";
import { MemoryStore } from "../../src/store/memory.js";
import type { DigestPublisher } from "../../src/store/types.js";

/**
 * The whole key lifecycle across both entry points, on one store: each half
 * is covered alone in `reviewKey.test.ts` and `apiRequest.test.ts`, but only
 * here does a key minted by the Discord command have to authenticate the API.
 */

const NOW = 1_756_000_000_000;
const CHANNEL = "chan-1";
const GUILD = "guild-1";
const USER = "u-1";
const ORIGIN = "https://bot.example";
const URL_OK = "https://github.com/paranext/paranext-core/pull/9";
const SLUG = "paranext/paranext-core/9";
const config = { ...baseConfig, allowedChannelIds: [CHANNEL], digestChannelId: CHANNEL };

/** Mocked at the module boundary, as in `apiRequest.test.ts`. */
const { githubSpy } = vi.hoisted(() => ({ githubSpy: vi.fn() }));
vi.mock("../../src/github/query.js", () => ({ fetchSnapshots: githubSpy }));

const SNAPSHOT: PrSnapshot = {
  slug: SLUG,
  title: "Fix marker parsing",
  state: "OPEN",
  merged: false,
  isDraft: false,
  authorLogin: "jolie",
  reviews: [],
  mergedAt: null,
  closedAt: null,
};

const publisher: DigestPublisher = {
  listPinnedMessageIds: async () => ["digest-1"],
  patchDigest: async () => ({ ok: true }),
  createDigest: async () => ({ ok: true, messageId: "digest-1" }),
  postDaily: async () => ({ ok: true, messageId: "daily-1" }),
  messageUrl: (id) => `https://discord.com/channels/g/c/${id}`,
};

const rest = new DiscordRest("bot-token");
const credentials = new CredentialProvider({
  appId: "1",
  appInstallationId: "2",
  appPrivateKeyPem: "unused",
  publicToken: "ghp_public",
});

beforeEach(() => {
  githubSpy.mockReset();
  githubSpy.mockImplementation(
    async (): Promise<FetchOutcome> => ({ snapshots: new Map([[SLUG, SNAPSHOT]]), notFound: [], failedGroups: [], subrequests: 1 }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url.includes(`/guilds/${GUILD}/members/`)) {
        return new Response(JSON.stringify({ user: { id: USER, username: "jolie_r", global_name: "Jolie" } }), { status: 200 });
      }
      const match = /\/channels\/([^/]+)\/messages$/.exec(url);
      if (match !== null) return new Response(JSON.stringify({ id: "posted-1", channel_id: match[1] }), { status: 200 });
      return new Response("{}", { status: 200 });
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

describe("API key lifecycle", () => {
  let store: MemoryStore;
  beforeEach(() => { store = new MemoryStore(config, publisher); });

  /** `/review-key` from an allowed channel, signature check injected. */
  async function reviewKey(): Promise<string> {
    const request = new Request("https://bot/interactions", {
      method: "POST",
      body: JSON.stringify({
        type: 2,
        id: "c-1",
        token: "tok",
        channel_id: CHANNEL,
        member: { user: { id: USER, global_name: "Jolie", username: "jolie" } },
        data: { name: "review-key" },
      }),
      headers: { "x-signature-ed25519": "ab".repeat(64), "x-signature-timestamp": "1756000000" },
    });
    const response = await handleInteraction(request, {
      store,
      config,
      publicKey: "00".repeat(32),
      now: () => NOW,
      verify: async () => true,
      waitUntil: () => {},
      rest,
      credentials,
      appId: "app-1",
      origin: ORIGIN,
    });
    const content = ((await response.json()) as { data: { content: string } }).data.content;
    expect(content).toContain(ORIGIN);
    const match = /prb_[A-Za-z0-9_-]{43}/.exec(content);
    if (match === null) throw new Error("no key in the reply");
    return match[0];
  }

  function requestReview(key: string): Promise<Response> {
    return handleApiReviewRequest(
      new Request("https://bot/review-request", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ url: URL_OK, urgency: "inCycle" }),
      }),
      { store, config: () => config, rest, credentials, now: () => NOW, guildId: GUILD, waitUntil: () => {} },
    );
  }

  it("a key from /review-key authenticates the API until the next /review-key replaces it", async () => {
    const first = await reviewKey();
    expect((await requestReview(first)).status).toBe(201);

    const second = await reviewKey();
    expect(second).not.toBe(first);
    expect((await requestReview(first)).status).toBe(401);
    // The row from the first request exists, so the new key updates it.
    expect((await requestReview(second)).status).toBe(200);
  });
});
