import {z} from "zod";
import {body, changed, fail, type AppContext} from "./http.ts";

import type {Edge} from "../../../packages/contracts/dependency-paths.ts";
type Node={id:string;name:string;kind:string};

export async function readGraph(db:D1Database,workspace:string){
  const result=await db.prepare("SELECT asset_id,depends_on_id FROM asset_dependencies WHERE workspace_id=? ORDER BY asset_id,depends_on_id LIMIT 200")
    .bind(workspace).all<Edge>();
  return result.results;
}

export async function countDownstream(db:D1Database,workspace:string,asset:string){
  // UNION visits each reachable asset once even when the graph contains cycles.
  return (await db.prepare(`WITH RECURSIVE affected(id) AS (
    SELECT ?2 UNION SELECT edge.asset_id FROM affected
    JOIN asset_dependencies edge ON edge.workspace_id=?1 AND edge.depends_on_id=affected.id
  ) SELECT count(*)-1 AS reachable FROM affected`).bind(workspace,asset).first<number>("reachable"))??0;
}

export async function graphView(c:AppContext){
  const workspace=c.get("workspaceId");
  const [nodes,edges]=await Promise.all([c.env.DB.prepare(`SELECT id,name,CASE WHEN kind='domain' THEN kind ELSE coalesce(json_extract(scanner_config,'$.kind'),kind) END AS kind
    FROM assets WHERE workspace_id=? ORDER BY name LIMIT 50`).bind(workspace).all<Node>(),readGraph(c.env.DB,workspace)]);
  return c.json({nodes:nodes.results,edges});
}

const edgeInput=z.strictObject({assetId:z.uuid(),dependsOnId:z.uuid()});
export async function addEdge(c:AppContext){
  const {assetId,dependsOnId}=await body(c,edgeInput);
  if(assetId===dependsOnId)fail(400,"graph_self","Choose two different assets.");
  const workspace=c.get("workspaceId");
  const result=await c.env.DB.prepare(`INSERT INTO asset_dependencies(workspace_id,asset_id,depends_on_id,created_at)
    SELECT a.workspace_id,a.id,b.id,? FROM assets a JOIN assets b ON a.workspace_id=b.workspace_id
    WHERE a.workspace_id=? AND a.id=? AND b.id=? AND (SELECT count(*) FROM asset_dependencies WHERE workspace_id=?)<200
    ON CONFLICT DO NOTHING`).bind(Date.now(),workspace,assetId,dependsOnId,workspace).run();
  if(!changed(result))fail(409,"graph_edge","The relationship is unavailable, already exists or exceeds the workspace limit.");
  return c.json({assetId,dependsOnId},201);
}

export async function removeEdge(c:AppContext){
  const removed=await c.env.DB.prepare("DELETE FROM asset_dependencies WHERE workspace_id=? AND asset_id=? AND depends_on_id=?")
    .bind(c.get("workspaceId"),c.req.param("assetId"),c.req.param("dependsOnId")).run();
  if(!changed(removed))fail(404,"graph_edge","No matching relationship was found.");
  return c.body(null,204);
}
