import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../config/config.js";
import type { PrSnapshot } from "../../src/core/exit.js";
import { DiscordRest } from "../../src/discord/rest.js";
import { CredentialProvider } from "../../src/github/credentials.js";
import type { FetchOutcome } from "../../src/github/query.js";
import { requestReview, type RequestReviewDeps, type Requester } from "../../src/handlers/requestReview.js";
import { MemoryStore } from "../../src/store/memory.js";
import type { DigestPayload, DigestPublisher } from "../../src/store/types.js";

const NOW = 1_756_000_000_000;
const URL_OK = "https://github.com/paranext/paranext-core/pull/9";
const SLUG = "paranext/paranext-core/9";
const CHANNEL = "chan-api";
const JOLIE: Requester = { id: "u-1", name: "Jolie" };

/** Mocked at the module boundary for the same reason as in
 *  `reviewRequest.test.ts`: the rejection cases need `failedGroups` non-empty,
 *  and `githubSpy` doubles as the "no network before validation" probe. */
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
/** The status the channel post answers with; 200 is a successful post. */
let postStatus: number;
/** Channel ids the Discord post route was called with. */
let postedTo: string[];

beforeEach(() => {
  snapshot = OPEN_SNAPSHOT;
  githubResult = null;
  postStatus = 200;
  postedTo = [];

  githubSpy.mockReset();
  githubSpy.mockImplementation(
    async (): Promise<FetchOutcome> =>
      githubResult ?? { snapshots: new Map([[SLUG, snapshot]]), notFound: [], failedGroups: [], subrequests: 1 },
  );

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const match = /\/channels\/([^/]+)\/messages$/.exec(String(input));
      if (match !== null) {
        postedTo.push(match[1]!);
        if (postStatus !== 200) return new Response("nope", { status: postStatus });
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

function deps(store: MemoryStore, now = NOW): RequestReviewDeps {
  return {
    store,
    config,
    rest: new DiscordRest("bot-token"),
    credentials: new CredentialProvider(secrets),
    now: () => now,
  };
}

function raw(over: Record<string, string> = {}): Record<string, string> {
  return { url: URL_OK, urgency: "inCycle", note: "", ...over };
}

describe("requestReview", () => {
  let store: MemoryStore;
  beforeEach(() => { store = new MemoryStore(config, publisher()); });

  it("returns created and posts once for a new PR", async () => {
    const outcome = await requestReview({ raw: raw(), requester: JOLIE, channelId: CHANNEL }, deps(store));

    expect(outcome).toEqual({ kind: "created", slug: SLUG, title: "Fix marker parsing", posted: true, postFailedStatus: null });
    expect(postedTo).toEqual([CHANNEL]);
    expect((await store.readState()).records[SLUG]?.messageId).toBe("posted-1");
  });

  it("returns updated for a PR already on the list", async () => {
    await requestReview({ raw: raw(), requester: JOLIE, channelId: CHANNEL }, deps(store));
    const outcome = await requestReview(
      { raw: raw({ urgency: "blocking", note: "demo" }), requester: JOLIE, channelId: CHANNEL },
      deps(store, NOW + 60_000),
    );

    expect(outcome.kind).toBe("updated");
    expect((await store.readState()).records[SLUG]?.requestCount).toBe(2);
  });

  it("validates before it requires a requester", async () => {
    // The order `reject()` relies on: a bad submission is answered as bad even
    // when there is nobody to attribute it to, and no network is touched.
    const outcome = await requestReview(
      { raw: raw({ urgency: "bogus" }), requester: null, channelId: CHANNEL },
      deps(store),
    );

    expect(outcome).toMatchObject({ kind: "rejected", rejection: { reason: "invalid-urgency" } });
    expect(githubSpy).not.toHaveBeenCalled();
  });

  it("throws when valid input has no requester", async () => {
    await expect(requestReview({ raw: raw(), requester: null, channelId: CHANNEL }, deps(store))).rejects.toThrow();
    expect(githubSpy).not.toHaveBeenCalled();
  });

  it("reports the post status when the channel post fails", async () => {
    postStatus = 500;
    const outcome = await requestReview({ raw: raw(), requester: JOLIE, channelId: CHANNEL }, deps(store));

    expect(outcome).toMatchObject({ kind: "created", posted: false, postFailedStatus: 500 });
    expect((await store.readState()).records[SLUG]).toBeDefined();
  });

  it("reports posted: false, and posts nothing, when the record is gone on read-back", async () => {
    // A tick can mutate or purge the record between the upsert and readState.
    const real = store.readState.bind(store);
    vi.spyOn(store, "readState").mockImplementation(async () => {
      const state = await real();
      return { ...state, records: {} };
    });
    const outcome = await requestReview({ raw: raw(), requester: JOLIE, channelId: CHANNEL }, deps(store));

    expect(outcome).toMatchObject({ kind: "created", posted: false, postFailedStatus: null });
    expect(postedTo).toEqual([]);
  });

  it.each([
    {
      name: "merged",
      setup: () => { snapshot = { ...OPEN_SNAPSHOT, state: "MERGED", merged: true }; },
      rejection: { reason: "merged" },
    },
    {
      name: "closed",
      setup: () => { snapshot = { ...OPEN_SNAPSHOT, state: "CLOSED", merged: false }; },
      rejection: { reason: "closed" },
    },
    {
      name: "not-found",
      setup: () => { githubResult = { snapshots: new Map(), notFound: [SLUG], failedGroups: [], subrequests: 1 }; },
      rejection: { reason: "not-found", slug: SLUG },
    },
    {
      name: "credential",
      setup: () => { githubResult = { snapshots: new Map(), notFound: [], failedGroups: ["public"], subrequests: 1 }; },
      rejection: { reason: "credential", slug: SLUG },
    },
  ])("rejects $name exactly as the modal does", async ({ setup, rejection }) => {
    setup();
    const outcome = await requestReview({ raw: raw(), requester: JOLIE, channelId: CHANNEL }, deps(store));

    expect(outcome).toEqual({ kind: "rejected", rejection, values: { url: URL_OK, urgency: "inCycle", note: "" } });
    expect(Object.keys((await store.readState()).records)).toHaveLength(0);
    expect(postedTo).toEqual([]);
  });

  it("never touches the retry stash", async () => {
    // Stashing is the modal's "Fix and retry" convenience and lives in the
    // adapter's `reject()`; a caller with no modal to reopen must not leave
    // entries behind.
    await requestReview({ raw: raw({ urgency: "bogus" }), requester: JOLIE, channelId: CHANNEL }, deps(store));
    expect((await store.readState()).meta.retryStash).toEqual({});
  });
});
