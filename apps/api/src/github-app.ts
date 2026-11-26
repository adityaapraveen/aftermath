import {z} from "zod";
import {body, changed, decodeJSON, fail, parse, randomToken, rawBody, sha256, type AppContext, type Bindings, type Fetcher} from "./http.ts";

const gitName=z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/).refine(name=>name!=="."&&name!=="..");
const sha=z.string().regex(/^[a-f0-9]{40}$/);
const repoRecord=z.object({
  id:z.int().positive(),name:gitName,owner:z.object({login:gitName}),default_branch:z.string().min(1).max(200),private:z.boolean(),
});
const installationRecord=z.object({id:z.int().positive(),target_type:z.enum(["User","Organization"]),account:z.object({id:z.int(),login:gitName})});
const standardHeaders={"User-Agent":"Aftermath",Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"};
const installationToken=z.object({token:z.string().min(1).max(2048)});
type Repository={id:number;workspace_id:string;installation_id:number;owner:string;repository:string;default_branch:string;private:number};
type Activity={id:string;workspace_id:string;repository_id:number;commit_sha:string;base_sha:string;attempts:number};

function base64url(bytes:Uint8Array) {return btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");}
function bytes(raw:string){return Uint8Array.from(atob(raw),value=>value.charCodeAt(0));}

async function jwt(env:Bindings) {
  if (!env.GITHUB_APP_ID||!/^\d+$/.test(env.GITHUB_APP_ID)||!env.GITHUB_APP_PRIVATE_KEY) fail(503,"github_app_setup","Configure the GitHub App ID and PKCS#8 private key.");
  const start=Math.floor(Date.now()/1000);
  const encoder=new TextEncoder();
  const input=[{alg:"RS256",typ:"JWT"},{iat:start-30,exp:start+480,iss:env.GITHUB_APP_ID}]
    .map(part=>base64url(encoder.encode(JSON.stringify(part)))).join(".");
  const pem=env.GITHUB_APP_PRIVATE_KEY.replaceAll("\\n","\n").replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"");
  const key=await crypto.subtle.importKey("pkcs8",bytes(pem),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
  const signature=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,encoder.encode(input));
  return input+"."+base64url(new Uint8Array(signature));
}

async function github(fetcher:Fetcher,endpoint:string,token:string,send?:unknown,allowMissing=false):Promise<unknown>{
  const url="https://api.github.com"+endpoint;
  const response=await fetcher(url,{method:send===undefined?"GET":"POST",headers:{...standardHeaders,Authorization:"Bearer "+token,
    ...(send===undefined?{}:{"Content-Type":"application/json"})},body:send===undefined?undefined:JSON.stringify(send),redirect:"manual",signal:AbortSignal.timeout(6500)});
  if (allowMissing&&response.status===404) return null;
  if (!response.ok) fail(502,"github_unavailable","GitHub could not complete the application request.");
  const length=Number(response.headers.get("Content-Length")??0);
  if (length>512_000) fail(502,"github_payload","GitHub returned too much data.");
  const reader=response.body?.getReader();
  if(!reader) fail(502,"github_payload","GitHub returned an empty response.");
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let consumed=0,raw="";
  for(;;){
    const part=await reader.read();
    if(part.done)break;
    consumed+=part.value.byteLength;
    if(consumed>512_000){await reader.cancel();fail(502,"github_payload","GitHub returned too much data.");}
    raw+=decoder.decode(part.value,{stream:true});
  }
  return decodeJSON(raw+decoder.decode());
}

async function getInstallationToken(env:Bindings,fetcher:Fetcher,id:number,repo?:number){
  const scope=repo?{repository_ids:[repo],permissions:{contents:"read",checks:"write"}}:{permissions:{contents:"read"}};
  return parse(installationToken,await github(fetcher,`/app/installations/${id}/access_tokens`,await jwt(env),scope)).token;
}

export async function linkInstallation(c:AppContext,fetcher:Fetcher){
  const {installationId}=await body(c,z.strictObject({installationId:z.int().positive()}));
  const installation=parse(installationRecord,await github(fetcher,`/app/installations/${installationId}`,await jwt(c.env)));
  const actor=await c.env.DB.prepare("SELECT github_id FROM users WHERE id=?").bind(c.get("user").id).first<string>("github_id");
  if (installation.id!==installationId||installation.target_type!=="User"||String(installation.account.id)!==actor)
    fail(403,"installation_owner","Link a personal GitHub App installation you own.");
  const workspace=c.get("workspaceId");
  const row=await c.env.DB.prepare(`INSERT INTO github_installations (id,workspace_id,account)
    SELECT ?,?,? WHERE (SELECT count(*) FROM github_installations WHERE workspace_id=?)<3 ON CONFLICT(id) DO NOTHING RETURNING id`)
    .bind(installation.id,workspace,installation.account.login,workspace).first();
  if(!row) fail(409,"installation_conflict","The installation is already linked or the workspace limit was reached.");
  return c.json(row,201);
}

export async function githubSettings(c:AppContext){
  const workspace=c.get("workspaceId");
  const results=await c.env.DB.batch([
    c.env.DB.prepare("SELECT id,account FROM github_installations WHERE workspace_id=? ORDER BY account").bind(workspace),
    c.env.DB.prepare("SELECT id,installation_id,owner,repository,default_branch,private FROM github_repositories WHERE workspace_id=? AND enabled=1 ORDER BY repository").bind(workspace),
    c.env.DB.prepare(`SELECT g.id,g.commit_sha,g.state,g.summary,g.created_at,r.repository FROM github_activity g
      JOIN github_repositories r ON g.workspace_id=r.workspace_id AND g.repository_id=r.id
      WHERE g.workspace_id=? AND r.enabled=1 ORDER BY g.created_at DESC LIMIT 20`).bind(workspace),
  ]);
  return c.json({installations:results[0].results,repositories:results[1].results,activity:results[2].results,installUrl:c.env.GITHUB_APP_SLUG&&/^[a-z0-9-]+$/.test(c.env.GITHUB_APP_SLUG)?"https://github.com/apps/"+c.env.GITHUB_APP_SLUG+"/installations/new":null});
}

async function installedRepos(c:AppContext,fetcher:Fetcher,id:number){
  const linked=await c.env.DB.prepare("SELECT id FROM github_installations WHERE workspace_id=? AND id=?").bind(c.get("workspaceId"),id).first();
  if (!linked) fail(404,"installation_missing","Installation was not found in this workspace.");
  const authorization=await getInstallationToken(c.env,fetcher,id);
  return parse(z.object({repositories:z.array(repoRecord).max(100)}),await github(fetcher,"/installation/repositories?per_page=100",authorization)).repositories;
}

export async function discoverRepositories(c:AppContext,fetcher:Fetcher){
  const id=parse(z.coerce.number().int().positive(),c.req.param("installationId"));
  return c.json({items:await installedRepos(c,fetcher,id)});
}

export async function enrollRepository(c:AppContext,fetcher:Fetcher){
  const {installationId,repositoryId}=await body(c,z.strictObject({installationId:z.int().positive(),repositoryId:z.int().positive()}));
  const available=await installedRepos(c,fetcher,installationId);
  const chosen=available.find(repo=>repo.id===repositoryId);
  if (!chosen) fail(404,"repository_scope","Select a repository approved by this installation.");
  const workspace=c.get("workspaceId");
  const row=await c.env.DB.prepare(`INSERT INTO github_repositories(id,workspace_id,installation_id,owner,repository,default_branch,private)
    SELECT ?,?,?,?,?,?,? WHERE (SELECT count(*) FROM github_repositories WHERE workspace_id=? AND enabled=1)<15
    ON CONFLICT(id) DO UPDATE SET enabled=1,owner=excluded.owner,repository=excluded.repository,default_branch=excluded.default_branch,private=excluded.private
    WHERE github_repositories.workspace_id=excluded.workspace_id AND github_repositories.installation_id=excluded.installation_id RETURNING id`)
    .bind(chosen.id,workspace,installationId,chosen.owner.login,chosen.name,chosen.default_branch,Number(chosen.private),workspace).first();
  if (!row) fail(409,"repository_conflict","Repository enrollment conflicts with another workspace or exceeds the limit.");
  return c.json(row,201);
}

export async function unlinkInstallation(c:AppContext){
  const id=parse(z.coerce.number().int().positive(),c.req.param("installationId"));
  const result=await c.env.DB.prepare("DELETE FROM github_installations WHERE workspace_id=? AND id=?").bind(c.get("workspaceId"),id).run();
  if(!changed(result)) fail(404,"installation_missing","Installation was not found.");
  return c.body(null,204);
}

async function enqueueReview(DB:D1Database,repo:Repository,id:string,ref:string,base:string){
  const now=Date.now();
  const result=await DB.prepare(`INSERT INTO github_activity(id,workspace_id,repository_id,commit_sha,base_sha,available_at,created_at)
    SELECT ?,?,?,?,?,?,? WHERE (SELECT count(*) FROM github_activity WHERE workspace_id=? AND created_at>=?)<30
    ON CONFLICT DO NOTHING`).bind(id,repo.workspace_id,repo.id,ref,base,now,now,repo.workspace_id,now-86_400_000).run();
  return changed(result);
}

export async function requestReview(c:AppContext,fetcher:Fetcher){
  const id=parse(z.coerce.number().int().positive(),c.req.param("repositoryId"));
  const repo=await c.env.DB.prepare("SELECT * FROM github_repositories WHERE id=? AND workspace_id=? AND enabled=1").bind(id,c.get("workspaceId")).first<Repository>();
  if(!repo) fail(404,"repository_missing","Repository was not found in this workspace.");
  const token=await getInstallationToken(c.env,fetcher,repo.installation_id,repo.id);
  const commit=parse(z.object({sha}),await github(fetcher,`/repos/${repo.owner}/${repo.repository}/commits/${encodeURIComponent(repo.default_branch)}`,token));
  const queued=await enqueueReview(c.env.DB,repo,crypto.randomUUID(),commit.sha,"");
  return c.json({queued},202);
}

export async function githubWebhook(c:AppContext) {
  const secret=c.env.GITHUB_WEBHOOK_SECRET;
  const signature=c.req.header("X-Hub-Signature-256")?.match(/^sha256=([a-f0-9]{64})$/)?.[1];
  if(!secret||!signature) fail(401,"webhook_signature","GitHub webhook signature is required.");
  const raw=await rawBody(c,256_000);
  const mac=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  if(!await crypto.subtle.verify("HMAC",mac,Uint8Array.from(signature.match(/../g)!,part=>parseInt(part,16)),new TextEncoder().encode(raw)))
    fail(401,"webhook_signature","GitHub webhook signature could not be verified.");
  const event=c.req.header("X-GitHub-Event");
  if (event==="ping") return c.json({received:true});
  const incoming=decodeJSON(raw);
  const envelope=parse(z.object({installation:z.object({id:z.int().positive()}),action:z.string().optional()}),incoming);
  const installation=envelope.installation.id;
  if(event==="installation"&&envelope.action==="deleted"){
    await c.env.DB.prepare("DELETE FROM github_installations WHERE id=?").bind(installation).run();
    return c.json({received:true});
  }
  if(event==="installation_repositories"){
    const removed=parse(z.object({repositories_removed:z.array(z.object({id:z.int()})).max(100).default([])}),incoming).repositories_removed;
    if(removed.length)await c.env.DB.prepare(`UPDATE github_repositories SET enabled=0 WHERE installation_id=? AND id IN (SELECT value FROM json_each(?))`)
      .bind(installation,JSON.stringify(removed.map(item=>item.id))).run();
    return c.json({received:true});
  }
  if(event!=="push"&&event!=="pull_request") return c.json({received:true});
  const repository=parse(z.object({repository:z.object({id:z.int()})}),incoming).repository.id;
  const repo=await c.env.DB.prepare("SELECT * FROM github_repositories WHERE id=? AND installation_id=? AND enabled=1")
    .bind(repository,installation).first<Repository>();
  if(!repo) return c.json({received:true});
  let ref:string,base="";
  if(event==="push"){
    const branch=parse(z.object({after:sha,ref:z.string(),deleted:z.boolean().optional()}),incoming);
    if(branch.deleted||branch.ref!=="refs/heads/"+repo.default_branch) return c.json({received:true});
    ref=branch.after;
  }else{
    if(!["opened","reopened","synchronize"].includes(envelope.action??""))return c.json({received:true});
    const pr=parse(z.object({pull_request:z.object({head:z.object({sha,repo:z.object({id:z.int()}).nullable()}),base:z.object({sha})})}),incoming).pull_request;
    if(pr.head.repo?.id!==repository)return c.json({received:true});
    ref=pr.head.sha; base=pr.base.sha;
  }
  const delivery=parse(z.string().regex(/^[A-Za-z0-9_-]{10,80}$/),c.req.header("X-GitHub-Delivery"));
  await enqueueReview(c.env.DB,repo,await sha256("github:"+delivery),ref,base);
  return c.json({received:true});
}

type Pin={slug:string;version:string};
async function discoverPin(fetcher:Fetcher,token:string,path:string,commit:string):Promise<Pin[]>{
  const pins:Pin[]=[];
  for(const file of [".nvmrc","go.mod","Dockerfile"]){
    const raw=await github(fetcher,path+"/contents/"+file+"?ref="+commit,token,undefined,true);
    const metadata=z.object({type:z.literal("file"),encoding:z.literal("base64"),size:z.int().max(65_536),content:z.string().max(92_000)}).safeParse(raw);
    if(!metadata.success)continue;
    const fileText=new TextDecoder().decode(bytes(metadata.data.content.replace(/\s/g,"")));
    let match:RegExpMatchArray|null;
    if(file===".nvmrc"){
      match=fileText.trim().match(/^v?(\d+(?:\.\d+){0,2})$/);
      if(match)pins.push({slug:"nodejs",version:match[1]});
    }else if(file==="go.mod"){
      match=fileText.match(/^go\s+(\d+\.\d+(?:\.\d+)?)\s*$/m);
      if(match)pins.push({slug:"go",version:match[1]});
    }else{
      for(const match of fileText.matchAll(/^FROM\s+(node|python|golang):([0-9]+(?:\.[0-9]+){0,2})(?:[-\s@]|$)/gmi)){
        pins.push({slug:({node:"nodejs",python:"python",golang:"go"} as Record<string,string>)[match[1].toLowerCase()],version:match[2]});
        if(pins.length>=8)break;
      }
    }
  }
  return pins;
}

async function supportRisk(fetcher:Fetcher,pin:Pin,now:number){
  const response=await fetcher("https://endoflife.date/api/v1/products/"+pin.slug+"/",{redirect:"manual",signal:AbortSignal.timeout(6000)});
  if(!response.ok)throw new Error("Lifecycle feed unavailable");
  const schema=z.object({result:z.object({releases:z.array(z.object({name:z.string(),isEol:z.boolean().nullable().optional(),eolFrom:z.string().nullable().optional()}))})});
  const raw=await response.text();
  if(raw.length>512_000)throw new Error("Lifecycle feed is too large");
  const release=schema.parse(JSON.parse(raw)).result.releases.filter(item=>pin.version===item.name||pin.version.startsWith(item.name+"."))
    .sort((a,b)=>b.name.length-a.name.length)[0];
  if(!release)return null;
  const end=release.eolFrom?Date.parse(release.eolFrom):Infinity;
  return release.isEol||end-now<=90*86_400_000?{...pin,end:release.eolFrom??null,source:"https://endoflife.date/"+pin.slug}:null;
}

export async function runGitHub(env:Bindings,fetcher:Fetcher,now=Date.now()){
  if(!env.GITHUB_APP_ID||!env.GITHUB_APP_PRIVATE_KEY)return;
  const {DB}=env;
  const lease=randomToken();
  await DB.prepare("UPDATE github_activity SET state='failed',lease=NULL WHERE state='running' AND available_at<=? AND attempts>=3").bind(now).run();
  const next=await DB.prepare(`UPDATE github_activity SET state='running',attempts=attempts+1,available_at=?,lease=?
    WHERE id=(SELECT id FROM github_activity WHERE state IN ('queued','running') AND attempts<3 AND available_at<=? ORDER BY available_at LIMIT 1)
    RETURNING id,workspace_id,repository_id,commit_sha,base_sha,attempts`).bind(now+120_000,lease,now).first<Activity>();
  if(!next)return;
  try{
    const repo=await DB.prepare("SELECT * FROM github_repositories WHERE workspace_id=? AND id=? AND enabled=1").bind(next.workspace_id,next.repository_id).first<Repository>();
    if(!repo)throw new Error("Repository access was revoked");
    const token=await getInstallationToken(env,fetcher,repo.installation_id,repo.id);
    const path=`/repos/${repo.owner}/${repo.repository}`;
    const [pins,previous]=await Promise.all([discoverPin(fetcher,token,path,next.commit_sha),next.base_sha?discoverPin(fetcher,token,path,next.base_sha):[]]);
    const unique=new Map(pins.map(pin=>[pin.slug+":"+pin.version,pin]));
    const changed=[...unique.values()].filter(pin=>!previous.some(before=>pin.slug===before.slug&&pin.version===before.version));
    const risks=(await Promise.all(changed.map(pin=>supportRisk(fetcher,pin,now)))).filter(Boolean);
    const existing=parse(z.object({check_runs:z.array(z.object({external_id:z.string().nullable()}))}),await github(fetcher,path+`/commits/${next.commit_sha}/check-runs?check_name=Aftermath&filter=all&per_page=100`,token));
    if(!existing.check_runs.some(run=>run.external_id===next.id)){
      await github(fetcher,path+"/check-runs",token,{name:"Aftermath",head_sha:next.commit_sha,status:"completed",external_id:next.id,
        conclusion:!repo.private||risks.length?"neutral":"success",...(env.PUBLIC_ORIGIN?{details_url:env.PUBLIC_ORIGIN+"/app/settings"}:{}),
        output:{title:"Runtime lifecycle review",summary:repo.private?`${risks.length} support risks matched reviewed runtime pins. Open Aftermath for evidence.`:
          "Review completed. Sign in to the authorized Aftermath workspace for details."}});
    }
    await DB.prepare("UPDATE github_activity SET state='completed',lease=NULL,summary=? WHERE id=? AND lease=?")
      .bind(JSON.stringify({checked:changed.length,risks}),next.id,lease).run();
  }catch{
    await DB.prepare("UPDATE github_activity SET state=?,lease=NULL,available_at=? WHERE id=? AND lease=?")
      .bind(next.attempts>=3?"failed":"queued",now+(2**next.attempts)*60_000,next.id,lease).run();
  }
}
