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
 *  honours the key commands only from the guild and hands over the member's
 *  user. `/review-key` also names the review channels it is limited to. */
export function notInServer(command: "review-key" | "review-key-revoke"): InteractionResponse {
  return ephemeral(
    command === "review-key"
      ? "Run `/review-key` in the server, in a review channel."
      : "Run `/review-key-revoke` in the server.",
  );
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

/** Manage Server and Administrator. Discord computes Administrator as every
 *  permission in the interaction's `member.permissions`, but checking it by name
 *  does not rely on that. */
const MANAGE_GUILD = 1n << 5n;
const ADMINISTRATOR = 1n << 3n;

/** True when the interaction's `member.permissions` (a decimal bitfield
 *  string) includes Manage Server or Administrator. Anything unreadable is
 *  false. */
export function canManageServer(permissions: string | undefined): boolean {
  if (permissions === undefined || !/^\d+$/.test(permissions)) return false;
  const bits = BigInt(permissions);
  return (bits & (MANAGE_GUILD | ADMINISTRATOR)) !== 0n;
}

export interface RevokeKeyDeps {
  store: Store;
}

/**
 * `/review-key-revoke user:@someone`: drops that person's key, for an admin
 * removing someone from reviews or killing a leaked key. The command is
 * registered for Manage Server only, but a server admin can widen that in
 * Integrations settings, so the caller's permissions are checked here too. No
 * channel gate: an admin may need it outside the review channels.
 */
export async function handleRevokeKey(
  callerPermissions: string | undefined,
  targetUserId: string | undefined,
  deps: RevokeKeyDeps,
): Promise<InteractionResponse> {
  if (!canManageServer(callerPermissions)) {
    return ephemeral("Only members with Manage Server can revoke someone's key.");
  }
  if (targetUserId === undefined) return ephemeral("Name the member whose key to revoke.");
  const revoked = await deps.store.revokeUserApiKey(targetUserId);
  if (!revoked) return ephemeral(`<@${targetUserId}> has no key. Nothing changed.`);
  return ephemeral(
    `Revoked <@${targetUserId}>'s key. Their review requests from Claude Code stop now. ` +
      "They can still get a new key by running `/review-key` in a review channel, " +
      "so to keep them out, also remove their access to the review channels.",
  );
}
