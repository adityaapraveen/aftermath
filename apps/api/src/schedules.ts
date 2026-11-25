import {z} from "zod";
import {detector} from "../../../packages/contracts/index.ts";
import {defaultDetector, eligibleAsset, proofAge, type StoredAsset} from "./assets.ts";
import {body, changed, day, fail, type AppContext} from "./http.ts";

export async function addSchedule(c: AppContext) {
  const {assetId, detector:requested, minutes}=await body(c,z.strictObject({
    assetId:z.uuid(),detector:detector.optional(),minutes:z.literal([60,360,1440,10080]),
  }));
  const workspace=c.get("workspaceId");
  const row=await c.env.DB.prepare("SELECT kind,target,product FROM assets WHERE workspace_id=? AND id=?")
    .bind(workspace,assetId).first<StoredAsset>();
  if (!row) fail(404,"asset_missing","Asset was not found.");
  const selected=requested??defaultDetector(row);
  if (selected!==defaultDetector(row)&&!(row.kind==="domain"&&selected==="dns")) fail(400,"schedule_detector","Choose a scanner supported by this asset.");
  const id=crypto.randomUUID();
  const result=await c.env.DB.prepare(`INSERT INTO scan_schedules(id,workspace_id,asset_id,detector,interval_minutes,next_at)
    SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM scan_schedules WHERE workspace_id=?)<20
    ON CONFLICT(workspace_id,asset_id,detector) DO UPDATE SET interval_minutes=excluded.interval_minutes,next_at=excluded.next_at
    RETURNING id`).bind(id,workspace,assetId,selected,minutes,Date.now()+minutes*60_000,workspace).first<{id:string}>();
  if (!result) fail(409,"schedule_budget","The workspace schedule limit has been reached.");
  return c.json(result,201);
}

export async function listSchedules(c: AppContext){
  const {results}=await c.env.DB.prepare(`SELECT s.id,s.asset_id,s.detector,s.interval_minutes,s.next_at,s.last_outcome,a.name AS asset_name
    FROM scan_schedules s JOIN assets a ON a.workspace_id=s.workspace_id AND a.id=s.asset_id WHERE s.workspace_id=? ORDER BY s.next_at LIMIT 20`)
    .bind(c.get("workspaceId")).all();
  return c.json({items:results});
}

export async function removeSchedule(c: AppContext){
  const result=await c.env.DB.prepare("DELETE FROM scan_schedules WHERE workspace_id=? AND id=?")
    .bind(c.get("workspaceId"),c.req.param("scheduleId")).run();
  if (!changed(result)) fail(404,"schedule_missing","Schedule was not found.");
  return c.body(null,204);
}

type Due={id:string;workspace_id:string;asset_id:string;detector:string;interval_minutes:number;next_at:number};

export async function runSchedules(DB:D1Database,now=Date.now()) {
  const {results}=await DB.prepare("SELECT * FROM scan_schedules WHERE next_at<=? ORDER BY next_at,id LIMIT 12").bind(now).all<Due>();
  if (!results.length) return;
  const operations=[];
  for(const s of results){
    const key=`schedule:${s.id}:${s.next_at}`;
    const interval=s.interval_minutes*60_000;
    const next=s.next_at+(Math.floor((now-s.next_at)/interval)+1)*interval;
    operations.push(DB.prepare(`
      INSERT INTO scan_jobs (id,workspace_id,asset_id,status,idempotency_key,available_at,created_at,detector)
      SELECT ?,a.workspace_id,a.id,'QUEUED',?,?,?,? FROM assets a
      WHERE a.workspace_id=? AND a.id=? AND ${eligibleAsset}
      AND EXISTS (SELECT 1 FROM scan_schedules WHERE id=? AND workspace_id=? AND next_at=?)
      AND (SELECT count(*) FROM scan_jobs WHERE workspace_id=a.workspace_id AND created_at>=?)<20
      AND (SELECT count(*) FROM scan_jobs WHERE workspace_id=a.workspace_id AND status IN ('QUEUED','RUNNING'))<30
      ON CONFLICT(workspace_id,idempotency_key) DO NOTHING
    `).bind(crypto.randomUUID(),key,now,now,s.detector,s.workspace_id,s.asset_id,now-proofAge,s.id,s.workspace_id,s.next_at,now-now%day),
    DB.prepare(`
      UPDATE scan_schedules SET next_at=?,last_outcome=CASE WHEN EXISTS (SELECT 1 FROM scan_jobs WHERE workspace_id=? AND idempotency_key=?)
      THEN 'queued' ELSE 'skipped because of budget or verification' END WHERE workspace_id=? AND id=? AND next_at=?
    `).bind(next,s.workspace_id,key,s.workspace_id,s.id,s.next_at));
  }
  await DB.batch(operations);
}
