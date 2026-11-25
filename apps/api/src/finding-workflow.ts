import {z} from "zod";
import {body, day, fail, type AppContext} from "./http.ts";

export const visibleFinding = "(f.disposition IS NULL OR (f.disposition='snoozed' AND f.snoozed_until<=unixepoch()*1000))";

const change=z.discriminatedUnion("action",[
  z.strictObject({action:z.enum(["accepted","false_positive","clear"])}),
  z.strictObject({action:z.literal("snoozed"),until:z.iso.datetime()}),
  z.strictObject({action:z.literal("assign"),assignee:z.string().max(100).nullable()}),
]);

export async function changeWorkflow(c:AppContext){
  const event=await body(c,change);
  const workspace=c.get("workspaceId");
  const id=c.req.param("findingId");
  const now=Date.now();
  const actor=c.get("user").login;
  const db=c.env.DB;
  let result;
  if(event.action==="assign"){
    let assignee:string|null=null;
    if(event.assignee!==null){
      assignee=await db.prepare(`SELECT u.id FROM users u JOIN workspace_members m ON u.id=m.user_id
        WHERE m.workspace_id=? AND u.login=?`).bind(workspace,event.assignee).first<string>("id");
      if(!assignee)fail(404,"assignee","The assignee must belong to this workspace.");
    }
    result=await db.prepare("UPDATE findings SET assignee_user_id=?,status_actor=?,status_updated_at=? WHERE workspace_id=? AND id=? RETURNING id")
      .bind(assignee,actor,now,workspace,id).first();
  }else{
    const until=event.action==="snoozed"?Date.parse(event.until):null;
    if(until!==null&&(until<=now||until>now+90*day))fail(400,"snooze_range","Choose a future time within 90 days.");
    result=await db.prepare("UPDATE findings SET disposition=?,snoozed_until=?,status_actor=?,status_updated_at=? WHERE workspace_id=? AND id=? RETURNING id")
      .bind(event.action==="clear"?null:event.action,until,actor,now,workspace,id).first();
  }
  if(!result)fail(404,"finding_missing","Finding was not found.");
  return c.json(result);
}
