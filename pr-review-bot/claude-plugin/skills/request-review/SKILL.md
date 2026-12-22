---
name: request-review
description: Request a review of a pull request in the team's review channel. Use when the developer asks to request, put up, or send a PR for review. Also offer it, once per PR per conversation, right after you open a PR or when the work looks done and pushed — but never send without the developer approving the permission prompt.
---

# Request a review

This posts a review request to the team's review channel through the PR review bot, as if the developer had run `/review-request` in Discord. The post is credited to the developer who owns the key, and it always goes to the digest channel, even when the deploy has more than one review channel.

## When to offer

If the developer didn't ask, you may offer once per PR per conversation: right after you open a PR, or when the work in the conversation looks done and pushed. Ask "Request a review on this?" with the urgency and note you'd propose. If they decline or ignore it, don't offer again for that PR in this conversation.

## Before anything: check setup

The request needs two environment variables, `PR_REVIEW_BOT_URL` and `PR_REVIEW_BOT_KEY`, which are set together. Check the URL without printing it:

```bash
[ -n "$PR_REVIEW_BOT_URL" ] && echo configured || echo missing
```

Check only the URL here: any command that names the key raises this plugin's "sends a review request" permission prompt, which would be misleading for a check. A missing key shows up as a 401 from the bot.

If it's missing, don't try anything else. Explain the one-time setup:

> To request reviews from Claude Code you need a personal key from the bot (one-time setup):
>
> 1. In Discord, run `/review-key` in the review channel. The bot replies privately with your key and a settings block. The key is shown once; running the command again replaces it.
> 2. Open `~/.claude/settings.json` in your editor and add the two values to its `env` block:
>    `{ "env": { "PR_REVIEW_BOT_URL": "https://…", "PR_REVIEW_BOT_KEY": "prb_…" } }`
> 3. Restart Claude Code.
>
> Edit the file by hand. Never paste the key into a Claude conversation; treat it like a password.

This needs a Bash shell. On Windows, Claude Code uses Git Bash for it; always use the Bash tool for these commands, not PowerShell.

## Steps

1. **Find the PR.** Use the link the developer gave. Otherwise run `gh pr view --json url,title,body,isDraft` for the current branch. If there is no PR yet, say so and offer to open one; don't request a review of nothing. A draft is posted like any other PR, but put "(draft)" in the summary line so the developer can mark it ready first.

2. **Take what the developer gave.** Any urgency or note they stated is used as given.

3. **Fill in what's missing.**
   - **Urgency** is one of these keys:
     - `inCycle` (In cycle: this cycle's work is waiting on it).
     - `coolDown` (Cool-down: side work, not part of the cycle, still reviewed within a week).
     - `blocking`: see below.

     There is no default between In cycle and Cool-down: picking In cycle by habit would push cool-down work above the cycle work it is meant to rank below. Infer the level from the PR and the conversation: a cycle pitch, a cycle ticket or the cycle's scope points to `inCycle`; side work, a bug fix or cleanup outside the cycle, or a mention of cool-down points to `coolDown`. When you infer it, give the reason in a few words in the summary line (step 4) so the developer can correct it. When nothing points either way, ask the developer which it is before showing the summary line; don't guess.
   - **Blocking** (`blocking`): only when the conversation names something concrete waiting on this PR (a release, a teammate, a broken build). Then the note must say what is blocked. Never guess Blocking; it pings people hardest. The bot rejects `blocking` without a note.
   - **Note:** one line drawn from the PR and the conversation: what changed and where to start reading. Keep it under 400 characters; the channel post clips notes at 400.

4. **Show one line.** For example:

   `Requesting review: <title> · In cycle (cycle pitch named above) · "<note>"`

   For a draft: `Requesting review: <title> (draft) · In cycle · "<note>"`. Use the urgency's label (Blocking, In cycle, Cool-down) in the line. Put the reason in parentheses after the label when you inferred the level; leave it out when the developer stated it. The developer can change any part in their reply. If this PR was already requested earlier in the conversation, say that sending again clears any reviewer's claim and pings the channel again.

   Claude Code's permission prompt on the next step is the developer's yes: this plugin's hook forces that prompt for any command that names the key variable (`PR_REVIEW_BOT_KEY`). If you can't be sure the permission prompt will appear (for example in bypass permissions mode), wait for an explicit yes in chat before sending.

5. **Send it** with exactly this command shape, using the Bash tool with the summary line from step 4 as the call's description:

   ```bash
   curl -sS -H "Authorization: Bearer $PR_REVIEW_BOT_KEY" -H "Content-Type: application/json" --data-binary @- -w '\nHTTP %{http_code}\n' "${PR_REVIEW_BOT_URL%/}/review-request" <<'PRB_BODY'
   {"url": "https://github.com/owner/repo/pull/123", "urgency": "inCycle", "note": "What changed and where to start reading"}
   PRB_BODY
   ```

   - Run this command directly in the Bash tool; never put it in a script file or a curl config file. The approval hook reads the command text, so indirection would hide the send from the permission prompt.
   - `${PR_REVIEW_BOT_URL%/}` drops a trailing slash from the URL, so a pasted `https://…/` still reaches `/review-request`.
   - `-w '\nHTTP %{http_code}\n'` prints the status code on the last line, after the JSON body. Step 7 depends on it.
   - The heredoc delimiter is quoted (`<<'PRB_BODY'`), so the shell expands nothing in the body: quotes, `$` and backslashes in the note reach the bot as written. You only have to write valid JSON: escape `"` as `\"` and `\` as `\\`, and write any newline as `\n`.
   - Keep the body inline, not in a temp file, so the permission prompt shows exactly what will be sent.
   - Leave out `note` when there isn't one.
   - Refer to the key by name only. Never use `-v`, `--trace` or `--trace-ascii`, `set -x`, `env` or `printenv`, and never echo or print `$PR_REVIEW_BOT_KEY`, even while debugging. The key must never appear in the transcript.
   - Never open, read, `cat`, or print `~/.claude/settings.json`, or any other file holding the key, not even to check that it is set. The key is only ever referenced as `$PR_REVIEW_BOT_KEY`.

6. **Never retry a POST on your own.** A timeout or a 500 may already have posted; sending again would clear any reviewer's claim and ping the channel again. Report what happened and stop. Only send again if the developer asks.

7. **Report the result in one sentence**, from the `HTTP <code>` last line and the JSON body above it. Go by the status code: several error bodies have the same shape.

   | Status | Body | Tell the developer |
   |---|---|---|
   | 201 | `{"result":"created","pr","title","posted"}` | The PR is on the review list and posted in the channel. |
   | 200 | `{"result":"updated","pr","title","posted"}` | The PR was already on the list; its request was updated, any claim cleared, and the channel pinged again. |
   | 400 | `{"result":"error","message"}` | The request body was malformed (bad JSON or a missing field). That's a mistake in the command, not the PR: fix the JSON and ask before sending again. |
   | 401 | `{"result":"error","message"}` | The key is missing or not recognised. Run `/review-key` in Discord for a new one and update `~/.claude/settings.json`. |
   | 403 | `{"result":"error","message"}` | Either the bot no longer finds the developer in the Discord server, so it removed the key (once back in the server, run `/review-key` for a new one), or the developer is timed out there and the key works again when the timeout ends. Relay the bot's message, which says which; don't retry. |
   | 404 | Plain text `not found` (not JSON) | `PR_REVIEW_BOT_URL` doesn't point at the bot. Check the URL in `~/.claude/settings.json` without printing the file: it should be the bot's base URL, e.g. `https://….workers.dev`. Nothing was posted. |
   | 405 | `{"result":"error","message"}` | The request wasn't a POST: a mistake in the command. |
   | 413 | `{"result":"error","message"}` | The body was too large. That's a mistake in the command: send only `url`, `urgency` and `note`, and ask before sending again. Nothing was posted. |
   | 422 | `{"result":"rejected","reason","message"}` | Relay `message` as the bot's reason (for example the PR is merged or closed, or Blocking needs a note). |
   | 429 | `{"result":"error","message"}` | The developer's hourly limit is reached (running `/review-key` again doesn't reset it). Relay `message`, which says how many minutes to wait. Don't schedule a retry. |
   | 500 | `{"result":"error","message"}` | Relay `message` verbatim. The request **may already be tracked**: don't send again; check `/review-list` in Discord first. |
   | 503 | `{"result":"error","message"}`, or `{"result":"rejected","reason":"credential","message"}` | Relay `message` verbatim. The bot couldn't confirm the developer's server membership, its GitHub credential is failing (`reason: "credential"`), or it hit an error before recording anything. **Nothing was posted.** For `reason: "credential"`, tell the developer it needs the bot's maintainer and that retrying won't help until the credential is fixed. Otherwise it's safe to try again later, but a 503 that comes after the key is checked, such as an unconfirmed membership, still counts toward the hourly limit, so don't retry in a loop. |

   When `posted` is `false` on a 201 or 200, say the channel message wasn't posted, so reviewers weren't pinged, and suggest checking `/review-list` in Discord to confirm the PR is tracked.

   If `curl` itself fails (a timeout or a connection error), say so and stop: it may still have been posted (step 6).

Not supported in Claude Code cloud sessions, which don't read `~/.claude/settings.json`.
