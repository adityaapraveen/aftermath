import {githubWebhook, runGitHub} from "./github-app.ts";
import {runSchedules} from "./schedules.ts";
import {runNotifications} from "./notifications.ts";
import openapi from "../../../docs/api/openapi.v1.json" with {type:"json"};
import {Hono} from "hono";
import {secureHeaders} from "hono/secure-headers";
import {authRoutes, readRunner} from "./auth.ts";
import {type AppEnv, type Bindings, type Fetcher, ApiError, fail, rate, day} from "./http.ts";
import {claimJob, heartbeat, submit} from "./jobs.ts";
import {workspaceRoutes} from "./workspaces.ts";

export function createApp(fetcher: Fetcher = (url,init) => fetch(url,init)) {
  const app = new Hono<AppEnv>();
  app.use("*", secureHeaders());
  app.use("*", async (c,next) => {
    const requestId = crypto.randomUUID();
    c.set("requestId",requestId);
    c.header("X-Request-Id",requestId);
    c.header("Cache-Control","no-store");
    await next();
  });
  app.onError((error,c) => {
    if (error instanceof ApiError) {
      return c.json({error:{code:error.code,message:error.message,requestId:c.get("requestId")}},error.status);
    }
    console.error(JSON.stringify({event:"request_failed",requestId:c.get("requestId"),method:c.req.method,path:c.req.path,error:error.name,message:error.message.slice(0,400)}));
    return c.json({error:{code:"internal",message:"The request could not be completed.",requestId:c.get("requestId")}},500);
  });
  app.notFound(c => c.json({error:{code:"not_found",message:"Route not found.",requestId:c.get("requestId")}},404));
  app.get("/api/v1/openapi.json", c => c.json(openapi));
  app.get("/api/v1/health", c => c.json({status:"ok"}));
  app.get("/api/v1/ready", async c => {
    try {
      await c.env.DB.prepare(`SELECT (SELECT detector FROM scan_jobs LIMIT 1),
        (SELECT disposition FROM findings LIMIT 1),(SELECT status FROM notification_outbox LIMIT 1),
        (SELECT retention_days FROM workspaces LIMIT 1),(SELECT installation_id FROM github_org_oauth LIMIT 1),
        (SELECT state FROM github_activity LIMIT 1),(SELECT asset_id FROM asset_dependencies LIMIT 1)`).first();
      return c.json({status:"ready"});
    } catch {
      return fail(503,"not_ready","Database is unavailable or migrations are pending.");
    }
  });
  app.route("/api/v1/auth",authRoutes(fetcher));
  app.post("/api/v1/integrations/github/webhook",githubWebhook);
  app.route("/api/v1/workspaces",workspaceRoutes(fetcher));
  app.use("/api/v1/runner/*", async (c,next) => {
    await rate(c,"runner-ip:" + (c.req.header("CF-Connecting-IP") ?? "local"));
    const runner = await readRunner(c);
    await rate(c,"runner-workspace:" + runner.workspace_id);
    c.set("runner",runner);
    await next();
  });
  app.get("/api/v1/runner/session",c=>c.json({id:c.get("runner").id,workspaceId:c.get("runner").workspace_id}));
  app.post("/api/v1/runner/jobs/claim",claimJob);
  app.post("/api/v1/runner/jobs/:jobId/heartbeat",heartbeat);
  app.post("/api/v1/runner/jobs/:jobId/results",submit);
  return app;
}

const app = createApp();

export async function cleanup(DB:D1Database) {
  const now = Date.now();
  const result = await DB.batch([
    DB.prepare("DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at<=? ORDER BY expires_at LIMIT 200)").bind(now),
    DB.prepare("DELETE FROM oauth_flows WHERE state_hash IN (SELECT state_hash FROM oauth_flows WHERE expires_at<=? ORDER BY expires_at LIMIT 200)").bind(now),
    DB.prepare(`UPDATE scan_jobs SET status='FAILED',finished_at=?,lease_until=NULL,error='Runner lease expired after final attempt.'
      WHERE id IN (SELECT id FROM scan_jobs WHERE status='RUNNING' AND attempts>=3 AND lease_until<=? ORDER BY lease_until LIMIT 200)`).bind(now,now),
    DB.prepare(`DELETE FROM github_activity WHERE id IN (SELECT g.id FROM github_activity g JOIN workspaces w ON w.id=g.workspace_id
      WHERE g.state IN ('completed','failed') AND g.created_at<?1 AND g.created_at<?2-w.retention_days*86400000 ORDER BY g.created_at LIMIT 200)`).bind(now-7*day,now),
    DB.prepare(`DELETE FROM notification_outbox WHERE id IN (SELECT n.id FROM notification_outbox n JOIN workspaces w ON w.id=n.workspace_id
      WHERE n.status IN ('sent','failed') AND n.available_at<?1 AND n.available_at<?2-w.retention_days*86400000 ORDER BY n.available_at LIMIT 200)`).bind(now-7*day,now),
    DB.prepare(`DELETE FROM scan_jobs WHERE id IN (SELECT j.id FROM scan_jobs j JOIN workspaces w ON w.id=j.workspace_id
      WHERE j.finished_at<?1 AND j.finished_at<?2-w.retention_days*86400000 ORDER BY j.finished_at LIMIT 200)`).bind(now-7*day,now),
  ]);
  console.info(JSON.stringify({event:"retention_cleanup",changes:result.map(item => item.meta.changes)}));
}

export default {
  fetch: app.fetch,
  scheduled(controller: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    if (controller.cron==="15 * * * *") ctx.waitUntil(cleanup(env.DB));
    else if (controller.cron==="*/10 * * * *") ctx.waitUntil(runSchedules(env.DB));
    else if (controller.cron==="2-59/10 * * * *") ctx.waitUntil(runNotifications(env,(url,init)=>fetch(url,init)));
    else if (controller.cron==="5-59/10 * * * *") ctx.waitUntil(runGitHub(env,(url,init)=>fetch(url,init)));
  },
};
