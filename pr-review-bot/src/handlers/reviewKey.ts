import { generateApiKey, hashApiKey } from "../core/apiKey.js";
import { ephemeral, type InteractionResponse } from "../discord/components.js";
import type { DiscordUser } from "../discord/rest.js";
import type { Store } from "../store/types.js";

/** The README's setup steps, linked because the reply is read in Discord, away
 *  from the repo. */
export const README_SETUP_URL = "https://github.com/paranext/discord-bots/tree/main/pr-review-bot#from-claude-code";

export interface ReviewKeyDeps {
  store: Store;
  now: () => number;
  /** The worker's own origin, for the settings block. Taken from the request
   *  URL, which is trustworthy here: `/interactions` is signature-verified
   *  before anything runs. */
  origin: string;
}

/** A DM carries `user` and no `member`. A key minted there would belong to
 *  whoever opened the DM with no proof they are in the server, so the caller
 *  honours the command only from the guild and hands over the member's user. */
export function notInServer(): InteractionResponse {
  return ephemeral("Run `/review-key` in the server, in a review channel.");
}

/**
 * Issues the caller a fresh key, replacing any earlier one. Only the hash is
 * stored; the key exists in this ephemeral reply and nowhere else — never log
 * it.
 */
export async function handleReviewKey(user: DiscordUser, deps: ReviewKeyDeps): Promise<InteractionResponse> {
  const key = generateApiKey();
  await deps.store.issueApiKey(user.id, await hashApiKey(key), deps.now());
  return ephemeral(
    [
      "Here is your key for requesting reviews from Claude Code. It is shown once, so store it like a password. Running `/review-key` again replaces it.",
      "",
      "Add these two lines to the `env` block of `~/.claude/settings.json` yourself, then restart Claude Code. Don't paste the key into a Claude conversation.",
      "```json",
      `"PR_REVIEW_BOT_URL": "${deps.origin}",`,
      `"PR_REVIEW_BOT_KEY": "${key}"`,
      "```",
      `If you have not installed the plugin yet, see "From Claude Code" in the bot's README: ${README_SETUP_URL}`,
    ].join("\n"),
  );
}
