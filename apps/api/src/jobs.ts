import {trace} from "../../../packages/contracts/dependency-paths.ts";
import {readGraph} from "./dependency-graph.ts";
import {z} from "zod";
import {claim, detector, observation, report} from "../../../packages/contracts/index.ts";
import {asTarget, defaultDetector, eligibleAsset, proofAge, type StoredAsset} from "./assets.ts";
import {detectorFor, evaluate, findingStatements, validateReport} from "./findings.ts";
import {detectorNames, type Detector} from "../../../packages/contracts/detectors.ts";
import {type AppContext, type Runner, body, changed, day, decodeJSON, fail, parse, randomToken, rawBody, sha256} from "./http.ts";

const leaseDuration = 90_000;
const maxAttempts = 3;
const effectiveDetector = "coalesce(j.detector,CASE WHEN a.kind='domain' THEN 'tls' ELSE 'lifecycle' END)";
const liveRunner = "EXISTS (SELECT 1 FROM runners WHERE workspace_id=? AND id=? AND revoked_at IS NULL AND expires_at>?)";
const leasePredicate = "workspace_id=? AND id=? AND runner_id=? AND lease_hash=? AND status='RUNNING' AND lease_until>?";

export async function enqueue(c: AppContext) {
  const {assetId,detector:requested} = await body(c, z.strictObject({assetId: z.uuid(),detector:detector.optional()}));
  const key = parse(z.uuid(), c.req.header("idempotency-key"));
  const workspace = c.get("workspaceId");
  const now = Date.now();
  const id = crypto.randomUUID();
  const {DB} = c.env;
  const asset = await DB.prepare("SELECT kind,target,product,verified_at,scanner_config FROM assets WHERE workspace_id=? AND id=?")
    .bind(workspace,assetId).first<StoredAsset & {verified_at: number | null}>();
  if (!asset) fail(404, "asset_missing", "Asset was not found.");
  const selected = requested ?? defaultDetector(asset);
  if (selected !== defaultDetector(asset) && !(selected === "dns" && asset.kind === "domain")) {
    fail(400,"detector_mismatch","The scanner does not support this asset.");
  }
  const result = await DB.prepare(`
    INSERT INTO scan_jobs (id,workspace_id,asset_id,status,idempotency_key,available_at,created_at,detector)
    SELECT ?,a.workspace_id,a.id,'QUEUED',?,?,?,? FROM assets a
    WHERE a.workspace_id=? AND a.id=? AND ${eligibleAsset}
      AND (SELECT count(*) FROM scan_jobs WHERE workspace_id=a.workspace_id AND created_at>=?)<20
      AND (SELECT count(*) FROM scan_jobs WHERE workspace_id=a.workspace_id AND status IN ('QUEUED','RUNNING'))<30
    ON CONFLICT(workspace_id,idempotency_key) DO NOTHING
  `).bind(id,key,now,now,selected,workspace,assetId,now-proofAge,now-now%day).run();
  if (changed(result)) return c.json({id, status: "QUEUED"}, 201);
  const existing = await DB.prepare("SELECT id,asset_id,status,detector FROM scan_jobs WHERE workspace_id=? AND idempotency_key=?")
    .bind(workspace,key).first<{id: string; asset_id: string; status: string; detector: Detector | null}>();
  if (existing) {
    if (existing.asset_id !== assetId || (existing.detector ?? defaultDetector(asset)) !== selected) fail(409, "idempotency_conflict", "The idempotency key belongs to another scan.");
    return c.json({id: existing.id, status: existing.status});
  }
  if (asset.kind==="domain"||selected==="api") {
    const verified=await DB.prepare(`SELECT id FROM assets a WHERE a.workspace_id=? AND a.id=? AND ${eligibleAsset}`)
      .bind(workspace,assetId,now-proofAge).first();
    if(!verified) fail(409, "domain_unverified", "Verify control of the hostname before running a scan.");
  }
  fail(429, "scan_budget", "The workspace's daily or pending scan budget is exhausted.");
}

export async function cancel(c: AppContext) {
  const result = await c.env.DB.prepare(`
    UPDATE scan_jobs SET status='CANCELLED',finished_at=?,lease_until=NULL
    WHERE workspace_id=? AND id=? AND status IN ('QUEUED','RUNNING')
  `).bind(Date.now(),c.get("workspaceId"),c.req.param("jobId")).run();
  if (!changed(result)) fail(409, "cancel_conflict", "The scan is unavailable or already terminal.");
  return c.body(null, 204);
}

export async function claimJob(c: AppContext) {
  const {DB} = c.env;
  const runner = c.get("runner");
  const {id: runnerId, workspace_id: workspace} = runner;
  const now = Date.now();
  const token = randomToken();
  const leaseHash = await sha256(token);
  const declared = c.req.header("X-Aftermath-Detectors")?.slice(0,300).split(",") ?? ["tls","lifecycle"];
  const capabilities = Object.keys(detectorNames).filter(name=>declared.includes(name)).join(",");
  const results = await DB.batch<{id: string; asset_id: string; detector: Detector | null}>([
    DB.prepare(`UPDATE scan_jobs SET status='FAILED',finished_at=?,lease_until=NULL,error='Runner lease expired after final attempt.'
      WHERE id IN (SELECT id FROM scan_jobs WHERE workspace_id=? AND status='RUNNING' AND attempts>=? AND lease_until<=? LIMIT 30)`)
      .bind(now,workspace,maxAttempts,now),
    DB.prepare(`UPDATE runners SET last_seen_at=? WHERE id=? AND workspace_id=? AND revoked_at IS NULL
      AND (last_seen_at IS NULL OR last_seen_at<=?)`).bind(now,runnerId,workspace,now-60_000),
    DB.prepare(`
      UPDATE scan_jobs SET status='RUNNING',runner_id=?,lease_hash=?,lease_until=?,attempts=attempts+1,
        submission_hash=NULL,commit_nonce=NULL,error=NULL
      WHERE id=(
        SELECT j.id FROM scan_jobs j JOIN assets a ON a.workspace_id=j.workspace_id AND a.id=j.asset_id
        WHERE j.workspace_id=? AND j.attempts<?
          AND (j.status='QUEUED' AND j.available_at<=? OR j.status='RUNNING' AND j.lease_until+((1 << j.attempts)*5000)+abs(random()%5000)<=?)
          AND ${eligibleAsset}
          AND instr(','||?||',',','||${effectiveDetector}||',')>0
          AND (? OR a.product<>'@cron' OR (json_extract(a.scanner_config,'$.maxRuntimeMinutes','$.completionDeadlineMinutes','$.minIntervalMinutes','$.windowDays')='[null,null,null,null]'))
          AND (? OR a.product<>'@api-lifecycle')
          AND NOT EXISTS (SELECT 1 FROM scan_jobs active WHERE active.workspace_id=j.workspace_id
            AND active.asset_id=j.asset_id AND active.status='RUNNING' AND active.lease_until>?)
        ORDER BY j.created_at,j.id LIMIT 1
      )
      AND (SELECT count(*) FROM scan_jobs WHERE workspace_id=? AND status='RUNNING' AND lease_until>?)<2
      AND ${liveRunner}
      RETURNING id,asset_id,detector
    `).bind(runnerId,leaseHash,now+leaseDuration,workspace,maxAttempts,now,now,now-proofAge,capabilities,Number(declared.includes("cron-policy")),
      Number(declared.includes("api-lifecycle")),now,workspace,now,workspace,runnerId,now),
  ]);
  const leased = results[2].results[0];
  if (!leased) return c.body(null, 204);
  const asset = await DB.prepare("SELECT kind,target,product,scanner_config FROM assets WHERE workspace_id=? AND id=?")
    .bind(workspace,leased.asset_id).first<StoredAsset>();
  if (!asset) throw new Error("Leased job is missing its asset");
  console.info(JSON.stringify({event: "job_claimed", requestId: c.get("requestId"), jobId: leased.id}));
  return c.json(claim.parse({version: 1, id: leased.id, leaseToken: token, leaseSeconds: 90, target: asTarget(asset,leased.detector ?? defaultDetector(asset))}));
}

async function leaseHash(c: AppContext) {
  const token = parse(z.string().regex(/^[a-f0-9]{64}$/), c.req.header("x-lease-token"));
  return sha256(token);
}

function leaseArgs(runner: Runner, job: string, hash: string, now: number) {
  return [runner.workspace_id,job,runner.id,hash,now,runner.workspace_id,runner.id,now] as const;
}

export async function heartbeat(c: AppContext) {
  const runner = c.get("runner");
  const now = Date.now();
  const job = parse(z.uuid(), c.req.param("jobId"));
  const result = await c.env.DB.prepare(`UPDATE scan_jobs SET lease_until=? WHERE ${leasePredicate} AND ${liveRunner}`)
    .bind(now+leaseDuration,...leaseArgs(runner,job,await leaseHash(c),now)).run();
  if (!changed(result)) fail(409, "lease_lost", "The scan lease is no longer active.");
  return c.body(null, 204);
}

export async function submit(c: AppContext) {
  const runner = c.get("runner");
  const workspace = runner.workspace_id;
  const job = parse(z.uuid(), c.req.param("jobId"));
  const raw = await rawBody(c, 32_768);
  const [hash, digest] = await Promise.all([leaseHash(c),sha256(raw)]);
  const {DB} = c.env;
  const row = await DB.prepare(`
    SELECT j.status,j.lease_hash,j.submission_hash,j.asset_id,j.attempts,j.detector,a.kind,a.target,a.product,a.criticality,a.mitigated,a.scanner_config
    FROM scan_jobs j JOIN assets a ON a.workspace_id=j.workspace_id AND a.id=j.asset_id
    WHERE j.workspace_id=? AND j.id=? AND j.runner_id=?
  `).bind(workspace,job,runner.id).first<{
    status: string; lease_hash: string; submission_hash: string | null; asset_id: string; attempts: number;
    kind: string; target: string; product: string; detector: Detector | null; scanner_config: string | null; criticality: "low"|"standard"|"critical"; mitigated:number;
  }>();
  if (!row || row.lease_hash !== hash) fail(409, "lease_lost", "The scan lease is no longer active.");
  if (row.submission_hash === digest) return c.json({status: row.status, duplicate: true});
  if (row.status !== "RUNNING") fail(409, "lease_lost", "The scan lease is no longer active.");
  const value = parse(report, decodeJSON(raw));
  const selected = row.detector ?? defaultDetector(row);
  const target = asTarget(row,selected);
  if (value.detector !== selected || detectorFor(value.target) !== selected || JSON.stringify(value.target) !== JSON.stringify(target)) {
    fail(400, "target_mismatch", "The report target does not match the leased asset.");
  }
  const now = Date.now();
  validateReport(value,now);
  const nonce = randomToken();
  const success = value.outcome === "ok" && value.observation;
  const status = success ? "COMPLETED" : row.attempts >= maxAttempts ? "FAILED" : "QUEUED";
  const nextAttempt = now + (2 ** row.attempts) * 5000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 5000);
  const statements = [DB.prepare(`
    UPDATE scan_jobs SET status=?,available_at=?,finished_at=?,lease_until=NULL,commit_nonce=?,submission_hash=?,error=?
    WHERE ${leasePredicate} AND ${liveRunner}
  `).bind(status,nextAttempt,status === "QUEUED" ? null : now,nonce,digest,value.error ?? null,...leaseArgs(runner,job,hash,now))];
  if (success) {
    statements.push(DB.prepare(`
      INSERT INTO scan_results (workspace_id,job_id,detector,observed_at,observation)
      SELECT workspace_id,id,?,?,? FROM scan_jobs WHERE workspace_id=? AND id=? AND commit_nonce=?
    `).bind(value.detector,Date.parse(value.observedAt),JSON.stringify(success),workspace,job,nonce));
    let previous;
    if (value.detector === "dns") {
      const stored = await DB.prepare(`SELECT r.observation FROM scan_results r JOIN scan_jobs j
        ON j.workspace_id=r.workspace_id AND j.id=r.job_id WHERE r.workspace_id=? AND j.asset_id=? AND r.detector='dns'
        ORDER BY j.finished_at DESC LIMIT 1`).bind(workspace,row.asset_id).first<{observation:string}>();
      if (stored) previous = observation.safeParse(JSON.parse(stored.observation)).data;
    }
    const evaluation=evaluate(value,Date.parse(value.observedAt),previous);
    const impacted=evaluation.signals.length ? trace(await readGraph(DB,workspace),row.asset_id,"downstream").length : 0;
    statements.push(...await findingStatements(DB,workspace,job,row.asset_id,nonce,value,success,now,row.criticality,evaluation,impacted,row.mitigated===1));
  }
  const committed = await DB.batch(statements);
  if (!changed(committed[0])) {
    const duplicate = await DB.prepare("SELECT status FROM scan_jobs WHERE workspace_id=? AND id=? AND runner_id=? AND lease_hash=? AND submission_hash=?")
      .bind(workspace,job,runner.id,hash,digest).first<{status: string}>();
    if (duplicate) return c.json({status: duplicate.status, duplicate: true});
    fail(409, "lease_lost", "The scan lease is no longer active.");
  }
  let rowsRead=0,rowsWritten=0;
  for(const statement of committed){
    rowsRead+=statement.meta.rows_read??0;
    rowsWritten+=statement.meta.rows_written??0;
  }
  console.info(JSON.stringify({event:"job_result",requestId:c.get("requestId"),jobId:job,detector:value.detector,status,durationMs:value.durationMs,
    d1BatchStatements:committed.length,d1BatchRowsRead:rowsRead,d1BatchRowsWritten:rowsWritten}));
  return c.json({status, duplicate: false});
}
