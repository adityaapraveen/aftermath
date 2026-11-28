import {changeWorkflow, visibleFinding} from "./finding-workflow.ts";
import {trace} from "../../../packages/contracts/dependency-paths.ts";
import {addEdge, graphView, readGraph, removeEdge} from "./dependency-graph.ts";
import {discoverRepositories, enrollRepository, githubSettings, linkInstallation, requestReview, unlinkInstallation} from "./github-app.ts";
import {desc, eq} from "drizzle-orm";
import {drizzle} from "drizzle-orm/d1";
import {integer, sqliteTable, text} from "drizzle-orm/sqlite-core";
import {Hono} from "hono";
import {z} from "zod";
import {name, proofAge, registerAsset, resourceGroup, rotateProof, verifyDomain} from "./assets.ts";
import {importCredentialMetadata} from "./credential-import.ts";
import {apiLifecycleRegistry} from "./api-lifecycle.ts";
import {readSession} from "./auth.ts";
import {type AppContext, type AppEnv, type Fetcher, body, changed, day, fail, parse, randomToken, rate, rejectCrossOrigin, sha256} from "./http.ts";
import {addSchedule, listSchedules, removeSchedule} from "./schedules.ts";
import {addNotification, listNotifications, removeNotification} from "./notifications.ts";
import {cancel, enqueue} from "./jobs.ts";

const workspaces = sqliteTable("workspaces", {
  id: text().primaryKey().notNull(), name: text().notNull(), createdAt: integer("created_at").notNull(),
});
const members = sqliteTable("workspace_members", {
  workspaceId: text("workspace_id").notNull(), userId: text("user_id").notNull(),
  role: text({enum: ["owner", "member"]}).notNull(),
});
const activeJob = "status IN ('QUEUED','RUNNING')";
const findingSelect = `SELECT f.id, f.detector, f.issue, f.title, f.category, f.severity, f.confidence, f.event_at,
  f.impact, f.source, f.remediation, f.status, f.disposition, f.snoozed_until, f.first_seen_at, f.last_seen_at, f.asset_id, f.score, f.score_version, a.name AS asset_name
  FROM findings f JOIN assets a ON a.workspace_id=f.workspace_id AND a.id=f.asset_id`;

export function workspaceRoutes(fetcher: Fetcher) {
  const api = new Hono<AppEnv>();
  api.use("*", async (c,next) => {
    await rate(c, "browser:" + (c.req.header("CF-Connecting-IP") ?? "local"));
    const user = await readSession(c);
    if (!user) fail(401,"session_required","Sign in with GitHub.");
    c.set("user",user);
    if (c.req.method !== "GET" && c.req.method !== "HEAD") rejectCrossOrigin(c);
    await next();
  });
  api.get("/", async c => {
    const database = drizzle(c.env.DB);
    const rows = await database.select({id: workspaces.id, name: workspaces.name, role: members.role})
      .from(members).innerJoin(workspaces,eq(workspaces.id,members.workspaceId))
      .where(eq(members.userId,c.get("user").id)).orderBy(desc(workspaces.createdAt)).limit(10);
    return c.json({items: rows});
  });
  api.post("/", async c => {
    const input = await body(c,z.strictObject({name}));
    const user = c.get("user").id;
    const id = crypto.randomUUID();
    const {DB} = c.env;
    const [inserted] = await DB.batch([
      DB.prepare(`INSERT INTO workspaces (id,name,created_at)
        SELECT ?,?,? WHERE (SELECT count(*) FROM workspace_members WHERE user_id=?)<10`)
        .bind(id,input.name,Date.now(),user),
      DB.prepare("INSERT INTO workspace_members SELECT id,?,'owner' FROM workspaces WHERE id=?").bind(user,id),
    ]);
    if (!changed(inserted)) fail(429, "workspace_budget", "Workspace limit reached.");
    return c.json({id, name: input.name, role:"owner"},201);
  });
  api.use("/:workspaceId/*", async (c,next) => {
    const id = parse(z.uuid(), c.req.param("workspaceId"));
    const member = await c.env.DB.prepare("SELECT role FROM workspace_members WHERE workspace_id=? AND user_id=?")
      .bind(id,c.get("user").id).first<{role:"owner" | "member"}>();
    if (!member) fail(404,"workspace_missing","Workspace was not found.");
    c.set("workspaceId",id);
    c.set("role",member.role);
    await next();
  });

  api.get("/:workspaceId/assets", async c => {
    const {results} = await c.env.DB.prepare(`
      SELECT id,name,CASE WHEN kind='domain' THEN 'domain' ELSE coalesce(json_extract(scanner_config,'$.kind'),kind) END AS kind,
        CASE WHEN product='@cron' THEN json_extract(scanner_config,'$.timezone')||' '||json_extract(scanner_config,'$.expression') ELSE target END AS target,
        product,proof,proof_expires_at,verified_at,created_at,criticality,mitigated,json_extract(scanner_config,'$.expiresOn') AS expires_on,
        resource_group
      FROM assets WHERE workspace_id=? ORDER BY created_at DESC,id LIMIT 50
    `).bind(c.get("workspaceId")).all();
    return c.json({items:results, proofAge});
  });
  api.post("/:workspaceId/assets", registerAsset);
  api.post("/:workspaceId/assets/credential-import",c=>{owner(c);return importCredentialMetadata(c);});
  api.get("/:workspaceId/api-lifecycle-registry",c=>c.json({items:apiLifecycleRegistry}));
  api.get("/:workspaceId/schedule-groups", async c=>{
    const {results}=await c.env.DB.prepare(`SELECT id,name,resource_group AS resourceGroup,
      json_extract(scanner_config,'$.expression') AS expression, json_extract(scanner_config,'$.timezone') AS timezone,
      json_extract(scanner_config,'$.durationMinutes') AS durationMinutes
      FROM assets WHERE workspace_id=? AND product='@cron' AND resource_group IS NOT NULL ORDER BY resource_group,name,id LIMIT 50`)
      .bind(c.get("workspaceId")).all();
    return c.json({items:results});
  });
  api.get("/:workspaceId/retention",async c=>{
    const settings=await c.env.DB.prepare("SELECT retention_days AS days FROM workspaces WHERE id=?").bind(c.get("workspaceId")).first();
    return c.json(settings);
  });
  api.patch("/:workspaceId/retention", async c=>{
    owner(c);
    const {days}=await body(c,z.strictObject({days:z.union([z.literal(7),z.literal(14),z.literal(30)])}));
    await c.env.DB.prepare("UPDATE workspaces SET retention_days=? WHERE id=?").bind(days,c.get("workspaceId")).run();
    return c.json({days});
  });
  api.get("/:workspaceId/dependency-graph",graphView);
  api.post("/:workspaceId/dependency-graph/edges",c=>{owner(c);return addEdge(c);});
  api.delete("/:workspaceId/dependency-graph/edges/:assetId/:dependsOnId",c=>{owner(c);return removeEdge(c);});
  api.patch("/:workspaceId/assets/:assetId", async c=>{
    const input=await body(c,z.strictObject({criticality:z.enum(["low","standard","critical"]).optional(),mitigated:z.boolean().optional(),
      expiresOn:z.iso.date().optional(),resourceGroup:resourceGroup.nullable().optional()}));
    if (Object.keys(input).length===0) fail(400,"asset_update","Provide an asset update.");
    const row=await c.env.DB.prepare(`UPDATE assets SET criticality=coalesce(?1,criticality),mitigated=coalesce(?2,mitigated),
        scanner_config=CASE WHEN ?3 IS NULL THEN scanner_config ELSE json_set(scanner_config,'$.expiresOn',?3) END,
        resource_group=CASE WHEN ?6 THEN ?7 ELSE resource_group END
      WHERE workspace_id=?4 AND id=?5 AND (?3 IS NULL OR product='@credential' AND NOT EXISTS
        (SELECT 1 FROM scan_jobs j WHERE j.workspace_id=?4 AND j.asset_id=?5 AND j.status IN ('QUEUED','RUNNING')))
      AND (?6=0 OR product='@cron') RETURNING id,criticality,mitigated,resource_group`)
      .bind(input.criticality??null,input.mitigated===undefined?null:Number(input.mitigated),input.expiresOn??null,c.get("workspaceId"),c.req.param("assetId"),
        Number(input.resourceGroup!==undefined),input.resourceGroup??null).first();
    if (!row) fail(409,"asset_update","Verify the asset and finish or cancel active scans before changing its expiry.");
    return c.json(row);
  });
  api.post("/:workspaceId/assets/:assetId/proof", rotateProof);
  api.post("/:workspaceId/assets/:assetId/verify", c => verifyDomain(c,fetcher));
  api.post("/:workspaceId/scans", enqueue);
  api.get("/:workspaceId/schedules", listSchedules);
  api.post("/:workspaceId/schedules", c=>{owner(c);return addSchedule(c);});
  api.delete("/:workspaceId/schedules/:scheduleId", c=>{owner(c);return removeSchedule(c);});
  api.get("/:workspaceId/github",githubSettings);
  api.post("/:workspaceId/github/installations",c=>{owner(c);return linkInstallation(c,fetcher);});
  api.get("/:workspaceId/github/installations/:installationId/repositories",c=>{owner(c);return discoverRepositories(c,fetcher);});
  api.delete("/:workspaceId/github/installations/:installationId",c=>{owner(c);return unlinkInstallation(c);});
  api.post("/:workspaceId/github/repositories",c=>{owner(c);return enrollRepository(c,fetcher);});
  api.post("/:workspaceId/github/repositories/:repositoryId/scan",c=>{owner(c);return requestReview(c,fetcher);});
  api.get("/:workspaceId/notifications", listNotifications);
  api.post("/:workspaceId/notifications/channels", c=>{owner(c);return addNotification(c);});
  api.delete("/:workspaceId/notifications/channels/:channelId", c=>{owner(c);return removeNotification(c);});
  api.post("/:workspaceId/scans/:jobId/cancel", cancel);
  api.get("/:workspaceId/scans", async c => {
    const cursor = pageCursor(c,"uuid");
    const {results} = await c.env.DB.prepare(`
      SELECT j.id,j.status,j.asset_id,j.detector,a.name AS asset_name,j.attempts,j.created_at,j.finished_at,j.error
      FROM scan_jobs j JOIN assets a ON a.workspace_id=j.workspace_id AND a.id=j.asset_id
      WHERE j.workspace_id=? AND (j.created_at < ? OR j.created_at=? AND j.id>?)
      ORDER BY j.created_at DESC,j.id LIMIT 51
    `).bind(c.get("workspaceId"),cursor.time,cursor.time,cursor.id).all<{id:string;created_at:number}>();
    return c.json(page(results,"created_at"));
  });
  api.get("/:workspaceId/scans/:jobId", async c => {
    const row = await c.env.DB.prepare(`
      SELECT j.id,j.asset_id,j.status,j.created_at,j.finished_at,j.error,j.attempts,
        coalesce(r.detector,j.detector) AS detector,r.observed_at,r.observation FROM scan_jobs j LEFT JOIN scan_results r ON r.workspace_id=j.workspace_id AND r.job_id=j.id
      WHERE j.workspace_id=? AND j.id=?
    `).bind(c.get("workspaceId"),c.req.param("jobId")).first<{observation: string | null}>();
    if (!row) fail(404,"scan_missing","Scan was not found.");
    return c.json({...row, observation:row.observation ? JSON.parse(row.observation) : null});
  });

  api.get("/:workspaceId/findings", async c => {
    const cursor = pageCursor(c,"fingerprint");
    const {results} = await c.env.DB.prepare(`
      ${findingSelect} WHERE f.workspace_id=? AND (f.last_seen_at<? OR f.last_seen_at=? AND f.id>?)
      ORDER BY f.last_seen_at DESC,f.id LIMIT 51
    `).bind(c.get("workspaceId"),cursor.time,cursor.time,cursor.id).all<{id:string;last_seen_at:number}>();
    return c.json(page(results,"last_seen_at"));
  });
  api.get("/:workspaceId/findings/:findingId", async c => {
    const workspace = c.get("workspaceId");
    const id = c.req.param("findingId");
    const [finding,history,risk] = await c.env.DB.batch<Record<string, unknown>>([
      c.env.DB.prepare(`
        SELECT f.id,f.detector,f.issue,f.title,f.category,f.severity,f.confidence,f.event_at,f.impact,f.source,
          f.remediation,f.evidence,f.status,f.disposition,f.snoozed_until,(SELECT u.login FROM users u WHERE u.id=f.assignee_user_id) AS assignee,f.first_seen_at,f.last_seen_at,f.asset_id,f.score,f.score_version,f.score_detail,a.name AS asset_name
        FROM findings f JOIN assets a ON a.workspace_id=f.workspace_id AND a.id=f.asset_id
        WHERE f.workspace_id=? AND f.id=?
      `).bind(workspace,id),
      c.env.DB.prepare(`SELECT status,actor,created_at FROM finding_history WHERE workspace_id=? AND finding_id=?
        ORDER BY created_at DESC,id DESC LIMIT 50`).bind(workspace,id),
      c.env.DB.prepare("SELECT score,score_version,created_at FROM finding_risk_history WHERE workspace_id=? AND finding_id=? ORDER BY created_at DESC LIMIT 30").bind(workspace,id),
    ]);
    const row = finding.results[0];
    if (!row || typeof row.evidence !== "string") fail(404,"finding_missing","Finding was not found.");
    const affected=trace(await readGraph(c.env.DB,workspace),String(row.asset_id),"downstream");
    return c.json({...row, evidence:JSON.parse(row.evidence),score_detail:typeof row.score_detail==="string"?JSON.parse(row.score_detail):null,
      history:history.results,risk_history:risk.results,affected});
  });
  api.patch("/:workspaceId/findings/:findingId/workflow",changeWorkflow);
  api.patch("/:workspaceId/findings/:findingId/status", async c => {
    const input = await body(c,z.strictObject({status:z.enum(["open","acknowledged","resolved"])}));
    const result = await c.env.DB.prepare(`UPDATE findings SET status=?,status_actor=?,status_updated_at=?
      WHERE workspace_id=? AND id=? RETURNING id,status`)
      .bind(input.status,c.get("user").login,Date.now(),c.get("workspaceId"),c.req.param("findingId")).first();
    if (!result) fail(404,"finding_missing","Finding was not found.");
    return c.json(result);
  });
  api.get("/:workspaceId/timeline", async c => {
    const now = Date.now();
    const schema = z.coerce.number().int().min(0).max(253402300799999);
    const start = parse(schema,c.req.query("from") ?? now);
    const end = parse(schema,c.req.query("to") ?? start+30*day);
    if (end < start || end-start > 91*day) fail(400,"timeline_range","Choose an ordered range of up to 91 days.");
    const {results} = await c.env.DB.prepare(`
      ${findingSelect} WHERE f.workspace_id=? AND f.status<>'resolved' AND ${visibleFinding} AND f.event_at BETWEEN ? AND ?
      ORDER BY f.event_at,f.id LIMIT 100
    `).bind(c.get("workspaceId"),start,end).all();
    return c.json({items:results});
  });
  api.get("/:workspaceId/dashboard/summary", async c => {
    const id = c.get("workspaceId");
    const now = Date.now();
    const {DB} = c.env;
    const [summary,severity] = await DB.batch<Record<string, unknown>>([
      DB.prepare(`SELECT
        (SELECT count(*) FROM assets WHERE workspace_id=?1) AS assets,
        (SELECT count(*) FROM findings f WHERE workspace_id=?1 AND status<>'resolved' AND ${visibleFinding}) AS active_findings,
        (SELECT count(*) FROM findings f WHERE workspace_id=?1 AND status<>'resolved' AND ${visibleFinding} AND severity='critical'
          AND event_at BETWEEN ?2 AND ?3) AS critical_upcoming,
        (SELECT count(*) FROM scan_jobs WHERE workspace_id=?1 AND ${activeJob}) AS pending,
        (SELECT count(*) FROM scan_jobs WHERE workspace_id=?1 AND created_at>=?4) AS scans_today,
        (SELECT max(finished_at) FROM scan_jobs WHERE workspace_id=?1 AND status='COMPLETED') AS last_verified,
        (SELECT count(*) FROM assets WHERE workspace_id=?1 AND kind='domain' AND verified_at>?5) AS verified_domains,
        (SELECT count(*) FROM assets WHERE workspace_id=?1 AND kind='software' AND scanner_config IS NULL) AS software_assets
      `).bind(id,now,now+30*day,now-now%day,now-proofAge),
      DB.prepare(`SELECT severity,count(*) AS count FROM findings f WHERE workspace_id=? AND status<>'resolved' AND ${visibleFinding} GROUP BY severity`).bind(id),
    ]);
    return c.json({...summary.results[0], severity:severity.results, daily_limit:20, pending_limit:30});
  });
  api.get("/:workspaceId/runners", async c => {
    const {results} = await c.env.DB.prepare(`
      SELECT id,name,created_at,expires_at,last_seen_at FROM runners
      WHERE workspace_id=? AND revoked_at IS NULL AND expires_at>? ORDER BY created_at DESC LIMIT 3
    `).bind(c.get("workspaceId"),Date.now()).all();
    return c.json({items:results});
  });
  api.post("/:workspaceId/runners", async c => {
    owner(c);
    const input = await body(c,z.strictObject({name}));
    const id = crypto.randomUUID();
    const token = "aft_" + randomToken();
    const now = Date.now();
    const expiresAt = now+90*day;
    const workspace = c.get("workspaceId");
    const result = await c.env.DB.prepare(`
      INSERT INTO runners (id,workspace_id,name,token_hash,created_at,expires_at)
      SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM runners WHERE workspace_id=? AND revoked_at IS NULL AND expires_at>?)<3
    `).bind(id,workspace,input.name,await sha256(token),now,expiresAt,workspace,now).run();
    if (!changed(result)) fail(429,"runner_budget","No runner credential slots are available.");
    return c.json({id, token, expiresAt},201);
  });
  api.delete("/:workspaceId/runners/:runnerId", async c => {
    owner(c);
    const result = await c.env.DB.prepare("UPDATE runners SET revoked_at=? WHERE workspace_id=? AND id=? AND revoked_at IS NULL")
      .bind(Date.now(),c.get("workspaceId"),c.req.param("runnerId")).run();
    if (!changed(result)) fail(404,"runner_missing","Runner credential was not found.");
    return c.body(null,204);
  });
  return api;
}

function owner(c: AppContext) {
  if (c.get("role") !== "owner") fail(403,"owner_required","Workspace owner access is required.");
}

function pageCursor(c: AppContext, type: "uuid" | "fingerprint") {
  const value = c.req.query("cursor");
  if (!value) return {time:Number.MAX_SAFE_INTEGER,id:""};
  const [rawTime,id,extra] = value.split(".");
  if (extra !== undefined || !/^\d{1,15}$/.test(rawTime)) fail(400,"malformed_cursor","Cursor is invalid.");
  return {time:Number(rawTime),id:parse(type === "uuid" ? z.uuid() : z.string().regex(/^[a-f0-9]{64}$/),id)};
}

function page<T extends {id:string} & Record<K,number>, K extends keyof T>(results:T[], key:K) {
  const items = results.slice(0,50);
  const last = items.at(-1);
  return {items, nextCursor: last && results.length > 50 ? String(last[key]) + "." + last.id : null};
}
