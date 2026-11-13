# Review Requests from Claude Code Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a teammate request a review from Claude Code through an authenticated `POST /review-request`, using a per-person key from a new `/review-key` slash command, with a plugin that makes Claude Code's permission prompt the approval.

**Architecture:** The modal's submit path is split into a Discord-free core, `requestReview`, that both the modal adapter and the new HTTP handler call. Keys are stored as SHA-256 hashes under their own Durable Object storage key, behind three new `Store` methods. A plugin in this repo ships a `request-review` skill and a `PreToolUse` hook.

**Tech Stack:** TypeScript 6, Cloudflare Workers and a SQLite-backed Durable Object, vitest 4 with `@cloudflare/vitest-plugin` (projects `core` and `workers`), Claude Code plugin (skill and hook).

**Spec:** `docs/superpowers/specs/2026-11-13-claude-review-requests-design.md`

## Global Constraints

- Every existing test passes with **no edits to its assertions**. Setup changes (for example, adding the new `Store` methods to hand-written fakes) are allowed.
- Nothing deploy-specific is committed: no keys, channel IDs, guild IDs or worker URLs, including in the plugin.
- Key format: `prb_` followed by 32 random bytes, base64url without padding (43 characters). Stored hash: SHA-256, lowercase hex.
- Rate limit: 20 requests per key per fixed window of 1 hour. Every authenticated request counts.
- `requesterName` = `user.global_name ?? user.username`, the same expression as the modal.
- Only Discord error code `10007` on Get Guild Member revokes a key. Every other failure gives 503 and keeps the key.
- Every response from `POST /review-request` is JSON, including 500s.
- Run before every commit: `npm run typecheck && npm run lint && npm test`. Expected: all pass. Coverage thresholds for `src/core/**` (95%) still hold.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A note containing `"`, `'`, `$`, a backslash and a newline** arrives in the stored record exactly as sent (trimmed). The test is in Task 7.
2. **Discord's member lookup throws** (a network error rather than a status code). The caller gets a JSON 503, not Cloudflare's HTML error page, and the key is kept. The test is in Task 7.
3. **The same person runs `/review-key` twice.** The first key stops working (401) and the second works. The test is in Task 3.
4. **The rate-limit window edge.** The 21st request in a window gets 429 with `Retry-After` in seconds. The first request after the window ends gets through. The test is in Task 3.
5. **A wrong `DISCORD_GUILD_ID`** (Discord answers 404 with code 10004). The caller gets 503 and the key is not revoked. The test is in Task 7.

---

### Task 1: Split validation out of `parseSubmission`

**Files:**
- Modify: `src/core/submit.ts`
- Test: `tests/core/submit.test.ts`

**Interfaces:**
- Produces: `validateSubmission(raw: Record<string, string>, config: Config): SubmitParse`. `parseSubmission(components, config)` becomes `validateSubmission(collectValues(components), config)`.

- [ ] **Step 1: Write the failing tests** in `tests/core/submit.test.ts`, in a new `describe("validateSubmission")`:
  - `it("accepts a plain object with the three field ids")`: `validateSubmission({ url: "https://github.com/o/r/pull/1", urgency: "soon", note: "" }, config)` → `ok: true`, `pr.number === 1`.
  - `it("treats missing keys as empty strings, like the modal")`: `validateSubmission({}, config)` → `{ ok: false, rejection: { reason: "invalid-urgency" } }`, `values` equal to `{ url: "", urgency: "", note: "" }`.
  - `it("gives the same result as parseSubmission for the same values")`: for each existing fixture in the file's `parseSubmission` cases, `validateSubmission(collectValues(c), config)` deep-equals `parseSubmission(c, config)`.
- [ ] **Step 2: Run** `npx vitest run --project=core tests/core/submit.test.ts`. Expected: FAIL, because `validateSubmission` is not exported.
- [ ] **Step 3: Implement** `validateSubmission`. Move the body of `parseSubmission` into it unchanged, reading `raw` in place of the result of `collectValues`.
- [ ] **Step 4: Run** the same command. Expected: PASS, with every existing `parseSubmission` test untouched.
- [ ] **Step 5: Commit** with the message `refactor: validateSubmission takes plain values`.

### Task 2: Extract the Discord-free `requestReview` core

**Files:**
- Create: `src/handlers/requestReview.ts`
- Modify: `src/handlers/reviewRequest.ts` (`submit()` becomes the adapter)
- Test: `tests/workers/requestReview.test.ts`. Its setup mirrors `tests/workers/reviewRequest.test.ts`: the same `vi.mock` of `fetchSnapshots`, the stubbed `fetch` for Discord posts, and `MemoryStore`.

**Interfaces:**
- Consumes: `validateSubmission` (Task 1).
- Produces:
  ```ts
  export interface Requester { id: string; name: string }
  export type RequestCoreDeps = Pick<RequestDeps, "store" | "config" | "rest" | "credentials" | "now">;
  export type RequestOutcome =
    | { kind: "rejected"; rejection: SubmitRejection; values: SubmittedValues }
    | { kind: "created" | "updated"; slug: string; title: string; postFailedStatus: number | null };
  export function requestReview(
    input: { raw: Record<string, string>; requester: Requester | null; channelId: string },
    deps: RequestCoreDeps,
  ): Promise<RequestOutcome>;
  ```
  `RequestDeps` stays exported from `reviewRequest.ts`. Move it into `requestReview.ts` and re-export it if the import cycle requires that. `title` is `record?.title ?? slug`.

- [ ] **Step 1: Write the failing tests** in `tests/workers/requestReview.test.ts`:
  - `it("returns created and posts once for a new PR")`: outcome `{ kind: "created", slug: SLUG, title: "Fix marker parsing", postFailedStatus: null }`, with one Discord post to `channelId`.
  - `it("returns updated for a PR already on the list")`: run twice. The second outcome is `kind: "updated"`, and the record's `requestCount` is 2.
  - `it("validates before it requires a requester")`: with `requester: null` and `urgency: "bogus"`, the outcome is `{ kind: "rejected", rejection: { reason: "invalid-urgency" } }` and `githubSpy` is not called.
  - `it("throws when valid input has no requester")`: with `requester: null` and valid values, the promise rejects.
  - `it("reports the post status when the channel post fails")`: with the post stubbed to 500, `postFailedStatus` is 500 and the record exists.
  - `it("rejects merged, closed, not-found and credential exactly as the modal does")`: one `it.each` row per reason, matching `reviewRequest.test.ts`'s cases.
  - `it("never touches the retry stash")`: after a rejection, `meta.retryStash` is still `{}`.
- [ ] **Step 2: Run** `npx vitest run --project=workers tests/workers/requestReview.test.ts`. Expected: FAIL, because the module does not exist.
- [ ] **Step 3: Implement** `requestReview` by moving `submit()`'s body into it, in the same order: validate, then throw if `requester === null`, then `fetchSnapshots`, the rejections, the note clamp, `upsertRequest`, the post, and `setRequestMessageId`. Where `submit()` called `reject()` or `editReply`, `requestReview` returns an outcome instead. Then rewrite `submit()` as the adapter:
  - `requestReview({ raw: collectValues(interaction.data?.components), requester: actorOf(interaction), channelId: interaction.channel_id ?? deps.config.digestChannelId }, deps)`
  - `rejected` → `reject(interaction, rejection, values, deps)`
  - `created` / `updated` → today's exact confirmation strings, with today's `postedNote` built from `postFailedStatus`.
- [ ] **Step 4: Run** `npx vitest run --project=workers tests/workers/requestReview.test.ts tests/workers/reviewRequest.test.ts tests/workers/interactions.test.ts`. Expected: PASS, with **no assertion edits** in the existing files.
- [ ] **Step 5: Commit** with the message `refactor: extract requestReview core from the modal submit path`.

### Task 3: Key primitives and key storage

**Files:**
- Create: `src/core/apiKey.ts`, `src/store/apiKeys.ts`
- Modify: `src/store/types.ts` (the `Store` interface), `src/store/do.ts`, `src/store/memory.ts`, `config/config.ts`, and the hand-written `Store` fakes in `tests/workers/*.test.ts` (setup only)
- Test: `tests/core/apiKey.test.ts`, `tests/store/apiKeys.test.ts`, and `tests/workers/do.test.ts` (new `it`s)

**Interfaces:**
- Produces (`src/core/apiKey.ts`):
  - `API_KEY_PREFIX = "prb_"`
  - `generateApiKey(): string`, using `crypto.getRandomValues` over 32 bytes, base64url without padding.
  - `hashApiKey(key: string): Promise<string>`, giving SHA-256 as lowercase hex through `crypto.subtle`.
  - `isWellFormedApiKey(value: string): boolean`, checking `/^prb_[A-Za-z0-9_-]{43}$/`.
- Produces (`config/config.ts`): `apiRateLimit: { perWindow: number; windowMs: number }`, with the default `{ perWindow: 20, windowMs: HOUR }`.
- Produces (`src/store/apiKeys.ts`, pure):
  ```ts
  export const API_KEYS_STORAGE_KEY = "apiKeys";
  export interface ApiKeyEntry { userId: string; issuedAt: number; windowStart: number; windowCount: number }
  export interface ApiKeyState { version: 1; byHash: Record<string, ApiKeyEntry>; byUser: Record<string, string> }
  export type ApiKeyUse = { kind: "ok"; userId: string } | { kind: "limited"; retryAfterMs: number } | { kind: "unknown" };
  export function emptyApiKeys(): ApiKeyState;
  export function migrateApiKeys(stored: unknown): ApiKeyState; // undefined → empty; version 1 → as-is; the seam for later versions
  export function issueKey(s: ApiKeyState, userId: string, hash: string, now: number): ApiKeyState;
  export function useKey(s: ApiKeyState, hash: string, now: number, limit: Config["apiRateLimit"]): { state: ApiKeyState; result: ApiKeyUse };
  export function revokeKey(s: ApiKeyState, hash: string): ApiKeyState;
  ```
- Produces (the `Store` interface, implemented in `RecordsObject` and `MemoryStore`):
  - `issueApiKey(userId: string, hash: string, now: number): Promise<void>`
  - `useApiKey(hash: string, now: number): Promise<ApiKeyUse>`
  - `revokeApiKey(hash: string): Promise<void>`

  In `RecordsObject`, each method is one `blockConcurrencyWhile` that loads `API_KEYS_STORAGE_KEY` through `migrateApiKeys`, applies the pure function, and puts the result back. `useApiKey` skips the put when the result is `unknown`. None of these reads or writes `STATE_KEY`, and `readState()` stays unchanged.

- [ ] **Step 1: Write the failing tests.**
  - In `tests/core/apiKey.test.ts`:
    - A generated key matches the well-formed regex.
    - Two generated keys differ.
    - `hashApiKey("prb_x")` equals a known SHA-256 hex value. Compute it once in the test with `node:crypto` `createHash`.
    - `isWellFormedApiKey` rejects `""`, `"prb_short"` and a valid-length key with the wrong prefix.
  - In `tests/store/apiKeys.test.ts`:
    - `it("issuing again for the same user drops the old hash")`, which is Review Focus 3: after a second issue, the old hash gives `unknown` and the new one gives `ok`.
    - `it("counts 20 in a window and limits the 21st")`, which is Review Focus 4: the 21st call at `now = start + 10 min` gives `{ kind: "limited", retryAfterMs: 50 * 60_000 }`.
    - `it("opens a new window after windowMs")`: a call at `start + HOUR` gives `ok`, and `windowCount` is 1.
    - `it("revoke removes both indexes")`.
    - `it("migrates undefined to empty")`.
  - In `tests/workers/do.test.ts`:
    - `it("keeps api keys out of readState")`: after `issueApiKey`, `JSON.stringify(await stub.readState())` does not contain the hash.
    - `it("persists api keys across stub calls")`.
- [ ] **Step 2: Run** `npx vitest run tests/core/apiKey.test.ts tests/store/apiKeys.test.ts tests/workers/do.test.ts`. Expected: FAIL, because the modules are missing.
- [ ] **Step 3: Implement** the two modules, the config field, and the three `Store` methods in both stores. Add no-op or throwing versions of the three methods to every hand-written `Store` fake that `npm run typecheck` flags.
- [ ] **Step 4: Run** `npm run typecheck && npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with the message `feat: per-person API key storage with a fixed-window rate limit`.

### Task 4: Plain-text rejection messages for the API

**Files:**
- Modify: `src/core/render/rejection.ts`
- Test: `tests/core/render/rejection.test.ts`

**Interfaces:**
- Produces: `apiRejectionMessage(rejection: SubmitRejection, config: Config): string`, implemented as one exhaustive `switch` with a `never` check in its default branch. `headline()` and `renderRejection()` stay unchanged.

- [ ] **Step 1: Write the failing tests.** Use one `it.each` with these exact expected strings, where `KEYS` is `config.urgencies.map(u => u.key).join(", ")`:
  - `not-a-pr`: `"That is not a GitHub pull request link. Use the https://github.com/owner/repo/pull/123 form."`
  - `url-too-long`: `` `The link is longer than ${URL_MAX_LENGTH} characters. Send the plain https://github.com/owner/repo/pull/123 form.` ``
  - `invalid-urgency`: `` `Unknown urgency. Use one of: ${KEYS}.` ``
  - `note-required`: `"Blocking needs a note saying what is blocked."`. The label comes from the level that has `requiresNote` set.
  - `merged`: `"That PR is already merged, so there is nothing to review."`
  - `closed`: `"That PR is closed, so there is nothing to review."`
  - `not-found` (slug `o/r/1`): `"The bot could not read o/r/1: the PR does not exist or the bot cannot see it."`
  - `credential` (slug `o/r/1`): `"The bot's GitHub credential is failing, so it could not check o/r/1. Nothing was recorded; this needs the bot's maintainer."`
  - Also: no message contains `"modal"`, `"form"` or a backtick.
- [ ] **Step 2: Run** `npx vitest run --project=core tests/core/render/rejection.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `apiRejectionMessage`.
- [ ] **Step 4: Run** the same command. Expected: PASS, and the existing snapshots are unchanged.
- [ ] **Step 5: Commit** with the message `feat: plain-text rejection messages for the API`.

### Task 5: `DiscordRest.getGuildMember`

**Files:**
- Modify: `src/discord/rest.ts`
- Test: `tests/workers/rest.test.ts`

**Interfaces:**
- Produces: `getGuildMember(guildId: string, userId: string): Promise<RestResult<{ user: DiscordUser }>>`, which goes through `call("GET", \`/guilds/${guildId}/members/${userId}\`)`. Like every `call`, it can throw on network failure. Catching that is the caller's job (Task 7).

- [ ] **Step 1: Write the failing tests** (stub `fetch` as the file already does):
  - The request is a GET to `https://discord.com/api/v10/guilds/g1/members/u1` with the `Bot` authorization header.
  - A 200 body gives `{ ok: true, value: { user } }`.
  - A 404 body `{"code":10007}` gives `{ ok: false, status: 404, body }`.
- [ ] **Step 2: Run** `npx vitest run --project=workers tests/workers/rest.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the method.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** with the message `feat: DiscordRest.getGuildMember`.

### Task 6: The `/review-key` slash command

**Files:**
- Create: `src/handlers/reviewKey.ts`
- Modify: `src/handlers/interactions.ts` (routing, plus `origin` in `InteractionEntryDeps`), `src/index.ts` (pass `origin: url.origin`), `scripts/register-commands.ts`
- Test: `tests/workers/reviewKey.test.ts`, and `tests/workers/interactions.test.ts` (new `it`s)

**Interfaces:**
- Consumes: `generateApiKey` and `hashApiKey` (Task 3), and `Store.issueApiKey` (Task 3).
- Produces: `handleReviewKey(interaction: { member?: { user: DiscordUser } }, deps: { store: Store; now: () => number; origin: string }): Promise<InteractionResponse>`.
- Registration: `{ name: "review-key", description: "Get a key for requesting reviews from Claude Code, privately", type: 1 }`, added to `commands`.
- Routing in `handleInteraction`, for `data.name === "review-key"`:
  - With no `member` (a DM), reply `ephemeral("Run `/review-key` in the server, in a review channel.")`.
  - Otherwise apply the same `isAllowedChannel` gate as `review-request`, with the same `notAllowedChannel` reply.
  - Otherwise call `handleReviewKey`.

- [ ] **Step 1: Write the failing tests.**
  - In `reviewKey.test.ts`:
    - `it("stores the hash, never the key")`: after the call, `store.useApiKey(await hashApiKey(key), now)` gives `ok` with the caller's id, where `key` is pulled from the reply with `/prb_[A-Za-z0-9_-]{43}/`.
    - `it("replies ephemerally with the exact settings block")`: the content equals the exact copy below, with `<origin>` set to `https://bot.example` and `<key>` set to the generated key, and the flags include `EPHEMERAL_FLAG`.
    - `it("a second run replaces the first key")`: the first key now gives `unknown`.
  - In `interactions.test.ts`:
    - `review-key` from a channel outside `allowedChannelIds` gets the not-allowed reply, and no key is stored.
    - `review-key` with `user` and no `member` gets the DM reply.
- [ ] **Step 2: Run** `npx vitest run --project=workers tests/workers/reviewKey.test.ts tests/workers/interactions.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the handler and the routing. Use this exact reply copy:
  ````text
  Here is your key for requesting reviews from Claude Code. It is shown once, so store it like a password. Running `/review-key` again replaces it.

  Add these two lines to the `env` block of `~/.claude/settings.json` yourself. Don't paste the key into a Claude conversation.
  ```json
  "PR_REVIEW_BOT_URL": "<origin>",
  "PR_REVIEW_BOT_KEY": "<key>"
  ```
  Then install the plugin: see "From Claude Code" in the bot's README.
  ````
- [ ] **Step 4: Run** the same command, then `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** with the message `feat: /review-key issues a per-person key`.

### Task 7: `POST /review-request`

**Files:**
- Create: `src/handlers/apiRequest.ts`
- Modify: `src/index.ts` (route `/review-request`)
- Test: `tests/workers/apiRequest.test.ts` (handler level, with the `MemoryStore` and the mocked `fetchSnapshots` as in Task 2), and `tests/workers/index.test.ts` (routing and the JSON 500)

**Interfaces:**
- Consumes: `requestReview` (Task 2), `Store.useApiKey` and `Store.revokeApiKey` (Task 3), `isWellFormedApiKey` and `hashApiKey` (Task 3), `apiRejectionMessage` (Task 4), and `getGuildMember` (Task 5).
- Produces:
  ```ts
  export interface ApiRequestDeps extends RequestCoreDeps { guildId: string; waitUntil: (work: Promise<unknown>) => void }
  export function handleApiReviewRequest(request: Request, deps: ApiRequestDeps): Promise<Response>;
  ```
  `index.ts` routes `/review-request`. Any method other than POST gets 405. Otherwise it calls `handleApiReviewRequest`, with `config` from `channelConfig(env)` (a `ConfigError` gives the JSON 500), `guildId: env.DISCORD_GUILD_ID`, and `waitUntil` set to `ctx.waitUntil`.

Order of checks (from the spec): a malformed or missing Bearer token gives 401 without touching the store. Then `useApiKey`: `unknown` gives 401, and `limited` gives 429 with `Retry-After: ceil(retryAfterMs/1000)`. Then `getGuildMember`: 200 proceeds; 404 whose body parses to `code === 10007` revokes the key and returns 403; anything else, including a throw, gives 503. Then the body check: invalid JSON, or `url`/`urgency` that aren't strings, or a `note` that isn't a string when present, all give 400. Then `const work = requestReview({ raw: { url, urgency, note: note ?? "" }, requester, channelId: config.digestChannelId }, deps); deps.waitUntil(work); outcome = await work`. One outer `try/catch` around everything returns 500 `{ result: "error", message: "Something went wrong while recording that request, and the bot cannot tell how far it got. The PR may already be tracked; check /review-list before requesting it again." }`.

Response bodies (always `Content-Type: application/json`):
- 401: `{ result: "error", message: "Unknown or missing key. Run /review-key in Discord." }`
- 403: `{ result: "error", message: "You are no longer in the server, so your key was removed." }`
- 429: `{ result: "error", message: "Too many requests for this key. Try again in N minutes." }`
- 503: `{ result: "error", message: "The bot could not confirm you are in the server right now. Nothing was posted; try again shortly." }`
- 400: `{ result: "error", message: "Send JSON with string url and urgency, and an optional string note." }`
- 201 or 200: `{ result: "created" | "updated", pr: slug, title, posted: postFailedStatus === null }`
- 422 (503 when `reason === "credential"`): `{ result: "rejected", reason, message: apiRejectionMessage(...) }`

- [ ] **Step 1: Write the failing tests** in `apiRequest.test.ts`:
  - `it("401s a missing or malformed key without touching the store")`: spy on `store.useApiKey`, and check it was not called.
  - `it("401s an unknown well-formed key")`.
  - `it("429s with Retry-After when the key is over its limit")`.
  - `it("posts and returns 201 with posted: true")`. Check that the record's `requesterId` is the key's owner, `requesterName` comes from `global_name`, and the post went to `config.digestChannelId`.
  - `it("returns 200 updated on a second request")`.
  - `it("revokes the key and 403s on Unknown Member (10007)")`. Afterwards `useApiKey` gives `unknown`.
  - `it("503s and keeps the key on Unknown Guild (10004)")`, which is Review Focus 5.
  - `it("503s as JSON when the member lookup throws")`, which is Review Focus 2.
  - `it("422s a merged PR with the plain-text message")`.
  - `it("503s a credential rejection")`.
  - `it("400s a body that is not JSON or has a non-string note")`.
  - `it("stores a note with quotes, dollar, backslash and newline exactly")`, which is Review Focus 1. Use the note `` `don't "merge" $HOME \\ yet\nsee #12` ``, and check the record's note equals it, trimmed.
  - `it("passes the work to waitUntil")`: the spy receives the same promise.

  In `index.test.ts`:
  - `GET /review-request` gives 405.
  - A POST whose handler throws gives a 500 whose body parses as JSON.
- [ ] **Step 2: Run** `npx vitest run --project=workers tests/workers/apiRequest.test.ts tests/workers/index.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the handler and the route.
- [ ] **Step 4: Run** `npm run typecheck && npm run lint && npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with the message `feat: POST /review-request for per-person keys`.

### Task 8: The Claude Code plugin

**Files:**
- Create:
  - `.claude-plugin/marketplace.json`
  - `claude-plugin/.claude-plugin/plugin.json`
  - `claude-plugin/skills/request-review/SKILL.md`
  - `claude-plugin/hooks/hooks.json`
  - `claude-plugin/hooks/confirm-review-request.sh` (executable)
- Test: `tests/core/pluginHook.test.ts` (the `core` project runs under node, so it can use `child_process.spawnSync("bash", [script], { input })`)

**Interfaces:**
- `marketplace.json`: `name: "pr-review-bot"`, with one plugin `{ name: "pr-review-bot", source: "./claude-plugin", description: "Request PR reviews in the team's review channel from Claude Code" }`. Use the same `name` in `plugin.json`.
- `hooks.json`: a `PreToolUse` hook with matcher `Bash` that runs `${CLAUDE_PLUGIN_ROOT}/hooks/confirm-review-request.sh`.
- The hook script reads the hook JSON from stdin. If the raw input contains the literal `PR_REVIEW_BOT_KEY`, it prints the following and exits 0:
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"This sends a review request to the team's review channel. Check the PR, urgency and note before allowing."}}`
  Otherwise it prints nothing and exits 0. Use plain bash with no `jq`.
- Before writing the hook, the implementer checks the current Claude Code hooks and plugins docs for three things: the hook output field names; whether `ask` is honoured in every permission mode, including bypass; and whether plugin hooks run on Windows. Record the findings in the README section (Task 9). If either guarantee fails, the README says where approval falls back to the chat yes.

- [ ] **Step 1: Write the failing tests** in `pluginHook.test.ts`:
  - Input `{"tool_name":"Bash","tool_input":{"command":"curl -H \"Authorization: Bearer $PR_REVIEW_BOT_KEY\" ..."}}` produces stdout that parses to `permissionDecision === "ask"`, with exit code 0.
  - Input `{"tool_name":"Bash","tool_input":{"command":"ls"}}` produces empty stdout and exit code 0.
  - `marketplace.json`'s plugin `name` equals `plugin.json`'s `name`, and its `source` path exists.
- [ ] **Step 2: Run** `npx vitest run --project=core tests/core/pluginHook.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write** the manifests and the hook script. Then write `SKILL.md`, with this frontmatter:
  - `name: request-review`
  - `description: Request a review of a pull request in the team's review channel. Use when the developer asks to request, put up, or send a PR for review. Also offer it, once per PR per conversation, right after you open a PR or when the work looks done and pushed — but never send without the developer approving the permission prompt.`

  The body covers spec §4 steps 1–7 in order, with the urgency defaults (`soon`, `thisWeek`, and `blocking` only with a concrete reason), the 400-character note, and "(draft)" in the summary line. It also covers:
  - the exact `curl` with the quoted `<<'PRB_BODY'` heredoc and the summary line as the Bash description
  - never retry a POST
  - never use `-v`, `--trace`, `set -x`, `env`/`printenv`, or echo the key
  - how to explain each status code (201, 200, 400, 401, 403, 422, 429, 500, 503)
  - the one-time setup text for when the env vars are missing
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Smoke-test by hand.** Run `claude plugin validate ./claude-plugin`, or the current equivalent from the plugins docs. Expected: valid.
- [ ] **Step 6: Commit** with the message `feat: Claude Code plugin with request-review skill and approval hook`.

### Task 9: Docs

**Files:**
- Modify: `docs/setup.md`, `docs/operations.md`, `docs/architecture.md`, `docs/architecture-decisions.md`, `README.md`

- [ ] **Step 1: Write the docs.**
  - `setup.md`: re-run `npm run register-commands` so `/review-key` is registered, and add the plugin install steps.
  - `operations.md`: what each status code from `/review-request` means. A burst of 503s points to `DISCORD_GUILD_ID` or Discord itself, and a burst of 403s means people left the server.
  - `architecture.md`: two entry points into `requestReview`, and the `apiKeys` storage key.
  - New ADR `adr-self-served-api-keys`, covering:
    - why keys are self-served, and hashed under their own storage key
    - why the endpoint fails closed on membership, and why only 10007 revokes
    - the accepted residual: a key keeps working after its owner loses access to the review channel but stays in the server, with a cross-reference to `adr-command-only-requests`
  - README: a "From Claude Code" section covering the marketplace add and plugin install commands, `/review-key`, editing `settings.json` by hand, what the approval prompt looks like, the findings from Task 8 on permission modes and Windows, and that cloud sessions are not supported.
  - If the repo's GitHub plan supports custom secret-scanning patterns, add one for `prb_[A-Za-z0-9_-]{43}`. If it doesn't, say so in the ADR.
- [ ] **Step 2: Run** `npm run lint && npm test`. Expected: PASS.
- [ ] **Step 3: Commit** with the message `docs: review requests from Claude Code`.
