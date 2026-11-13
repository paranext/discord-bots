import type { Config } from "../../config/config.js";
import { hashApiKey, isWellFormedApiKey } from "../core/apiKey.js";
import { apiRejectionMessage } from "../core/render/rejection.js";
import { requestReview, type RequestCoreDeps, type RequestOutcome } from "./requestReview.js";

export interface ApiRequestDeps extends Omit<RequestCoreDeps, "config"> {
  /** A loader, as on `/interactions`: the channel config is read only once the
   *  caller has proved they hold a key and are in the server, so nobody
   *  outside can learn the deploy is misconfigured or flood the logs with
   *  `configError` lines. */
  config: () => Config;
  guildId: string;
  waitUntil: (work: Promise<unknown>) => void;
}

/** Discord's "Unknown Member". The ONLY answer that proves the key's owner has
 *  left; Unknown Guild (10004), a 5xx or a rate limit says nothing about them,
 *  and revoking on those would sign everyone out over a Discord hiccup. */
const UNKNOWN_MEMBER = 10007;

/**
 * Exported so `index.ts` answers a config failure with the same body: by the
 * time anything throws, the caller cannot know whether the record was written,
 * so the message says so rather than inviting a blind retry.
 */
export const API_INTERNAL_ERROR_MESSAGE =
  "Something went wrong while recording that request, and the bot cannot tell how far it got. The PR may already be tracked; check /review-list before requesting it again.";

/** Every answer from this route is JSON, so a client can always parse it. */
export function apiJson(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function apiError(message: string, status: number, headers: Record<string, string> = {}): Response {
  return apiJson({ result: "error", message }, status, headers);
}

export function apiInternalError(): Response {
  return apiError(API_INTERNAL_ERROR_MESSAGE, 500);
}

/** The key from `Authorization: Bearer <key>`, or null when it is missing or
 *  not shaped like one of ours. */
function bearerKey(authorization: string | null): string | null {
  const match = /^Bearer (\S+)$/.exec(authorization ?? "");
  if (match === null) return null;
  const key = match[1]!;
  return isWellFormedApiKey(key) ? key : null;
}

/** Only a 404 whose body is Discord's Unknown Member error. A body that is not
 *  JSON (a proxy's HTML page, say) proves nothing, so it is not 10007. */
function isUnknownMember(status: number, body: string): boolean {
  if (status !== 404) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === "object" && parsed !== null && (parsed as { code?: unknown }).code === UNKNOWN_MEMBER;
  } catch {
    return false;
  }
}

type MemberCheck = { kind: "member"; name: string } | { kind: "gone" } | { kind: "unknown" };

async function checkMember(userId: string, deps: ApiRequestDeps): Promise<MemberCheck> {
  try {
    const member = await deps.rest.getGuildMember(deps.guildId, userId);
    if (member.ok) {
      // The same expression as the modal, so one person shows under one name
      // whichever way they asked. Never the server nickname.
      const user = member.value.user;
      return { kind: "member", name: user.global_name ?? user.username };
    }
    return isUnknownMember(member.status, member.body) ? { kind: "gone" } : { kind: "unknown" };
  } catch {
    // A network failure says nothing about membership either way.
    return { kind: "unknown" };
  }
}

type Fields = { url: string; urgency: string; note: string };

async function readFields(request: Request): Promise<Fields | null> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { url, urgency, note } = body as Record<string, unknown>;
  if (typeof url !== "string" || typeof urgency !== "string") return null;
  if (note !== undefined && typeof note !== "string") return null;
  return { url, urgency, note: note ?? "" };
}

function outcomeResponse(outcome: RequestOutcome, config: Config): Response {
  if (outcome.kind === "rejected") {
    const { rejection } = outcome;
    // A credential failure is the bot's problem, not the request's: 503 tells
    // the client that the same request may succeed later.
    return apiJson(
      { result: "rejected", reason: rejection.reason, message: apiRejectionMessage(rejection, config) },
      rejection.reason === "credential" ? 503 : 422,
    );
  }
  return apiJson(
    { result: outcome.kind, pr: outcome.slug, title: outcome.title, posted: outcome.postFailedStatus === null },
    outcome.kind === "created" ? 201 : 200,
  );
}

/**
 * `POST /review-request`: the modal's submit path, reached with a per-person
 * key instead of a Discord interaction. It runs the same `requestReview`, so
 * the two entry points cannot drift.
 *
 * The order is the point: the cheap shape check turns garbage away before it
 * costs a hash or a store call; the store call counts the request against the
 * key's limit before anything reaches Discord or GitHub; and membership is
 * checked live on every request, so leaving the server ends the key's use even
 * though it was minted while its owner was in. Never log the header or the key.
 */
export async function handleApiReviewRequest(request: Request, deps: ApiRequestDeps): Promise<Response> {
  try {
    const key = bearerKey(request.headers.get("Authorization"));
    if (key === null) return apiError("Unknown or missing key. Run /review-key in Discord.", 401);

    const hash = await hashApiKey(key);
    const use = await deps.store.useApiKey(hash, deps.now());
    if (use.kind === "unknown") return apiError("Unknown or missing key. Run /review-key in Discord.", 401);
    if (use.kind === "limited") {
      const seconds = Math.ceil(use.retryAfterMs / 1000);
      const minutes = Math.max(1, Math.ceil(use.retryAfterMs / 60_000));
      const wait = minutes === 1 ? "1 minute" : `${minutes} minutes`;
      return apiError(`Too many requests for this key. Try again in ${wait}.`, 429, {
        "Retry-After": String(seconds),
      });
    }

    const member = await checkMember(use.userId, deps);
    if (member.kind === "gone") {
      await deps.store.revokeApiKey(hash);
      return apiError("You are no longer in the server, so your key was removed.", 403);
    }
    if (member.kind === "unknown") {
      return apiError(
        "The bot could not confirm you are in the server right now. Nothing was posted; try again shortly.",
        503,
      );
    }

    // Inside the outer try, so a `ConfigError` still answers the JSON 500.
    const config = deps.config();

    const fields = await readFields(request);
    if (fields === null) {
      return apiError("Send JSON with string url and urgency, and an optional string note.", 400);
    }

    // Handed to `waitUntil` as well as awaited: if the client hangs up mid-way,
    // the runtime still lets the record and its post finish rather than
    // cutting the submit off half-done.
    const work = requestReview(
      { raw: fields, requester: { id: use.userId, name: member.name }, channelId: config.digestChannelId },
      { ...deps, config },
    );
    deps.waitUntil(work);
    return outcomeResponse(await work, config);
  } catch {
    return apiInternalError();
  }
}
