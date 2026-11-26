import {visibleFinding} from "./finding-workflow.ts";
import {z} from "zod";
import {body, changed, day, fail, randomToken, type AppContext, type Bindings, type Fetcher} from "./http.ts";
import {name} from "./assets.ts";

const ranks={low:1,medium:2,high:3,critical:4};
const configuration=z.discriminatedUnion("provider",[
  z.strictObject({provider:z.literal("discord"),url:z.string().regex(/^https:\/\/discord\.com\/api\/webhooks\/\d{5,25}\/[A-Za-z0-9_-]{15,150}$/)}),
  z.strictObject({provider:z.literal("telegram"),token:z.string().regex(/^\d{5,24}:[A-Za-z0-9_-]{20,120}$/),chatId:z.string().regex(/^-?\d{4,24}$/)}),
  z.strictObject({provider:z.literal("webhook"),path:z.string().max(160).regex(/^\/[A-Za-z0-9_/-]+$/),signingKey:z.string().min(24).max(160)}),
]);
const channel=z.strictObject({
  name, cadence:z.enum(["immediate","daily","weekly"]), minimum:z.enum(["low","medium","high","critical"]), configuration,
});
type Config=z.infer<typeof configuration>;
type Delivery={id:string;workspace_id:string;channel_id:string;message:string;attempts:number};

async function encryptionKey(env:Bindings,usage:KeyUsage) {
  const value=env.NOTIFICATION_KEY;
  if (!value||!/^[a-f0-9]{64}$/i.test(value)) fail(503,"notification_config","Configure a 32-byte NOTIFICATION_KEY in the Worker.");
  const bytes=Uint8Array.from(value.match(/../g)!,part=>parseInt(part,16));
  return crypto.subtle.importKey("raw",bytes,"AES-GCM",false,[usage]);
}

function encode(bytes:Uint8Array) {return btoa(String.fromCharCode(...bytes));}
function decode(raw:string) {return Uint8Array.from(atob(raw),part=>part.charCodeAt(0));}

async function protect(env:Bindings,workspace:string,id:string,config:Config) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const additionalData=new TextEncoder().encode(workspace+":"+id);
  const encoded=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData},await encryptionKey(env,"encrypt"),new TextEncoder().encode(JSON.stringify(config)));
  return encode(iv)+"."+encode(new Uint8Array(encoded));
}

async function readConfig(env:Bindings,workspace:string,id:string,encrypted:string) {
  const [iv,cipher]=encrypted.split(".");
  const raw=await crypto.subtle.decrypt({name:"AES-GCM",iv:decode(iv),additionalData:new TextEncoder().encode(workspace+":"+id)},await encryptionKey(env,"decrypt"),decode(cipher));
  return configuration.parse(JSON.parse(new TextDecoder().decode(raw)));
}

function webhookURL(env:Bindings,path:string) {
  let url:URL;
  try {url=new URL(env.NOTIFICATION_WEBHOOK_ORIGIN??"");}
  catch {return fail(503,"webhook_origin","Configure the approved generic webhook origin.");}
  if (url.protocol!=="https:"||url.port||url.href!==url.origin+"/"||!url.hostname.includes(".")||/^\d/.test(url.hostname)||url.hostname.endsWith(".localhost")) {
    fail(503,"webhook_origin","The generic webhook must use the approved HTTPS origin.");
  }
  const target=new URL(path,url);
  if (target.origin!==url.origin) fail(400,"webhook_path","Choose a path on the approved webhook origin.");
  return target;
}

export async function addNotification(c:AppContext){
  const input=await body(c,channel);
  if (input.configuration.provider==="webhook") webhookURL(c.env,input.configuration.path);
  const id=crypto.randomUUID(), workspace=c.get("workspaceId");
  const next=input.cadence==="immediate"?null:Date.now()+day*(input.cadence==="daily"?1:7);
  const ciphertext=await protect(c.env,workspace,id,input.configuration);
  const saved=await c.env.DB.prepare(`INSERT INTO notification_channels (id,workspace_id,name,provider,credentials,cadence,severity_floor,next_at)
    SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM notification_channels WHERE workspace_id=?)<5`)
    .bind(id,workspace,input.name,input.configuration.provider,ciphertext,input.cadence,ranks[input.minimum],next,workspace).run();
  if (!changed(saved))fail(409,"notification_budget","The workspace notification channel limit has been reached.");
  return c.json({id},201);
}

export async function listNotifications(c:AppContext){
  const workspace=c.get("workspaceId");
  const results=await c.env.DB.batch([
    c.env.DB.prepare("SELECT id,name,provider,cadence,severity_floor,next_at FROM notification_channels WHERE workspace_id=? ORDER BY name LIMIT 5").bind(workspace),
    c.env.DB.prepare("SELECT id,channel_id,message,status,attempts,sent_at FROM notification_outbox WHERE workspace_id=? ORDER BY available_at DESC LIMIT 25").bind(workspace),
  ]);
  return c.json({items:results[0].results,deliveries:results[1].results});
}
export async function removeNotification(c:AppContext){
  const result=await c.env.DB.prepare("DELETE FROM notification_channels WHERE workspace_id=? AND id=?").bind(c.get("workspaceId"),c.req.param("channelId")).run();
  if (!changed(result))fail(404,"notification_missing","Notification channel was not found.");
  return c.body(null,204);
}

export async function runNotifications(env:Bindings,fetcher:Fetcher,now=Date.now()){
  if (!env.NOTIFICATION_KEY) return;
  const {DB}=env;
  const due=await DB.prepare("SELECT id,workspace_id,cadence,severity_floor,next_at FROM notification_channels WHERE next_at<=? ORDER BY next_at LIMIT 6")
    .bind(now).all<{id:string;workspace_id:string;cadence:string;severity_floor:number;next_at:number}>();
  for(const channel of due.results){
    const interval=channel.cadence==="daily"?day:7*day;
    const next=channel.next_at+(Math.floor((now-channel.next_at)/interval)+1)*interval;
    await DB.batch([
      DB.prepare(`INSERT INTO notification_outbox (id,workspace_id,channel_id,event_key,message,available_at)
        SELECT ?,c.workspace_id,c.id,?,'Aftermath digest. '||(SELECT count(*) FROM findings f WHERE f.workspace_id=c.workspace_id
          AND f.status<>'resolved' AND ${visibleFinding} AND CASE f.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END>=c.severity_floor)
          ||' active findings meet your threshold.',? FROM notification_channels c WHERE c.id=? AND c.next_at=?
        ON CONFLICT(channel_id,event_key) DO NOTHING`).bind(crypto.randomUUID(),"digest:"+channel.next_at,now,channel.id,channel.next_at),
      DB.prepare("UPDATE notification_channels SET next_at=? WHERE id=? AND next_at=?").bind(next,channel.id,channel.next_at),
    ]);
  }

  const lease=randomToken();
  await DB.prepare("UPDATE notification_outbox SET status='failed',lease=NULL WHERE status='sending' AND available_at<=? AND attempts>=5").bind(now).run();
  const {results}=await DB.prepare(`UPDATE notification_outbox SET status='sending',available_at=?,attempts=attempts+1,lease=?
    WHERE id IN (SELECT id FROM notification_outbox WHERE status IN ('pending','sending') AND available_at<=? AND attempts<5 ORDER BY available_at LIMIT 5)
    RETURNING id,workspace_id,channel_id,message,attempts`).bind(now+60_000,lease,now).all<Delivery>();
  await Promise.all(results.map(async item=>{
    let delivered: boolean;
    try{
      const row=await DB.prepare("SELECT credentials FROM notification_channels WHERE workspace_id=? AND id=?").bind(item.workspace_id,item.channel_id).first<{credentials:string}>();
      if (!row) return;
      const config=await readConfig(env,item.workspace_id,item.channel_id,row.credentials);
      delivered=await send(env,fetcher,config,item,now);
    }catch{delivered=false;}
    const backoff=Math.min(6*60*60_000,(2**item.attempts)*60_000);
    await DB.prepare(`UPDATE notification_outbox SET status=?,available_at=?,lease=NULL,sent_at=?
      WHERE workspace_id=? AND id=? AND lease=?`).bind(delivered?"sent":item.attempts===5?"failed":"pending",now+backoff,delivered?now:null,item.workspace_id,item.id,lease).run();
  }));
}

async function send(env:Bindings,fetcher:Fetcher,config:Config,item:Delivery,now:number){
  const site=env.PUBLIC_ORIGIN;
  const text=site?item.message+" "+site+"/app":item.message;
  const headers=new Headers({"Content-Type":"application/json"});
  let url:string|URL, payload:string;
  switch(config.provider){
    case "discord":
      url=config.url;
      payload=JSON.stringify({content:text,allowed_mentions:{parse:[]}});
      break;
    case "telegram":
      url="https://api.telegram.org/bot"+config.token+"/sendMessage";
      payload=JSON.stringify({chat_id:config.chatId,text,link_preview_options:{is_disabled:true}});
      break;
    case "webhook":{
      url=webhookURL(env,config.path);
      payload=JSON.stringify({id:item.id,message:item.message,site});
      const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(config.signingKey),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
      const signed=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(now+"."+payload));
      headers.set("X-Aftermath-Timestamp",String(now));
      headers.set("X-Aftermath-Signature",Array.from(new Uint8Array(signed),value=>value.toString(16).padStart(2,"0")).join(""));
      break;
    }
  }
  headers.set("Idempotency-Key",item.id);
  const response=await fetcher(url,{method:"POST",headers,body:payload,redirect:"manual",signal:AbortSignal.timeout(6000)});
  if (config.provider==="telegram"&&response.ok) {
    const result=z.object({ok:z.literal(true)}).safeParse(await response.json());
    return result.success;
  }
  await response.body?.cancel();
  return response.ok;
}
