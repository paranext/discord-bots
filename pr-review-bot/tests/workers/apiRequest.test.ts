import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config, ConfigError } from "../../config/config.js";
import { generateApiKey, hashApiKey } from "../../src/core/apiKey.js";
import type { PrSnapshot } from "../../src/core/exit.js";
import { DiscordRest } from "../../src/discord/rest.js";
import { CredentialProvider } from "../../src/github/credentials.js";
import type { FetchOutcome } from "../../src/github/query.js";
import {
  API_MEMBER_GONE_MESSAGE,
  apiTimedOutMessage,
  API_UNKNOWN_KEY_MESSAGE,
  handleApiReviewRequest,
  MAX_BODY_BYTES,
  type ApiRequestDeps,
} from "../../src/handlers/apiRequest.js";
import { MemoryStore } from "../../src/store/memory.js";
import type { DigestPayload, DigestPublisher } from "../../src/store/types.js";

const NOW = 1_756_000_000_000;
const URL_OK = "https://github.com/paranext/paranext-core/pull/9";
const SLUG = "paranext/paranext-core/9";
const GUILD = "guild-1";
const OWNER = "u-1";

/** Mocked at the module boundary, as in `requestReview.test.ts`: the
 *  credential case needs `failedGroups` non-empty. */
const { githubSpy } = vi.hoisted(() => ({ githubSpy: vi.fn() }));
vi.mock("../../src/github/query.js", () => ({ fetchSnapshots: githubSpy }));

const OPEN_SNAPSHOT: PrSnapshot = {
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

const secrets = { appId: "1", appInstallationId: "2", appPrivateKeyPem: "unused", publicToken: "ghp_public" };

let snapshot: PrSnapshot;
let githubResult: FetchOutcome | null;
/** How the Get Guild Member route answers: a Response, or "throw" for a
 *  network failure. */
let memberAnswer: (() => Response) | "throw";
/** Channel ids the Discord post route was called with. */
let postedTo: string[];

function member(): Response {
  return new Response(
    JSON.stringify({ user: { id: OWNER, username: "jolie_r", global_name: "Jolie" }, nick: "Server Nick" }),
    { status: 200 },
  );
}

beforeEach(() => {
  snapshot = OPEN_SNAPSHOT;
  githubResult = null;
  memberAnswer = member;
  postedTo = [];

  githubSpy.mockReset();
  githubSpy.mockImplementation(
    async (): Promise<FetchOutcome> =>
      githubResult ?? { snapshots: new Map([[SLUG, snapshot]]), notFound: [], failedGroups: [], subrequests: 1 },
  );

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url.includes(`/guilds/${GUILD}/members/`)) {
        if (memberAnswer === "throw") throw new TypeError("network down");
        return memberAnswer();
      }
      const match = /\/channels\/([^/]+)\/messages$/.exec(url);
      if (match !== null) {
        postedTo.push(match[1]!);
        return new Response(JSON.stringify({ id: "posted-1", channel_id: match[1] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

function publisher(): DigestPublisher {
  const patches: DigestPayload[] = [];
  return {
    listPinnedMessageIds: async () => ["digest-1"],
    patchDigest: async (_id, p) => { patches.push(p); return { ok: true }; },
    createDigest: async (p) => { patches.push(p); return { ok: true, messageId: "digest-1" }; },
    postDaily: async () => ({ ok: true, messageId: "daily-1" }),
    messageUrl: (id) => `https://discord.com/channels/g/c/${id}`,
  };
}

function deps(store: MemoryStore, over: Partial<ApiRequestDeps> = {}): ApiRequestDeps {
  return {
    store,
    config: () => config,
    rest: new DiscordRest("bot-token"),
    credentials: new CredentialProvider(secrets),
    now: () => NOW,
    guildId: GUILD,
    waitUntil: () => {},
    ...over,
  };
}

function post(key: string | null, body: unknown = { url: URL_OK, urgency: "inCycle" }): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key !== null) headers.Authorization = `Bearer ${key}`;
  return new Request("https://bot/review-request", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function bodyOf(response: Response): Promise<Record<string, unknown>> {
  expect(response.headers.get("Content-Type")).toBe("application/json");
  return (await response.json()) as Record<string, unknown>;
}

describe("handleApiReviewRequest", () => {
  let store: MemoryStore;
  let key: string;
  beforeEach(async () => {
    store = new MemoryStore(config, publisher());
    key = generateApiKey();
    await store.issueApiKey(OWNER, await hashApiKey(key), NOW);
  });

  it("401s a missing or malformed key without touching the store", async () => {
    const use = vi.spyOn(store, "useApiKey");
    for (const request of [
      post(null),
      post("prb_short"),
      new Request("https://bot/review-request", { method: "POST", headers: { Authorization: `Basic ${key}` } }),
      new Request("https://bot/review-request", { method: "POST", headers: { Authorization: `Bearer  ${key}` } }),
    ]) {
      const response = await handleApiReviewRequest(request, deps(store));
      expect(response.status).toBe(401);
      expect(await bodyOf(response)).toEqual({
        result: "error",
        message: API_UNKNOWN_KEY_MESSAGE,
      });
    }
    expect(use).not.toHaveBeenCalled();
  });

  it("401s a keyless request without reading the config", async () => {
    // A misconfigured deploy must not show through to, or be logged for,
    // someone who has not proved they hold a key.
    const loader = vi.fn((): never => { throw new Error("config broken"); });
    const response = await handleApiReviewRequest(post(null), deps(store, { config: loader }));

    expect(response.status).toBe(401);
    expect(loader).not.toHaveBeenCalled();
  });

  it("answers the not-recorded 503 when the config fails once the caller checks out, logging nothing more", async () => {
    // `channelConfig` has already logged the ConfigError; a second line would
    // only duplicate it.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const loader = vi.fn((): never => { throw new ConfigError("REVIEW_CHANNEL_IDS is malformed"); });
    const response = await handleApiReviewRequest(post(key), deps(store, { config: loader }));

    expect(loader).toHaveBeenCalledTimes(1);
    // Nothing was recorded, so the answer must not say the PR may be tracked.
    expect(response.status).toBe(503);
    expect(await bodyOf(response)).toEqual({ result: "error", message: "Something went wrong before the request was recorded. Nothing was posted; try again later." });
    expect(postedTo).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("accepts the Bearer scheme in any case", async () => {
    const response = await handleApiReviewRequest(
      new Request("https://bot/review-request", {
        method: "POST",
        headers: { Authorization: `bearer ${key}` },
        body: JSON.stringify({ url: URL_OK, urgency: "inCycle" }),
      }),
      deps(store),
    );
    expect(response.status).toBe(201);
  });

  it("401s an unknown well-formed key", async () => {
    const response = await handleApiReviewRequest(post(generateApiKey()), deps(store));
    expect(response.status).toBe(401);
    expect((await bodyOf(response)).message).toBe(API_UNKNOWN_KEY_MESSAGE);
  });

  it("429s with Retry-After when the key is over its limit", async () => {
    vi.spyOn(store, "useApiKey").mockResolvedValue({ kind: "limited", retryAfterMs: 125_500 });
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("126");
    expect(await bodyOf(response)).toEqual({
      result: "error",
      message: "Too many requests for this key. Try again in 3 minutes.",
    });
    expect(postedTo).toEqual([]);
  });

  it("never sends Retry-After: 0", async () => {
    vi.spyOn(store, "useApiKey").mockResolvedValue({ kind: "limited", retryAfterMs: 0 });
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("1");
  });

  it("says 1 minute, not 1 minutes, when under a minute is left", async () => {
    vi.spyOn(store, "useApiKey").mockResolvedValue({ kind: "limited", retryAfterMs: 30_000 });
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
    expect((await bodyOf(response)).message).toBe("Too many requests for this key. Try again in 1 minute.");
  });

  it("posts and returns 201 with posted: true", async () => {
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(201);
    expect(await bodyOf(response)).toEqual({ result: "created", pr: SLUG, title: "Fix marker parsing", posted: true });
    const record = (await store.readState()).records[SLUG];
    expect(record?.requesterId).toBe(OWNER);
    expect(record?.requesterName).toBe("Jolie");
    expect(postedTo).toEqual([config.digestChannelId]);
  });

  it("rejects a retired urgency key, listing only the current keys", async () => {
    for (const urgency of ["soon", "thisWeek"]) {
      const response = await handleApiReviewRequest(post(key, { url: URL_OK, urgency }), deps(store));

      expect(response.status).toBe(422);
      expect(await bodyOf(response)).toMatchObject({
        result: "rejected",
        reason: "invalid-urgency",
        message: "Unknown urgency. Use one of: blocking, inCycle, coolDown.",
      });
    }
    expect((await store.readState()).records[SLUG]).toBeUndefined();
    expect(postedTo).toEqual([]);
  });

  it("rejects an unknown urgency, listing only the current keys", async () => {
    const response = await handleApiReviewRequest(post(key, { url: URL_OK, urgency: "urgent" }), deps(store));

    expect(response.status).toBe(422);
    expect(await bodyOf(response)).toMatchObject({
      result: "rejected",
      reason: "invalid-urgency",
      message: "Unknown urgency. Use one of: blocking, inCycle, coolDown.",
    });
    expect(postedTo).toEqual([]);
  });

  it("still requires a note for blocking", async () => {
    const response = await handleApiReviewRequest(post(key, { url: URL_OK, urgency: "blocking" }), deps(store));

    expect(response.status).toBe(422);
    expect(await bodyOf(response)).toMatchObject({ reason: "note-required" });
  });

  it("returns 200 updated on a second request", async () => {
    await handleApiReviewRequest(post(key), deps(store));
    const response = await handleApiReviewRequest(post(key, { url: URL_OK, urgency: "blocking", note: "demo" }), deps(store));

    expect(response.status).toBe(200);
    expect(await bodyOf(response)).toMatchObject({ result: "updated", pr: SLUG, posted: true });
  });

  it("revokes the key and 403s on Unknown Member (10007)", async () => {
    memberAnswer = () => new Response(JSON.stringify({ message: "Unknown Member", code: 10007 }), { status: 404 });
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(403);
    expect(await bodyOf(response)).toEqual({
      result: "error",
      message: API_MEMBER_GONE_MESSAGE,
    });
    expect(await store.useApiKey(await hashApiKey(key), NOW)).toEqual({ kind: "unknown" });
    expect(postedTo).toEqual([]);
  });

  it("403s a timed-out member, keeps the key and posts nothing", async () => {
    const until = NOW + 3_600_000;
    memberAnswer = () =>
      new Response(
        JSON.stringify({
          user: { id: OWNER, username: "jolie_r", global_name: "Jolie" },
          communication_disabled_until: new Date(until).toISOString(),
        }),
        { status: 200 },
      );
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(403);
    expect(await bodyOf(response)).toEqual({ result: "error", message: apiTimedOutMessage(until) });
    expect((await store.useApiKey(await hashApiKey(key), NOW)).kind).toBe("ok");
    expect(postedTo).toEqual([]);
    expect(githubSpy).not.toHaveBeenCalled();
  });

  it("posts for a member whose timeout has ended or does not parse", async () => {
    for (const value of [new Date(NOW - 1).toISOString(), "not a time"]) {
      memberAnswer = () =>
        new Response(
          JSON.stringify({
            user: { id: OWNER, username: "jolie_r", global_name: "Jolie" },
            communication_disabled_until: value,
          }),
          { status: 200 },
        );
      const response = await handleApiReviewRequest(post(key), deps(store));

      expect(response.status).toBeLessThan(300);
    }
  });

  it("503s and keeps the key on Unknown Guild (10004)", async () => {
    memberAnswer = () => new Response(JSON.stringify({ message: "Unknown Guild", code: 10004 }), { status: 404 });
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(503);
    expect(await bodyOf(response)).toEqual({
      result: "error",
      message:
        "The bot could not confirm you are in the server right now. Nothing was posted; try again shortly. This attempt still counts toward your hourly limit.",
    });
    expect((await store.useApiKey(await hashApiKey(key), NOW)).kind).toBe("ok");
  });

  it("503s and keeps the key on a 404 whose body is not JSON", async () => {
    memberAnswer = () => new Response("<html>not found</html>", { status: 404 });
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(503);
    expect((await store.useApiKey(await hashApiKey(key), NOW)).kind).toBe("ok");
  });

  it("503s as JSON when the member lookup throws", async () => {
    memberAnswer = "throw";
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(503);
    expect((await bodyOf(response)).result).toBe("error");
    expect((await store.useApiKey(await hashApiKey(key), NOW)).kind).toBe("ok");
  });

  it("422s a merged PR with the plain-text message", async () => {
    snapshot = { ...OPEN_SNAPSHOT, state: "MERGED", merged: true };
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(422);
    const body = await bodyOf(response);
    expect(body).toMatchObject({ result: "rejected", reason: "merged" });
    expect(typeof body.message).toBe("string");
    expect(body.message).not.toMatch(/Fix and retry|\*\*|`/);
    expect(postedTo).toEqual([]);
  });

  it("503s a credential rejection", async () => {
    githubResult = { snapshots: new Map(), notFound: [], failedGroups: ["app"], subrequests: 1 };
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(503);
    expect(await bodyOf(response)).toMatchObject({ result: "rejected", reason: "credential" });
  });

  it("400s a body that is not JSON or has a non-string note", async () => {
    for (const body of [
      "not json",
      "null",
      "[]",
      { url: URL_OK },
      { url: 9, urgency: "inCycle" },
      { url: URL_OK, urgency: "inCycle", note: 3 },
    ]) {
      const response = await handleApiReviewRequest(post(key, body), deps(store));
      expect(response.status).toBe(400);
      expect(await bodyOf(response)).toEqual({
        result: "error",
        message: "Send JSON with string url and urgency, and an optional string note.",
      });
    }
    expect(githubSpy).not.toHaveBeenCalled();
  });

  it("413s a body over the cap without parsing it or calling GitHub", async () => {
    const big = { url: URL_OK, urgency: "inCycle", note: "x".repeat(MAX_BODY_BYTES) };
    const response = await handleApiReviewRequest(post(key, big), deps(store));

    expect(response.status).toBe(413);
    expect(await bodyOf(response)).toEqual({
      result: "error",
      message: "The request body is too large. Send only url, urgency and an optional note.",
    });
    expect(githubSpy).not.toHaveBeenCalled();
  });

  it("413s on a Content-Length over the cap, before reading the body", async () => {
    const request = post(key);
    const headers = new Headers(request.headers);
    headers.set("Content-Length", String(MAX_BODY_BYTES + 1));
    const response = await handleApiReviewRequest(
      new Request(request.url, { method: "POST", headers, body: await request.text() }),
      deps(store),
    );

    expect(response.status).toBe(413);
  });

  it("413s a body over the cap sent without a Content-Length, without reading all of it", async () => {
    // A stream body carries no Content-Length, so only the byte count while
    // reading can turn it away. It never ends: reading it whole would hang.
    const chunk = new TextEncoder().encode("x".repeat(1024));
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        controller.enqueue(chunk);
      },
    });
    const request = new Request("https://bot/review-request", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body,
    });
    expect(request.headers.get("Content-Length")).toBeNull();

    const response = await handleApiReviewRequest(request, deps(store));

    expect(response.status).toBe(413);
    expect(pulls).toBeLessThan(MAX_BODY_BYTES / chunk.byteLength + 3);
    expect(githubSpy).not.toHaveBeenCalled();
  });

  it("treats a null note as no note", async () => {
    // Many JSON serializers write an absent optional field as null.
    const response = await handleApiReviewRequest(post(key, { url: URL_OK, urgency: "inCycle", note: null }), deps(store));

    expect(response.status).toBe(201);
    expect((await store.readState()).records[SLUG]?.note).toBeNull();
  });

  it("stores a note with quotes, dollar, backslash and newline exactly", async () => {
    const note = `don't "merge" $HOME \\ yet\nsee #12`;
    const response = await handleApiReviewRequest(post(key, { url: URL_OK, urgency: "inCycle", note }), deps(store));

    expect(response.status).toBe(201);
    expect((await store.readState()).records[SLUG]?.note).toBe(note.trim());
  });

  it("passes the work to waitUntil", async () => {
    const waitUntil = vi.fn();
    await handleApiReviewRequest(post(key), deps(store, { waitUntil }));

    expect(waitUntil).toHaveBeenCalledTimes(1);
    const work = waitUntil.mock.calls[0]![0] as Promise<unknown>;
    expect(work).toBeInstanceOf(Promise);
    await expect(work).resolves.toMatchObject({ kind: "created", slug: SLUG });
  });

  it("answers the not-recorded 503 as JSON when the key lookup throws, and logs it without the key", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "useApiKey").mockRejectedValue(new TypeError("DO reset"));
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(errors).toHaveBeenCalledTimes(1);
    const line = String(errors.mock.calls[0]![0]);
    expect(JSON.parse(line)).toEqual({ apiRequestError: "TypeError: DO reset" });
    expect(line).not.toContain(key);
    expect(line).not.toContain(await hashApiKey(key));

    expect(response.status).toBe(503);
    expect(await bodyOf(response)).toEqual({ result: "error", message: "Something went wrong before the request was recorded. Nothing was posted; try again later." });
  });

  it("answers the not-recorded 503 when revoking a departed member's key throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    memberAnswer = () => new Response(JSON.stringify({ message: "Unknown Member", code: 10007 }), { status: 404 });
    vi.spyOn(store, "revokeApiKey").mockRejectedValue(new Error("storage down"));
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(response.status).toBe(503);
    expect(await bodyOf(response)).toEqual({ result: "error", message: "Something went wrong before the request was recorded. Nothing was posted; try again later." });
  });

  it("answers the may-be-tracked 500 only when recording itself throws", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "apply").mockRejectedValue(new TypeError("DO reset"));
    const response = await handleApiReviewRequest(post(key), deps(store));

    expect(errors.mock.calls.map((c) => String(c[0]))).toContain(JSON.stringify({ apiRequestError: "TypeError: DO reset" }));
    expect(response.status).toBe(500);
    expect(await bodyOf(response)).toEqual({
      result: "error",
      message:
        "Something went wrong while recording that request, and the bot cannot tell how far it got. The PR may already be tracked; check /review-list before requesting it again.",
    });
  });
});
