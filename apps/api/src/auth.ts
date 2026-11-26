import {Hono} from "hono";
import {getCookie, setCookie} from "hono/cookie";
import {z} from "zod";
import {type AppContext, type AppEnv, type Fetcher, type User, day, fail, origin, pkce, randomToken, rate, rejectCrossOrigin, sha256} from "./http.ts";

const sessionCookie = "aftermath_session";
const stateCookie = "aftermath_oauth";
const sessionLifetime = 7 * day;
const tokenPattern = /^[a-f0-9]{64}$/;

function cookie(c: AppContext, name: string, value: string, maxAge: number) {
  setCookie(c, name, value, {
    httpOnly: true, secure: origin(c).startsWith("https:"), sameSite: "Lax", path: "/", maxAge,
  });
}

async function providerJSON(response: Response): Promise<unknown> {
  if (!response.ok) fail(502, "github_unavailable", "GitHub authentication is unavailable. Try again.");
  return response.json().catch(() => fail(502, "github_response", "GitHub returned an invalid response."));
}

export function authRoutes(fetcher: Fetcher) {
  const auth = new Hono<AppEnv>();
  auth.get("/github", async c => {
    await rate(c, "oauth:" + (c.req.header("CF-Connecting-IP") ?? "local"));
    if (!c.env.GITHUB_CLIENT_ID || !c.env.GITHUB_CLIENT_SECRET) fail(503, "oauth_config", "GitHub sign-in has not been configured.");
    const state = randomToken();
    const verifier = randomToken();
    await c.env.DB.prepare("INSERT INTO oauth_flows VALUES (?, ?, ?)")
      .bind(await sha256(state), verifier, Date.now() + 600_000).run();
    cookie(c, stateCookie, state, 600);
    const url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: c.env.GITHUB_CLIENT_ID, redirect_uri: origin(c) + "/api/v1/auth/callback",
      state, code_challenge: await pkce(verifier), code_challenge_method: "S256",
    }).toString();
    return c.redirect(url.toString());
  });

  auth.get("/callback", async c => {
    await rate(c, "callback:" + (c.req.header("CF-Connecting-IP") ?? "local"));
    const state = c.req.query("state");
    const code = c.req.query("code");
    if (!state || !tokenPattern.test(state) || state !== getCookie(c, stateCookie) || !code || code.length > 256) {
      fail(400, "oauth_state", "GitHub sign-in could not be verified. Start sign-in again.");
    }
    const flow = await c.env.DB.prepare("DELETE FROM oauth_flows WHERE state_hash = ? AND expires_at > ? RETURNING verifier")
      .bind(await sha256(state), Date.now()).first<{verifier: string}>();
    if (!flow) fail(400, "oauth_state", "Sign-in expired or was already used.");
    cookie(c, stateCookie, "", 0);
    const tokenResponse = await fetcher("https://github.com/login/oauth/access_token", {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000),
      headers: {"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"},
      body: new URLSearchParams({
        client_id: c.env.GITHUB_CLIENT_ID ?? "", client_secret: c.env.GITHUB_CLIENT_SECRET ?? "",
        redirect_uri: origin(c) + "/api/v1/auth/callback", code, code_verifier: flow.verifier,
      }),
    });
    const token = z.object({access_token: z.string().min(1).max(1024)}).safeParse(await providerJSON(tokenResponse));
    if (!token.success) fail(502, "github_token", "GitHub did not issue an access token.");
    const identityResponse = await fetcher("https://api.github.com/user", {
      redirect: "manual", signal: AbortSignal.timeout(8000),
      headers: {"Accept": "application/vnd.github+json", "Authorization": `Bearer ${token.data.access_token}`, "User-Agent": "Aftermath"},
    });
    const identity = z.object({id: z.int().positive(), login: z.string().min(1).max(100)}).safeParse(await providerJSON(identityResponse));
    if (!identity.success) fail(502, "github_identity", "GitHub identity could not be verified.");
    const newToken = randomToken();
    const previousToken = getCookie(c, sessionCookie);
    const now = Date.now();
    const {id: githubId, login} = identity.data;
    const statements = [
      c.env.DB.prepare("INSERT INTO users (id,github_id,login) VALUES (?,?,?) ON CONFLICT(github_id) DO UPDATE SET login=excluded.login")
        .bind(crypto.randomUUID(), String(githubId), login),
      c.env.DB.prepare("INSERT INTO sessions (token_hash,user_id,expires_at) SELECT ?,id,? FROM users WHERE github_id=?")
        .bind(await sha256(newToken), now + sessionLifetime, String(githubId)),
    ];
    if (previousToken && tokenPattern.test(previousToken)) {
      statements.push(c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(previousToken)));
    }
    await c.env.DB.batch(statements);
    cookie(c, sessionCookie, newToken, sessionLifetime / 1000);
    return c.redirect("/app");
  });

  auth.get("/session", async c => c.json({user: await readSession(c)}));
  auth.post("/logout", async c => {
    rejectCrossOrigin(c);
    const token = getCookie(c, sessionCookie);
    if (token && tokenPattern.test(token)) {
      await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    }
    cookie(c, sessionCookie, "", 0);
    return c.body(null, 204);
  });
  return auth;
}

export async function readSession(c: AppContext): Promise<User | null> {
  const token = getCookie(c, sessionCookie);
  if (!token || !tokenPattern.test(token)) return null;
  return c.env.DB.prepare(`
    SELECT u.id,u.login FROM sessions s JOIN users u ON s.user_id=u.id
    WHERE s.token_hash=? AND s.expires_at>?
  `).bind(await sha256(token), Date.now()).first<User>();
}

export async function readRunner(c: AppContext) {
  const token = c.req.header("authorization")?.match(/^Bearer (aft_[a-f0-9]{64})$/)?.[1];
  if (!token) fail(401, "runner_auth", "A valid runner credential is required.");
  const runner = await c.env.DB.prepare("SELECT id,workspace_id FROM runners WHERE token_hash=? AND expires_at>? AND revoked_at IS NULL")
    .bind(await sha256(token), Date.now()).first<{id: string; workspace_id: string}>();
  if (!runner) fail(401, "runner_auth", "Runner credential expired or was revoked.");
  return runner;
}
