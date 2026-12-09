import type { Config } from "../../config/config.js";
import type { PrRecord, RequestFields } from "../core/record.js";
import { renderRequestMessage } from "../core/render/request.js";
import { NOTE_MAX_LENGTH, validateSubmission, type SubmitRejection, type SubmittedValues } from "../core/submit.js";
import { prSlug, type ParsedPr } from "../core/urls.js";
import type { DiscordRest } from "../discord/rest.js";
import type { CredentialProvider } from "../github/credentials.js";
import { fetchSnapshots } from "../github/query.js";
import type { Store } from "../store/types.js";

/**
 * Everything the review-request handlers need. Declared here, beside the
 * shared submit path, so it can name its slice of it without this module and
 * `reviewRequest.ts` importing each other.
 */
export interface RequestDeps {
  store: Store;
  config: Config;
  rest: DiscordRest;
  credentials: CredentialProvider;
  appId: string;
  now: () => number;
  waitUntil: (work: Promise<unknown>) => void;
}

/** What `requestReview` needs: no interaction token, app id or `waitUntil`,
 *  because it never answers Discord itself — its caller turns the outcome into
 *  a reply. */
export type RequestReviewDeps = Pick<RequestDeps, "store" | "config" | "rest" | "credentials" | "now">;

export interface Requester {
  id: string;
  name: string;
}

export type RequestOutcome =
  | { kind: "rejected"; rejection: SubmitRejection; values: SubmittedValues }
  | {
      kind: "created" | "updated";
      slug: string;
      title: string;
      /** True only when the channel message was actually posted. */
      posted: boolean;
      /** Discord's status when the post was refused; null when it was posted,
       *  or when it was never attempted because the record was gone. */
      postFailedStatus: number | null;
    };

/**
 * The submit path proper, shared by every entry point so they cannot drift.
 *
 * Order matters and is load-bearing: offline validation first (no network at
 * all on a bad link), then GitHub, then the record, then the channel post. The
 * record is written BEFORE the post because the stored record is what
 * `renderRequestMessage` renders and the record is where the posted message's id
 * has to go — a cycle that the `setRequestMessageId` command breaks. If the post
 * fails the record survives and the digest still shows it.
 *
 * Rejections are RETURNED, not reported: how to tell the user (and whether to
 * stash their values for a retry) is the caller's business.
 */
export async function requestReview(
  input: { raw: Record<string, string>; requester: Requester | null; channelId: string },
  deps: RequestReviewDeps,
): Promise<RequestOutcome> {
  const now = deps.now();
  const who = input.requester;
  const parse = validateSubmission(input.raw, deps.config);

  if (!parse.ok) {
    return { kind: "rejected", rejection: parse.rejection, values: parse.values };
  }
  if (who === null) {
    // Callers must supply a requester; null is a caller bug, not user input.
    // A silent `return` would leave the caller with no answer to give (the
    // modal's deferral would hang exactly as a thrown `fetch` does). Throwing
    // routes it into the caller's safety net, which at least says something
    // true.
    throw new Error("requestReview: valid submission with no requester");
  }

  const pr: ParsedPr = parse.pr;
  const slug = prSlug(pr);
  const outcome = await fetchSnapshots(deps.credentials, [slug], now);
  const snapshot = outcome.snapshots.get(slug);

  if (snapshot === undefined) {
    // A credential that failed wholesale is a different problem with a different
    // fix, and it is the ONE case GitHub's NOT_FOUND does not swallow.
    const reason: SubmitRejection =
      outcome.failedGroups.length > 0 ? { reason: "credential", slug } : { reason: "not-found", slug };
    return { kind: "rejected", rejection: reason, values: parse.values };
  }
  if (snapshot.merged) {
    return { kind: "rejected", rejection: { reason: "merged" }, values: parse.values };
  }
  if (snapshot.state === "CLOSED") {
    return { kind: "rejected", rejection: { reason: "closed" }, values: parse.values };
  }

  // The modal's own `max_length` bounds a well-behaved client, but the modal is
  // client-side and this is the trust boundary: a stale interaction re-opened
  // across a config or code deploy could still carry a longer note. Clamped
  // here, before it ever reaches the record, so neither the retry stash's
  // 2 MB Durable Object value nor the digest's per-row render budget can be
  // blown by one long entry.
  const trimmedNote = parse.values.note.trim();
  const fields: RequestFields = {
    urgency: parse.values.urgency as RequestFields["urgency"],
    note: trimmedNote === "" ? null : trimmedNote.slice(0, NOTE_MAX_LENGTH),
    requesterId: who.id,
    requesterName: who.name,
    channelId: input.channelId,
    messageId: null,
  };

  const applied = await deps.store.apply(
    [{
      kind: "upsertRequest",
      pr,
      at: now,
      fields,
      title: snapshot.title,
      prAuthorLogin: snapshot.authorLogin,
      isDraft: snapshot.isDraft,
    }],
    { now, rerender: deps.config.immediateDigestRewrite },
  );

  const created = applied.results[0]?.kind === "created";
  const state = await deps.store.readState();
  const record: PrRecord | undefined = state.records[slug];

  // Stays false when the record is gone by the time it is read back (a tick
  // mutated or purged it): nothing was posted, so nobody may claim it was.
  let posted = false;
  let postFailedStatus: number | null = null;
  if (record !== undefined) {
    const post = await deps.rest.postContent(fields.channelId, renderRequestMessage(record, deps.config));
    if (post.ok) {
      posted = true;
      await deps.store.apply([{ kind: "setRequestMessageId", id: slug, messageId: post.value.id }], {
        now,
        rerender: false,
      });
    } else {
      // The record is already stored, so the row is on the list either way.
      // Reported rather than thrown so the caller can say what failed instead of
      // implying nothing happened.
      postFailedStatus = post.status;
    }
  }

  return { kind: created ? "created" : "updated", slug, title: record?.title ?? slug, posted, postFailedStatus };
}
