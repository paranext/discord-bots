import { config, ConfigError, loadConfig, type Config } from "../config/config.js";
import { DiscordRest } from "./discord/rest.js";
import { CredentialProvider } from "./github/credentials.js";
import { apiNotRecordedError, handleApiReviewRequest } from "./handlers/apiRequest.js";
import { handleHealth } from "./handlers/health.js";
import { handleInteraction } from "./handlers/interactions.js";
import { jsonResponse } from "./handlers/json.js";
import { runTick } from "./handlers/scheduled.js";
import { handleStats } from "./handlers/stats.js";
import { RecordsObject } from "./store/do.js";
import type { Store } from "./store/types.js";

export { RecordsObject };

function storeFor(env: Env): Store {
  const id = env.RECORDS.idFromName("v1");
  return env.RECORDS.get(id) as unknown as Store;
}

/**
 * Reused across invocations within an isolate. A provider built fresh per
 * invocation makes three documented behaviours structurally impossible: the
 * 401 fail-closed latch dies with the invocation that set it (so a dead
 * credential is retried hot every five minutes forever), `/health`'s
 * `credentials.*.failedClosed` and `tokenExpiresInMs` can only ever report
 * `false`/`null` — which is the one field `docs/operations.md` routes its main
 * diagnosis through — and the installation token is minted on every tick
 * instead of being reused for its hour (288/day rather than 24).
 *
 * Keyed on the secrets themselves so a rotated token or App key cannot be
 * served by a provider still holding the old one's latch or minted token. The
 * key is derived from values already resident in this isolate's memory and is
 * never logged or transmitted.
 *
 * An isolate is not a global: a fresh isolate starts with the latch cleared,
 * which is why `docs/operations.md` names redeploying as the reset.
 */
let credentials: { key: string; provider: CredentialProvider } | null = null;

function credentialsFor(env: Env): CredentialProvider {
  const secrets = {
    appId: env.GH_APP_ID,
    appInstallationId: env.GH_APP_INSTALLATION_ID,
    appPrivateKeyPem: env.GH_APP_PRIVATE_KEY,
    publicToken: env.GH_PUBLIC_TOKEN,
  };
  const key = JSON.stringify(secrets);
  if (credentials !== null && credentials.key === key) return credentials.provider;
  credentials = { key, provider: new CredentialProvider(secrets) };
  return credentials.provider;
}

/**
 * `loadConfig(env)`, with a `ConfigError` logged before it is rethrown. Logs
 * only the message, which names the binding and never its value: the channel
 * IDs are secrets, and a malformed one is often some other secret pasted in.
 */
function channelConfig(env: Env): Config {
  try {
    return loadConfig(env);
  } catch (e) {
    if (e instanceof ConfigError) console.error(JSON.stringify({ configError: e.message }));
    throw e;
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // GET (and HEAD) only. The handler is read-only, but the route previously
    // answered any method, so a POST to /health was a valid way to reach it.
    if (url.pathname === "/health") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("method not allowed", { status: 405 });
      }
      return handleHealth({
        store: storeFor(env),
        credentials: credentialsFor(env),
        now: Date.now(),
        staleBannerMs: config.staleBannerMs,
        token: env.HEALTH_TOKEN,
        authorization: request.headers.get("Authorization"),
      });
    }

    if (url.pathname === "/stats") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("method not allowed", { status: 405 });
      }
      return handleStats({
        store: storeFor(env),
        token: env.STATS_TOKEN,
        authorization: request.headers.get("Authorization"),
        url,
      });
    }

    // `/health` and `/stats` above read only the static config's timings, so a
    // broken channel secret leaves them reachable; the `configError` log line
    // is what names the bad binding. The channel config is passed as a loader
    // so it is read only once the request's signature has been verified.
    if (url.pathname === "/interactions" && request.method === "POST") {
      return handleInteraction(request, {
        store: storeFor(env),
        config: () => channelConfig(env),
        publicKey: env.DISCORD_PUBLIC_KEY,
        now: () => Date.now(),
        waitUntil: (work) => ctx.waitUntil(work),
        rest: new DiscordRest(env.DISCORD_BOT_TOKEN),
        credentials: credentialsFor(env),
        appId: env.DISCORD_APP_ID,
        origin: url.origin,
      });
    }

    if (url.pathname === "/review-request") {
      if (request.method !== "POST") {
        return jsonResponse({ result: "error", message: "Use POST." }, 405, { Allow: "POST" });
      }
      // The channel config is passed as a loader, read only once the key and
      // membership check out (as on `/interactions`). The handler catches its
      // own throws; this catch covers building its deps, because every answer
      // from this route is JSON.
      try {
        return await handleApiReviewRequest(request, {
          store: storeFor(env),
          config: () => channelConfig(env),
          rest: new DiscordRest(env.DISCORD_BOT_TOKEN),
          credentials: credentialsFor(env),
          now: () => Date.now(),
          guildId: env.DISCORD_GUILD_ID,
          waitUntil: (work) => ctx.waitUntil(work),
        });
      } catch (e) {
        // Building the deps failed, so nothing ran: nothing was recorded.
        return apiNotRecordedError(e);
      }
    }

    return new Response("not found", { status: 404 });
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // A `ConfigError` throws out of the handler on purpose: the cron run then
    // shows as failed in the dashboard, rather than as a tick that ran and
    // quietly posted nowhere.
    const channels = channelConfig(env);
    const report = await runTick({
      store: storeFor(env),
      rest: new DiscordRest(env.DISCORD_BOT_TOKEN),
      credentials: credentialsFor(env),
      config: channels,
      botUserId: env.DISCORD_BOT_USER_ID,
      now: Date.now(),
    });

    console.log(JSON.stringify({ tick: report }));
    ctx.waitUntil(Promise.resolve());
  },
};
