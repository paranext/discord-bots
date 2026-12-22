# Review requests from Claude Code: design

Date: 2026-11-13
Status: approved 2026-11-13
Builds on: `master` at c2df8e7 (teams retired, schema version 8).

> **Urgency keys have changed since this spec.** The keys are now `blocking`, `inCycle` and `coolDown`. The `soon` and `thisWeek` keys shown in the HTTP contract below are retired: the API and the modal reject them, and they survive only as display labels on records filed under them. See `2026-12-18-shape-up-urgency-levels-design.md`.

## Intent

The team works mainly in Claude Code. Today, asking for a review means leaving Claude Code, opening Discord, running `/review-request` and filling in the modal. We want a developer to be able to say "request a review on this" in Claude Code (or have Claude offer it when a PR is ready) and have it appear in the reviews channel exactly as if they had used the slash command, credited to them.

Success: a teammate installs a plugin once, pastes a key once, and from then on a review request is one sentence and one "yes" inside Claude Code.

## Goals

- An authenticated `POST /review-request` endpoint on the worker that takes the same three fields as the modal (link, urgency, note).
- **Same behaviour as the modal, by construction:** the same offline checks, the same GitHub checks (not found, merged, closed, credential failure), the same create-or-update handling for a PR already on the list, the same channel post. Both paths call one shared function.
- **Per-person keys, self-served:** a new `/review-key` slash command gives the person who runs it a key, shown once, privately. The key identifies them, so the channel post says "requested by @them".
- A Claude Code plugin, hosted in this repo, with a `request-review` skill that any teammate can install.
- **Urgency and note:** the developer can give either or both. Whatever they leave out, Claude fills in with a best guess, then shows a one-line summary and posts only on the developer's yes.
- **Claude may offer, never send, on its own (decided by the maintainer).** When Claude has just opened a PR, or the work in the conversation looks ready for review, it may offer to request one. Nothing is sent without the developer's approval, enforced by Claude Code's permission prompt (see "Approval is enforced").
- Stays inside Cloudflare's free plan with a wide margin.

## Non-goals

- No other API operations (listing, claiming, resolving, stats). Only creating or updating a request.
- No admin UI for keys. There is no list of keys and no revoking someone else's key. Leaving the Discord server is what removes access (see "Membership check").
- No "via Claude" marker on the channel post. Reviewers don't need to know which client asked.
- No publishing to the team's shared Claude library yet. The plugin lives in this repo for now so it changes in step with the endpoint; moving it later needs no bot change.
- No MCP server. A skill that calls `curl` is enough.

## Anti-goals (failure even if it works)

- **The two submit paths drift apart.** If the endpoint ever accepts something the modal rejects, or the reverse, this has failed.
- **Claude pings the channel without the developer's yes.** Every post is confirmed first.
- **Claude marks something Blocking without a concrete reason.** Blocking pings people hardest; a wrong guess there costs the team's trust in the bot.
- **A key works for someone who has left the server.**
- **Plaintext keys stored anywhere on the bot's side**, or a key printed into a Claude transcript or a log.
- **The modal path changes behaviour.** Its existing tests must pass without edits to their assertions.

## Constraints

- **Cloudflare free plan** (checked against Cloudflare's docs on 2026-11-13). Limits reset at 00:00 UTC; going over makes things fail until the reset (Worker: error 1027; Durable Object: operations error), it does not bill.

  | Limit | Free plan | Today (estimate) | Each API request adds |
  |---|---|---|---|
  | Worker requests | 100,000/day | ~288 cron runs + slash commands | 1 |
  | Durable Object requests | 100,000/day | ~1–2k | ~4 (key lookup and rate count, upsert, read, set message id) |
  | Rows written | 100,000/day | small | ~3 |
  | Subrequests per invocation | 50 | cron counts against `SUBREQUEST_CEILING` | ~8–9 (4 DO RPCs, Discord member, possible GitHub token mint, GitHub GraphQL, Discord post) |
  | CPU per invocation | 10 ms | cron is the tightest | about a modal submit |

  The binding risk is CPU per request, not request count. The endpoint does no more CPU work than a modal submit, so it adds no new risk there. The per-key rate limit (below) caps how much any one key can spend.
- **The repo is public.** No keys, channel IDs or worker URLs in committed files, including the plugin. The plugin reads the URL and key from the developer's environment.
- **Durable Object schema rule** (`adr-durable-object-schema-version`): any change to persisted shape bumps a version and adds a migration step.
- **Every OS the team uses.** The key lives somewhere that works on macOS, Linux and Windows.

## Approaches considered

How the endpoint shares the modal's checks:

- **A. Pull the core out of the modal handler (chosen by the maintainer).** `submit()` in `src/handlers/reviewRequest.ts` becomes a Discord-free function that returns an outcome. The modal handler and the HTTP handler each turn that outcome into their own reply. The two cannot drift. Cost: it touches the most heavily tested path in the bot.
- **B. The endpoint builds a fake Discord interaction** and calls the existing `submit()`, capturing the reply. No change to working code, but the endpoint depends on Discord's interaction shape, the retry stash fires for requests that have no retry button, and every future change to the modal path has an invisible second caller. Rejected.
- **C. A separate handler that copies the logic.** The most independent, and exactly how two submit paths come to disagree. Rejected.

How keys are issued:

- **Self-served through `/review-key` (chosen).** Identity comes from Discord, nobody waits on the maintainer, rerunning the command rotates the key.
- **Maintainer-issued, hashes in a Worker secret.** Simpler to build, but the maintainer becomes the bottleneck and keeps a key-to-person mapping by hand. Rejected.

Where the plugin lives:

- **In this repo (chosen for now)**, so it changes in step with the endpoint.
- **The team's shared Claude library.** A good later home; nothing in this design prevents the move.

## Design

### 1. The shared core

Split `src/handlers/reviewRequest.ts` so the submit path is two layers:

- **`requestReview(input, deps): Promise<RequestOutcome>`** — new, Discord-free. Input: the raw `{ url, urgency, note }` strings, the requester `{ id, name } | null`, and the target `channelId`. It runs exactly what `submit()` runs today, in the same order: `validateSubmission`, **then** the missing-requester throw, then `fetchSnapshots`, the merged / closed / not-found / credential rejections, the note trim and clamp, `upsertRequest`, the channel post, `setRequestMessageId`. The requester is nullable and checked only after validation because `submit()` does it in that order today, and `tests/workers/reviewRequest.test.ts` ("offers no retry button when there is no actor…") pins it: an actor-less, offline-invalid submission gets its real rejection, not the failure message. It returns one of:
  - `{ kind: "rejected", rejection: SubmitRejection, values: SubmittedValues }`
  - `{ kind: "created" | "updated", slug, title, postFailedStatus: number | null }`
  It does not reply to anyone and does not touch the retry stash.
- **The modal adapter** (what `submit()` becomes) reads the actor and `channel_id` off the interaction, calls `requestReview`, and maps the outcome to exactly today's replies: `reject()` with its stash and retry button, or the "is on the list" / "Updated your existing request" confirmation with the same `postedNote` text. `finishSubmit`'s safety net stays where it is.

`parseSubmission` splits the same way: a new `validateSubmission(raw: Record<string,string>, config)` holds the checks, and `parseSubmission(components, config)` becomes `validateSubmission(collectValues(components), config)`. The length caps and "Blocking needs a note" rule therefore apply to both paths from one place.

### 2. `POST /review-request`

Routed in `src/index.ts` beside `/interactions`. Synchronous: there is no 3-second budget, so it awaits `requestReview` and answers with the result.

Request:

```
POST /review-request
Authorization: Bearer <key>
Content-Type: application/json

{ "url": "https://github.com/owner/repo/pull/123", "urgency": "soon", "note": "optional" }
```

`urgency` is the level's `key` from `config.urgencies` (`blocking`, `soon`, `thisWeek` today), the same value the modal's select submits.

Order of checks, cheapest and least revealing first:

1. Method is POST, else 405 (the same pattern as `/health`).
2. `Authorization: Bearer prb_…` present and well-formed, else 401 **without touching the Durable Object**, so a scanner costs nothing.
3. One Durable Object call: look up the key's hash and, if found, count this request against its rate limit. Unknown → 401. Over the limit → 429 with `Retry-After`. There is no separate "no keys issued → 404" step: it would cost a DO read on every unauthenticated hit.
4. Membership check (below): 403 or 503.
5. Body is JSON with string `url` and `urgency`, optional string `note`, else 400. (Deliberate, small drift: the modal treats a missing field as `""` and gives a domain rejection; the API answers a malformed body with 400.)
6. `requestReview(...)` with the key's owner as requester and `config.digestChannelId` as the channel. Valid because `loadConfig` requires the digest channel to be one of `REVIEW_CHANNEL_IDS`, and reaction polling reads `record.channelId`, so claims on the posted message work as usual.

The whole handler is wrapped in one catch that answers JSON 500. `DiscordRest` and `fetchSnapshots` use bare `fetch` and throw on network errors; without the catch, "always JSON" and "fail closed with 503" become a Cloudflare HTML error page.

`requestReview` runs under `ctx.waitUntil` and the handler awaits the same promise for its reply. If the client disconnects mid-request, Cloudflare would otherwise cancel the work partway, leaving a record with no post and a caller who never saw the 500.

**Re-requests clear claims.** As with the modal, requesting a PR already on the list clears the current claim, pings the channel again, and counts as a re-request in the anonymous stats (`markRequested` in `src/core/record.ts`). The API keeps that parity, but a synchronous endpoint invites retries, so the skill must never retry a POST on its own (see the skill).

Responses (always JSON):

| Outcome | Status | Body |
|---|---|---|
| Created | 201 | `{ "result": "created", "pr": slug, "title", "posted": bool }` |
| Updated | 200 | `{ "result": "updated", "pr": slug, "title", "posted": bool }` |
| Rejected (the request's fault) | 422 | `{ "result": "rejected", "reason": SubmitRejection.reason, "message": text }` |
| Rejected `credential` (the bot's fault) | 503 | same shape, `reason: "credential"` |
| Failure after the record may have been written | 500 | `{ "result": "error", "message": "...may already be tracked — check /review-list..." }` |

`posted: false` means the record exists but the channel post failed, mirroring the modal's `postedNote`.

**Rejection text.** The modal's text (`headline()` in `src/core/render/rejection.ts`) is written for the modal: it mentions the form and the modal, lists urgency labels rather than keys, and appends a Discord-markdown echo of what was typed. The modal's text stays as it is. A sibling `apiRejectionMessage(rejection, config)` beside `headline()` gives plain text per reason, using one exhaustive `switch` over `SubmitRejection["reason"]` so a new reason cannot be added to one and missed in the other. `invalid-urgency` lists the valid keys (`blocking`, `soon`, `thisWeek`); `note-required` names which level needs a note.

### 3. Keys

**Format:** `prb_` followed by 32 random bytes, base64url. High entropy, so a single SHA-256 is the right hash (no slow hash needed), and the stored hash is a lookup key, so no constant-time compare is involved.

**Storage:** under its **own Durable Object storage key** (e.g. `apiKeys`) with its own `version` field, not inside `StoreState`:
- `byHash: hash -> { userId, issuedAt, windowStart, windowCount }` and `byUser: userId -> hash`, so a rotation removes the old key.
- Not in `StoreState` because `readState()` is literally `load()`, which `/health`, `/stats` and every renderer use; and because every rate-count write would otherwise re-`put` the whole state blob (all records and stats) inside `blockConcurrencyWhile`.
- The versioned-shape rule of `adr-durable-object-schema-version` applies to this key too: its own version number and its own migration seam from day one.
- **New `Store` methods**, implemented in both `RecordsObject` and `MemoryStore` (and the hand-written fakes in `tests/workers/reviewRequest.test.ts`): `issueApiKey(userId, hash, now)` (replaces any previous key for that user), `useApiKey(hash, now) -> { userId } | { limited, retryAfterMs } | null` (lookup and rate count in one call), `revokeApiKey(hash)`.

**`/review-key`** (new guild slash command, registered in `scripts/register-commands.ts`):
- Guild only. A DM interaction (which carries `user`, not `member`) gets an ephemeral "run this in the server".
- **Gated on `allowedChannelIds`, exactly like `/review-request`** (`isAllowedChannel` in `src/handlers/interactions.ts`). Without the gate, any server member could mint a key from any channel and post into the review channel, including people who can't see it or whom an admin has kept from `/review-request` — the API would accept something the modal rejects. Residual, accepted and recorded in the ADR: a key keeps working if its owner later loses access to the review channel but stays in the server. `adr-command-only-requests` already says this must be revisited if the server ever admits people outside the org.
- Generates a key, stores its hash for the caller (replacing any previous one), and replies ephemerally with the key and the exact block to paste into `~/.claude/settings.json` (worker URL included; the URL comes from the request's own origin, so nothing is committed).
- Says plainly that the key is shown once, that running the command again replaces it, and to treat it like a password.

**Rate limit:** 20 requests per key per fixed hour window (`windowStart` + `windowCount`), counted in the key's own entry; every authenticated request counts, whatever its outcome. A fixed window allows up to 40 across a window edge, which is fine at this scale. Enough for any real workflow; a runaway loop stops long before it dents the daily allowance.

**Membership check:** each POST calls Discord's `GET /guilds/{guild}/members/{userId}` (new `DiscordRest` method; needs no privileged intent, only List Guild Members does). Mapping:
- 200 → proceed. `requesterName` is `user.global_name ?? user.username` from the response, the same expression the modal uses, so a person appears under one name whichever path they used.
- 404 with Discord error code **10007 (Unknown Member)** → 403 "you are no longer in the server", and the key is revoked.
- Anything else — 404 with 10004 (Unknown Guild, i.e. a wrong `DISCORD_GUILD_ID` or the bot removed), 401, 403, 429, a network throw → 503, key kept. Treating every 404 as "left" would delete each person's key as they used it after a misconfiguration.
- Fail closed: posting on someone's behalf without knowing they are still a member is the worse outcome.

### 4. The plugin

Layout in this repo:

```
.claude-plugin/marketplace.json        # lists the one plugin
claude-plugin/
  .claude-plugin/plugin.json
  skills/request-review/SKILL.md
```

Install, once per teammate: add this repo as a plugin marketplace, install the plugin, run `/review-key` in Discord, paste the two values into the `env` block of `~/.claude/settings.json`:

```json
{ "env": { "PR_REVIEW_BOT_URL": "https://<worker>", "PR_REVIEW_BOT_KEY": "prb_..." } }
```

**The `request-review` skill tells Claude to:**

1. Find the PR: a link the developer gave, else `gh pr view --json url,title,body,isDraft` for the current branch. No PR yet → say so and offer to open one; do not request a review of nothing. A draft is posted like any other PR (the modal accepts drafts too), but the confirmation line says "(draft)" so the developer can mark it ready first.
2. Take any urgency and note the developer gave, as given.
3. Fill in what's missing:
   - **Urgency:** `soon` by default. `thisWeek` if the developer signalled no rush. `blocking` only when the conversation names something concrete waiting on it (a release, a teammate, a broken build), and then the note must say what.
   - **Note:** one line from the PR and the conversation, what changed and where to start reading. Under 400 characters (the channel post clips notes at 400).
4. Show one line and wait for a yes: `Requesting review: <title> · Soon · "<note>"`. The developer can edit any part in their reply. If this PR was already requested earlier in the conversation, say that sending again clears any reviewer's claim and pings the channel again.
5. Send it with `curl -sS -H "Authorization: Bearer $PR_REVIEW_BOT_KEY" -H "Content-Type: application/json" --data-binary @- "$PR_REVIEW_BOT_URL/review-request"` fed by a **quoted** heredoc (`<<'PRB_BODY'`), so the shell expands nothing inside the body: quotes, `$` and backslashes in the note reach the bot as written, and Claude only has to produce valid JSON (escaping `"` and `\`, and writing newlines as `\n`). The body is inline rather than in a temp file so that the permission prompt shows exactly what will be sent. The Bash call's description is the summary line. The key is referenced by name only. Never use `-v`/`--trace`, `set -x`, `env`/`printenv`, or echo the variable, even while debugging. Requires a Bash shell (Claude Code on Windows uses Git Bash for this).
6. **Never retry a POST on its own.** A timeout or 500 may already have posted; a retry would clear claims and ping the channel again. Report and stop.
7. Report the result in a sentence: on the list, updated, or the bot's rejection message. On 401 or 403, point to `/review-key`. On 429, say when to retry. On 500 or 503, relay the message verbatim.

**When the skill applies.** Its description covers both a developer asking ("request a review", "put this up for review") and Claude offering: right after Claude opens a PR, or when the conversation's work looks done and pushed, Claude may ask once "Request a review on this?" with its proposed urgency and note. If the developer declines or ignores it, Claude doesn't offer again for that PR in the conversation.

**Approval is enforced.** The plugin ships a `PreToolUse` hook on the Bash tool. When a command sends to `$PR_REVIEW_BOT_URL`/`review-request`, the hook returns `permissionDecision: "ask"` with the summary line (`<title> · Soon · "<note>"`) as the reason. Claude Code's own permission prompt is the approval, so there is one confirmation, not two, and an auto-accepting mode or an allow-list rule on `curl` cannot skip it. Step 4's chat line becomes the proposal the developer can edit; the prompt is the yes. The builder must verify against current Claude Code docs that a hook's `ask` is honoured in every permission mode, including bypass, and that plugin hooks run on Windows (Git Bash); if either fails, the spec's fallback is the chat yes, and the gap is recorded in the README.

Missing env vars → explain the one-time setup instead of trying anything. The setup text says to edit `~/.claude/settings.json` by hand and never to paste the key into a Claude conversation.

Not supported: Claude Code cloud sessions, which don't read user settings.

## Docs to change in the same work

- `docs/setup.md`: registering `/review-key`; the plugin install steps.
- `docs/operations.md`: the new endpoint's status codes; what a 403/503 burst means.
- `docs/architecture.md`: the shared core and the second entry point.
- `docs/architecture-decisions.md`: a new ADR for self-served per-person keys and why the endpoint fails closed on the membership check.
- `README.md`: a short "From Claude Code" section.

## Left to the builder

- Adding a custom secret-scanning pattern for the `prb_` prefix, if the repo's GitHub plan supports custom patterns (the built-in scanner won't recognise it).
- Exact names of the new types and functions.
- Test layout, following `tests/workers/reviewRequest.test.ts` and the existing `/health` auth tests.
- Exact wording of the skill and of `/review-key`'s reply.

## Calls I made (for the maintainer to check)

- Default urgency when nothing is said: **Soon**.
- Approval is Claude Code's permission prompt, raised by a hook in the plugin, every time, even when the developer gave everything.
- Claude offers at most once per PR per conversation.
- No "via Claude" marker on posts.
- Keys in `~/.claude/settings.json` `env`, not an OS keychain.
- Rate limit of 20 per key per fixed hour.
- Membership checked on every request, failing closed if Discord is unreachable; only "Unknown Member" deletes the key.
- No revoke command: rerunning `/review-key` replaces the key, and leaving the server removes it.
- API requests post to the digest channel.
- `/review-key` only works in the review channels, like `/review-request`.
- Drafts are accepted, flagged "(draft)" in the confirmation line.
- The requester's name uses the same expression as the modal (`global_name ?? username`), not the server nickname.
- A bot-side credential failure is a 503, not a 422 rejection.
- API rejection text is its own plain-text wording, kept in one exhaustive switch beside the modal's.

## Answered objections

From the builder check and an adversarial review, 2026-11-13. Folded in above: the requester check's position in the core; key storage under its own key with new `Store` methods; `/review-key`'s channel gate; Discord 404 codes; JSON-safe `curl`; no automatic retries; `waitUntil` for disconnects; the subrequest count; rate-window wording; skipping the DO on unauthenticated hits.

Considered and not acted on:
- **"Blocking needs a concrete reason" rests on the skill's instructions, not the server.** The server still enforces "Blocking needs a note", and the developer sees the urgency in the permission prompt before approving. ("Confirm every post" is now enforced by the hook.)
- **The key is in every subprocess's environment**, including MCP servers and hooks, once it's in `settings.json` `env`. Accepted: it is a low-power key (it can only request reviews, as its owner, 20 an hour), and the alternatives don't work on every OS.
