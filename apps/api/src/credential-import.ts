import {z} from "zod";
import {name} from "./assets.ts";
import {body,fail,type AppContext} from "./http.ts";

const entries=z.array(z.strictObject({name,label:name,expiresOn:z.iso.date()})).min(1).max(20);

export async function importCredentialMetadata(c:AppContext) {
  const {credentials}=await body(c,z.strictObject({credentials:entries}));
  if(new Set(credentials.map(item=>item.label)).size!==credentials.length)
    fail(400,"credential_duplicates","Use one metadata record per credential label.");
  const records=credentials.map(item=>({
    id:crypto.randomUUID(),name:item.name,label:item.label,
    configuration:JSON.stringify({kind:"credential",label:item.label,expiresOn:item.expiresOn}),
  }));
  const workspace=c.get("workspaceId");
  const now=Date.now();
  const result=await c.env.DB.prepare(`
    WITH incoming AS MATERIALIZED (
      SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.name') AS name,
        json_extract(value,'$.label') AS label,json_extract(value,'$.configuration') AS configuration
      FROM json_each(?1)
    ), eligible AS MATERIALIZED (
      SELECT (SELECT count(*) FROM assets WHERE workspace_id=?2)+
        (SELECT count(*) FROM incoming i WHERE NOT EXISTS (
          SELECT 1 FROM assets a WHERE a.workspace_id=?2 AND a.kind='software' AND a.product='@credential' AND a.target=i.label
        ))<=50 AND NOT EXISTS (
          SELECT 1 FROM incoming i JOIN assets a ON a.workspace_id=?2 AND a.kind='software' AND a.product='@credential' AND a.target=i.label
          JOIN scan_jobs j ON j.workspace_id=?2 AND j.asset_id=a.id AND j.status IN ('QUEUED','RUNNING')
          WHERE a.scanner_config<>i.configuration
        ) AS allowed
    )
    INSERT INTO assets(id,workspace_id,kind,product,target,name,scanner_config,verified_at,created_at)
    SELECT i.id,?2,'software','@credential',i.label,i.name,i.configuration,?3,?3 FROM incoming i
    WHERE (SELECT allowed FROM eligible)
    ON CONFLICT(workspace_id,kind,product,target) DO UPDATE SET name=excluded.name,scanner_config=excluded.scanner_config
    RETURNING id,target AS label`).bind(JSON.stringify(records),workspace,now).all();
  if(result.results.length!==credentials.length)
    fail(409,"credential_import_conflict","Credential metadata was not saved. Check the asset limit and finish or cancel affected active scans.");
  return c.json({items:result.results},200);
}
