import { ConfigError, type Config } from "../../config/config.js";
import { hashApiKey, isWellFormedApiKey } from "../core/apiKey.js";
import { apiRejectionMessage } from "../core/render/rejection.js";
import { displayName } from "../discord/rest.js";
import { jsonResponse } from "./json.js";
import { requestReview, type RequestReviewDeps, type RequestOutcome, type Requester } from "./requestReview.js";

export interface ApiRequestDeps extends Omit<RequestReviewDeps, "config"> {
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
 * For a throw from `requestReview` itself: the record may already be written,
 * so the message says so and points at /review-list rather than inviting a
 * blind retry.
 */
const API_INTERNAL_ERROR_MESSAGE =
  "Something went wrong while recording that request, and the bot cannot tell how far it got. The PR may already be tracked; check /review-list before requesting it again.";

/** One text for a missing, malformed and unknown key alike, so the answer never
 *  tells a caller which of the three it was. */
export const API_UNKNOWN_KEY_MESSAGE =
  "Unknown or missing key. Run /review-key in Discord, replace PR_REVIEW_BOT_KEY in ~/.claude/settings.json with the new key, then restart Claude Code.";

/** For a member who is timed out. The key is kept: a timeout ends on its own,
 *  and the owner did nothing to the key. */
export function apiTimedOutMessage(until: number): string {
  return `You are timed out in the server until ${new Date(until).toISOString()}, so the bot will not post review requests for you until then. Your key still works once the timeout ends.`;
}

export const API_MEMBER_GONE_MESSAGE =
  "You are no longer in the server, so your key was removed. Once you are back in the server, run /review-key in Discord for a new one.";

/**
 * For a throw before `requestReview` ran: a config that failed to load, or a
 * store error while checking or revoking the key. Nothing was recorded or
 * posted, so unlike the 500 it is safe to send again; 503 because a later try
 * may succeed once the operator fixes it.
 */
const API_NOT_RECORDED_MESSAGE =
  "Something went wrong before the request was recorded. Nothing was posted; try again later.";

// Every answer from this route is JSON, so a client can always parse it.
function apiError(message: string, status: number, headers: Record<string, string> = {}): Response {
  return jsonResponse({ result: "error", message }, status, headers);
}

/** The 405 for any method but POST, in the same JSON shape as every other
 *  answer from this route. */
export function apiMethodNotAllowed(): Response {
  return apiError("Use POST.", 405, { Allow: "POST" });
}

/**
 * The 500, with a log line so the operator has something to find: the modal
 * path rethrows to the runtime, but this route must answer JSON, so it cannot.
 * Logs the error's name and message only, never anything from the request (the
 * key is in its headers). A `ConfigError` is skipped because `channelConfig`
 * has already logged it.
 */
function apiInternalError(e: unknown): Response {
  logApiError(e);
  return apiError(API_INTERNAL_ERROR_MESSAGE, 500);
}

/** The 503 for a throw before anything was recorded (see
 *  `API_NOT_RECORDED_MESSAGE`), logged the same way as the 500. */
export function apiNotRecordedError(e: unknown): Response {
  logApiError(e);
  return apiError(API_NOT_RECORDED_MESSAGE, 503);
}

function logApiError(e: unknown): void {
  if (!(e instanceof ConfigError)) {
    console.error(JSON.stringify({ apiRequestError: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }));
  }
}

/** The key from `Authorization: Bearer <key>`, or null when it is missing or
 *  not shaped like one of ours. */
function bearerKey(authorization: string | null): string | null {
  // The scheme is case-insensitive (RFC 9110 §11.1).
  const match = /^Bearer (\S+)$/i.exec(authorization ?? "");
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

type MemberCheck =
  | { kind: "member"; name: string }
  | { kind: "timed-out"; until: number }
  | { kind: "gone" }
  | { kind: "unknown" };

/** The end of the member's timeout, or null when they are not timed out now.
 *  A time that does not parse is treated as no timeout: Discord documents an
 *  ISO 8601 time or null here, and refusing on garbage would lock someone out
 *  over a field we failed to read. */
function timeoutEnd(until: string | null | undefined, now: number): number | null {
  if (until === null || until === undefined) return null;
  const end = Date.parse(until);
  return Number.isFinite(end) && end > now ? end : null;
}

async function checkMember(userId: string, deps: ApiRequestDeps): Promise<MemberCheck> {
  try {
    const member = await deps.rest.getGuildMember(deps.guildId, userId);
    if (member.ok) {
      // A timeout is in the member object this call already fetched, so
      // honouring it costs nothing. Without it, muting someone would stop
      // them typing in the channel but not the bot posting for them.
      const until = timeoutEnd(member.value.communication_disabled_until, deps.now());
      if (until !== null) return { kind: "timed-out", until };
      // The same name as the modal gives, whichever way they asked.
      return { kind: "member", name: displayName(member.value.user) };
    }
    return isUnknownMember(member.status, member.body) ? { kind: "gone" } : { kind: "unknown" };
  } catch {
    // A network failure says nothing about membership either way.
    return { kind: "unknown" };
  }
}

type Fields = { url: string; urgency: string; note: string };

/** Far above any valid body (the URL and note caps are a few hundred
 *  characters), but small enough that parsing never eats the CPU budget. */
export const MAX_BODY_BYTES = 16_384;

/** The body as text, or null once it passes `MAX_BODY_BYTES`. Counts bytes as
 *  they arrive and stops reading at the cap, so a body sent without a
 *  `Content-Length` (or with a false one) is never buffered whole. */
async function readCappedText(request: Request): Promise<string | null> {
  if (request.body === null) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function readFields(request: Request): Promise<Fields | "too-large" | null> {
  // The header turns a large body away unread; the byte count while reading
  // covers a body sent without one.
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_BYTES) return "too-large";
  const text = await readCappedText(request);
  if (text === null) return "too-large";
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { url, urgency, note } = body as Record<string, unknown>;
  if (typeof url !== "string" || typeof urgency !== "string") return null;
  // null as well as absent: many serializers write an optional field as null.
  if (note !== undefined && note !== null && typeof note !== "string") return null;
  return { url, urgency, note: note ?? "" };
}

function outcomeResponse(outcome: RequestOutcome, config: Config): Response {
  if (outcome.kind === "rejected") {
    const { rejection } = outcome;
    // A credential failure is the bot's problem, not the request's: 503 tells
    // the client that the same request may succeed later.
    return jsonResponse(
      { result: "rejected", reason: rejection.reason, message: apiRejectionMessage(rejection, config) },
      rejection.reason === "credential" ? 503 : 422,
    );
  }
  return jsonResponse(
    { result: outcome.kind, pr: outcome.slug, title: outcome.title, posted: outcome.posted },
    outcome.kind === "created" ? 201 : 200,
  );
}

type Admitted = { fields: Fields; requester: Requester; config: Config };

/**
 * `POST /review-request`: the modal's submit path, reached with a per-person
 * key instead of a Discord interaction. It runs the same `requestReview`, so
 * the two entry points cannot drift.
 *
 * The order is the point: the cheap shape check turns garbage away before it
 * costs a hash or a store call; the store call counts the request against the
 * key's limit before anything reaches Discord or GitHub; and membership is
 * checked live on every request, so leaving the server ends the key's use even
 * though it was minted while its owner was in, and a timeout pauses it.
 *
 * Never log the header or the key.
 *
 * A throw before `requestReview` runs is a 503 that says nothing was recorded;
 * only a throw from `requestReview` itself gets the 500 that says it may have.
 */
export async function handleApiReviewRequest(request: Request, deps: ApiRequestDeps): Promise<Response> {
  let admitted: Admitted | Response;
  try {
    admitted = await admit(request, deps);
  } catch (e) {
    return apiNotRecordedError(e);
  }
  if (admitted instanceof Response) return admitted;

  const { fields, requester, config } = admitted;
  try {
    // Handed to `waitUntil` as well as awaited: if the client hangs up mid-way,
    // the runtime still lets the record and its post finish rather than
    // cutting the submit off half-done. The `waitUntil` copy swallows a
    // rejection because the await below already answers and logs it; passing
    // the bare promise would report the same failure a second time.
    const work = requestReview({ raw: fields, requester, channelId: config.digestChannelId }, { ...deps, config });
    deps.waitUntil(work.catch(() => {}));
    return outcomeResponse(await work, config);
  } catch (e) {
    return apiInternalError(e);
  }
}

/** Everything before the request is recorded: the key, its limit, membership,
 *  the config and the body. Answers a refusal as a `Response`. */
async function admit(request: Request, deps: ApiRequestDeps): Promise<Admitted | Response> {
  const key = bearerKey(request.headers.get("Authorization"));
  if (key === null) return apiError(API_UNKNOWN_KEY_MESSAGE, 401);

  const hash = await hashApiKey(key);
  const use = await deps.store.useApiKey(hash, deps.now());
  if (use.kind === "unknown") return apiError(API_UNKNOWN_KEY_MESSAGE, 401);
  if (use.kind === "limited") {
    // At least 1: `Retry-After: 0` invites an immediate retry the window
    // would still refuse.
    const seconds = Math.max(1, Math.ceil(use.retryAfterMs / 1000));
    const minutes = Math.max(1, Math.ceil(use.retryAfterMs / 60_000));
    const wait = minutes === 1 ? "1 minute" : `${minutes} minutes`;
    return apiError(`Too many requests for this key. Try again in ${wait}.`, 429, {
      "Retry-After": String(seconds),
    });
  }

  const member = await checkMember(use.userId, deps);
  if (member.kind === "gone") {
    await deps.store.revokeApiKey(hash);
    return apiError(API_MEMBER_GONE_MESSAGE, 403);
  }
  if (member.kind === "timed-out") return apiError(apiTimedOutMessage(member.until), 403);
  if (member.kind === "unknown") {
    return apiError(
      "The bot could not confirm you are in the server right now. Nothing was posted; try again shortly. This attempt still counts toward your hourly limit.",
      503,
    );
  }

  const config = deps.config();

  const fields = await readFields(request);
  if (fields === "too-large") {
    return apiError("The request body is too large. Send only url, urgency and an optional note.", 413);
  }
  if (fields === null) {
    return apiError("Send JSON with string url and urgency, and an optional string note.", 400);
  }
  return { fields, requester: { id: use.userId, name: member.name }, config };
}
