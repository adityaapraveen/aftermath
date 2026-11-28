import {Hono} from "hono";
import {getCookie, setCookie} from "hono/cookie";
import {z} from "zod";
import {linkOrganizationInstallation,organizationInstallation} from "./github-app.ts";
import {turnstileKey,turnstilePage,verifyTurnstile} from "./turnstile.ts";
import {type AppContext, type AppEnv, type Fetcher, type User, ApiError, body, day, fail, origin, pkce, randomToken, rate, rejectCrossOrigin, sha256} from "./http.ts";

const sessionCookie = "aftermath_session";
const stateCookie = "aftermath_oauth";
const sessionLifetime = 7 * day;
const tokenPattern = /^[a-f0-9]{64}$/;
const accountLimit = 100;
type OrganizationLink={workspace:string;actor:string;installationId:number};

function linkReturn(c:AppContext,link:OrganizationLink,status:string){
  return c.redirect("/app/settings?"+new URLSearchParams({github:status,workspace:link.workspace}));
}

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
  const authRate=(c:AppContext)=>rate(c,"github-oauth:"+(c.req.header("CF-Connecting-IP")??"local"),c.env.AUTH_LIMITER??c.env.LIMITER);
  async function authorize(c:AppContext,link?:OrganizationLink){
    if (!c.env.GITHUB_CLIENT_ID || !c.env.GITHUB_CLIENT_SECRET) fail(503, "oauth_config", "GitHub sign-in has not been configured.");
    const state = randomToken();
    const verifier = randomToken();
    const stateHash=await sha256(state);
    const begin=c.env.DB.prepare("INSERT INTO oauth_flows(state_hash,verifier,expires_at) VALUES (?,?,?)")
      .bind(stateHash,verifier,Date.now()+600_000);
    if(link)await c.env.DB.batch([begin,c.env.DB.prepare("INSERT INTO github_org_oauth(state_hash,workspace_id,user_id,installation_id) VALUES (?,?,?,?)")
      .bind(stateHash,link.workspace,link.actor,link.installationId)]);
    else await begin.run();
    cookie(c, stateCookie, state, 600);
    const url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: c.env.GITHUB_CLIENT_ID, redirect_uri: origin(c) + "/api/v1/auth/callback",
      state, code_challenge: await pkce(verifier), code_challenge_method: "S256",
    }).toString();
    if(link) url.searchParams.set("scope","read:org");
    return url.toString();
  }
  auth.get("/github", async c => {
    await authRate(c);
    const key=turnstileKey(c);
    if(key) return turnstilePage(c,key);
    return c.redirect(await authorize(c));
  });
  auth.post("/github", async c=>{
    rejectCrossOrigin(c);
    await authRate(c);
    const key=turnstileKey(c);
    if(!key) fail(404,"challenge_disabled","Start from the GitHub sign-in page.");
    if(!await verifyTurnstile(c,fetcher)) return turnstilePage(c,key,400);
    return c.redirect(await authorize(c),303);
  });
  auth.post("/github/organization", async c=>{
    rejectCrossOrigin(c);
    const actor=await readSession(c);
    if(!actor) fail(401,"session_required","Sign in with GitHub.");
    await authRate(c);
    const {workspace,installationId}=await body(c,z.strictObject({workspace:z.uuid(),installationId:z.int().positive()}));
    const owner=await c.env.DB.prepare("SELECT 1 FROM workspace_members WHERE workspace_id=? AND user_id=? AND role='owner'")
      .bind(workspace,actor.id).first();
    if(!owner) fail(403,"owner_required","Workspace owner access is required.");
    await organizationInstallation(c.env,fetcher,installationId);
    return c.json({url:await authorize(c,{workspace,actor:actor.id,installationId})});
  });

  auth.get("/callback", async c => {
    await authRate(c);
    const state = c.req.query("state");
    const code = c.req.query("code");
    if (!state || !tokenPattern.test(state) || state !== getCookie(c, stateCookie) || (!code&&!c.req.query("error")) || (code&&code.length>256)) {
      fail(400, "oauth_state", "GitHub sign-in could not be verified. Start sign-in again.");
    }
    const stateHash=await sha256(state);
    const [link,consumed]=await c.env.DB.batch([
      c.env.DB.prepare("SELECT workspace_id AS workspace,user_id AS actor,installation_id AS installationId FROM github_org_oauth WHERE state_hash=?").bind(stateHash),
      c.env.DB.prepare("DELETE FROM oauth_flows WHERE state_hash=? AND expires_at>? RETURNING verifier").bind(stateHash,Date.now()),
    ]);
    const flow=consumed.results[0] as {verifier:string}|undefined;
    if (!flow) fail(400, "oauth_state", "Sign-in expired or was already used.");
    cookie(c, stateCookie, "", 0);
    const callbackLink=link.results[0] as OrganizationLink|undefined;
    if(!code){
      if(callbackLink) return linkReturn(c,callbackLink,"cancelled");
      fail(400,"oauth_cancelled","GitHub sign-in was cancelled.");
    }
    if(callbackLink&&(await readSession(c))?.id!==callbackLink.actor)
      return linkReturn(c,callbackLink,"session");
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
    const {id: githubId, login} = identity.data;
    if(callbackLink){
      const known=await c.env.DB.prepare("SELECT github_id FROM users WHERE id=?").bind(callbackLink.actor).first<string>("github_id");
      if(known!==String(githubId)) return linkReturn(c,callbackLink,"identity");
      try{
        await linkOrganizationInstallation(c.env,fetcher,callbackLink,{id:githubId,token:token.data.access_token});
      }catch(error){
        if(error instanceof ApiError) return linkReturn(c,callbackLink,error.code);
        throw error;
      }
      return linkReturn(c,callbackLink,"linked");
    }
    const newToken = randomToken();
    const previousToken = getCookie(c, sessionCookie);
    const now = Date.now();
    const allowlist=c.env.SIGNUP_GITHUB_IDS?.split(",").map(id=>id.trim());
    const allowed=!allowlist||allowlist.includes(String(githubId));
    const statements = [
      c.env.DB.prepare(`INSERT INTO users (id,github_id,login) SELECT ?1,?2,?3
        WHERE EXISTS(SELECT 1 FROM users WHERE github_id=?2) OR (?4 AND (SELECT count(*) FROM users)< ?5)
        ON CONFLICT(github_id) DO UPDATE SET login=excluded.login`)
        .bind(crypto.randomUUID(),String(githubId),login,Number(allowed),accountLimit),
      c.env.DB.prepare("INSERT INTO sessions (token_hash,user_id,expires_at) SELECT ?,id,? FROM users WHERE github_id=? RETURNING user_id")
        .bind(await sha256(newToken), now + sessionLifetime, String(githubId)),
    ];
    if (previousToken && tokenPattern.test(previousToken)) {
      statements.push(c.env.DB.prepare("DELETE FROM sessions WHERE token_hash=?1 AND EXISTS(SELECT 1 FROM users WHERE github_id=?2)")
        .bind(await sha256(previousToken),String(githubId)));
    }
    const [,issued]=await c.env.DB.batch(statements);
    if(!issued.results.length) fail(403,"signup_closed","New accounts are restricted on this deployment.");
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
