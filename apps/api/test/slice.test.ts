import assert from "node:assert/strict";
import {readFile,readdir} from "node:fs/promises";
import {after,before,test} from "node:test";
import {getPlatformProxy} from "wrangler";
import type {Bindings, Fetcher} from "../src/http.ts";
import {runSchedules} from "../src/schedules.ts";
import {runNotifications} from "../src/notifications.ts";
import {runGitHub} from "../src/github-app.ts";
import {cleanup, createApp} from "../src/index.ts";

const origin = "http://127.0.0.1:8787";
let dispose: () => Promise<void>;
let env: Bindings;
let proof = "";
let githubIdentity = 42;
let githubIntegration: Fetcher|undefined;
const fetchFixture: Fetcher = async (input, init) => {
  assert.equal(init?.redirect,"manual");
  const url = new URL(input);
  if(url.hostname==="challenges.cloudflare.com"){
    assert.equal(url.pathname,"/turnstile/v0/siteverify");
    assert.ok(init?.body instanceof URLSearchParams);
    assert.equal(init.body.get("secret"),"fixture-widget-secret");
    const token=init.body.get("response");
    return Response.json({success:token!=="rejected",hostname:token==="wrong-host"?"different.example":"127.0.0.1",
      action:token==="wrong-action"?"other":"github_signin"});
  }
  if (url.pathname === "/login/oauth/access_token") {
    assert.ok(init?.body instanceof URLSearchParams);
    assert.match(init.body.get("code_verifier") ?? "", /^[0-9a-f]{64}$/);
    assert.equal(init.body.get("redirect_uri"), origin+"/api/v1/auth/callback");
    if (init.body.get("code")==="provider-redirect") return Response.redirect("https://elsewhere.example",307);
    return Response.json({access_token:"fixture-provider-token"});
  }
  if (url.hostname === "api.github.com" && url.pathname === "/user") return Response.json({id:githubIdentity,login:"fixture-user"+githubIdentity});
  if (githubIntegration && ["api.github.com","endoflife.date"].includes(url.hostname)) return githubIntegration(input,init);
  assert.equal(url.hostname,"cloudflare-dns.com");
  assert.equal(url.searchParams.get("type"),"TXT");
  const record = url.searchParams.get("name");
  assert.ok(record);
  return Response.json({Status:0,Answer:[{name:record,type:16,data:JSON.stringify(proof)}]});
};
const app = createApp(fetchFixture);

before(async () => {
  const platform = await getPlatformProxy<Bindings>({configPath:"apps/api/wrangler.jsonc",persist:false});
  dispose = platform.dispose;
  env = {...platform.env,PUBLIC_ORIGIN:origin,GITHUB_CLIENT_ID:"app-fixture",GITHUB_CLIENT_SECRET:"secret-fixture",LIMITER:undefined,AUTH_LIMITER:undefined};
  for (const file of (await readdir("migrations")).filter(file=>file.endsWith(".sql")).sort()) {
    const migration = await readFile("migrations/"+file,"utf8");
    const statements = migration.trim().split(/;\n(?=\n|CREATE|ALTER|INSERT|UPDATE)/).map(sql=>env.DB.prepare(sql.trim()));
    await env.DB.batch(statements);
  }
});
after(async()=>{await dispose?.();});

async function request(path:string, options: {method?:string; cookie?:string; token?:string; lease?:string; key?:string; body?:object|string; crossOrigin?:boolean; detectors?:string; additionalHeaders?:Record<string,string>} = {}) {
  const headers = new Headers(options.additionalHeaders);
  if (options.cookie) headers.set("Cookie",options.cookie);
  if (options.token) headers.set("Authorization","Bearer "+options.token);
  if (options.detectors) headers.set("X-Aftermath-Detectors",options.detectors);
  if (options.lease) headers.set("X-Lease-Token",options.lease);
  if (options.key) headers.set("Idempotency-Key",options.key);
  if (options.body!==undefined) headers.set("Content-Type","application/json");
  if (options.method) headers.set("Origin",options.crossOrigin?"https://elsewhere.example":origin);
  return app.fetch(new Request(origin+"/api/v1/"+path,{
    method:options.method,headers,
    body: typeof options.body==="string"?options.body:options.body===undefined?undefined:JSON.stringify(options.body),
  }),env);
}

async function expectStatus(response:Response,status:number) {
  assert.equal(response.status,status, await response.clone().text());
  assert.match(response.headers.get("x-request-id") ?? "", /^[a-f0-9-]{36}$/);
  return response;
}

async function signIn(id:number) {
  githubIdentity=id;
  const start = await expectStatus(await request("auth/github"),302);
  const location = new URL(start.headers.get("location") ?? "");
  const state = location.searchParams.get("state") ?? "";
  const clientCookie = start.headers.getSetCookie()[0].split(";")[0];
  assert.match(start.headers.getSetCookie()[0],/HttpOnly/);
  assert.equal(location.searchParams.get("code_challenge")?.length,43);
  const callback = "auth/callback?code=code-fixture&state="+state;
  await expectStatus(await request(callback),400);
  const finish = await expectStatus(await request(callback,{cookie:clientCookie}),302);
  const sessionCookie = finish.headers.getSetCookie().find(cookie=>cookie.startsWith("aftermath_session="))?.split(";")[0];
  assert.ok(sessionCookie);
  await expectStatus(await request(callback,{cookie:clientCookie}),400);
  return sessionCookie;
}

async function createWorkspace(cookie:string,name:string) {
  const response = await expectStatus(await request("workspaces",{method:"POST",cookie,body:{name}}),201);
  const {id} = await response.json() as {id:string};
  return "workspaces/"+id+"/";
}

test("OAuth rejects an upstream redirect and consumes the state",async()=>{
  const start=await expectStatus(await request("auth/github"),302);
  const state=new URL(start.headers.get("location")!).searchParams.get("state");
  const cookie=start.headers.getSetCookie()[0].split(";")[0];
  const callback="auth/callback?code=provider-redirect&state="+state;
  const failure=await expectStatus(await request(callback,{cookie}),502);
  assert.equal((await failure.json() as {error:{code:string}}).error.code,"github_unavailable");
  await expectStatus(await request(callback,{cookie}),400);
});

async function createRunner(workspace:string,cookie:string) {
  const result = await expectStatus(await request(workspace+"runners",{method:"POST",cookie,body:{name:"Runner fixture"}}),201);
  return await result.json() as {id:string;token:string};
}

async function enqueue(workspace:string,cookie:string,assetId:string,key = crypto.randomUUID()) {
  const result = await expectStatus(await request(workspace+"scans",{method:"POST",cookie,key,body:{assetId}}),201);
  return await result.json() as {id:string};
}

function certificate(host:string, days:number) {
  const now = Date.now();
  return {
    version:1, detector:"tls", outcome:"ok", durationMs:42, observedAt:new Date(now).toISOString(), target:{kind:"domain",host},
    observation: {
      kind:"certificate",issuer:"CN=Fixture CA",subject:"CN="+host,sans:[host],serial:"1",fingerprint:"a".repeat(64),
      issuedAt:new Date(now-86400000).toISOString(),expiresAt:new Date(now+days*86400000).toISOString(),validation:"valid",
    },
  };
}

test("workspace isolation, TXT proof, atomic claims, idempotent results and finding history", async()=>{
  await expectStatus(await request("workspaces"),401);
  const owner = await signIn(42);
  const stranger = await signIn(43);
  await expectStatus(await request("workspaces",{method:"POST",cookie:owner,body:{name:"Blocked"},crossOrigin:true}),403);
  const workspace = await createWorkspace(owner,"Reliability team");
  const workspaceId = workspace.split("/")[1];
  const other = await createWorkspace(stranger,"Other workspace");
  await expectStatus(await request(workspace+"assets",{cookie:stranger}),404);
  const runner = await createRunner(workspace,owner);
  const otherRunner = await createRunner(other,stranger);
  const host = "edge.example.com";
  const registered = await expectStatus(await request(workspace+"assets",{
    method:"POST",cookie:owner,body:{kind:"domain",name:"Public edge",host:"EDGE.Example.com."},
  }),201);
  const asset = await registered.json() as {id:string};
  await expectStatus(await request(workspace+"scans",{method:"POST",cookie:owner,key:crypto.randomUUID(),body:{assetId:asset.id}}),409);
  await expectStatus(await request(workspace+"assets/"+asset.id+"/verify",{method:"POST",cookie:owner}),409);
  const stored = await env.DB.prepare("SELECT proof FROM assets WHERE id=?").bind(asset.id).first<{proof:string}>();
  assert.ok(stored);
  proof=stored.proof;
  await expectStatus(await request(workspace+"assets/"+asset.id+"/verify",{method:"POST",cookie:owner}),200);

  const key=crypto.randomUUID();
  const job = await enqueue(workspace,owner,asset.id,key);
  const duplicate = await expectStatus(await request(workspace+"scans",{method:"POST",cookie:owner,key,body:{assetId:asset.id}}),200);
  assert.equal((await duplicate.json() as {id:string}).id,job.id);
  await expectStatus(await request("runner/jobs/claim",{method:"POST",token:otherRunner.token}),204);
  const leases = await Promise.all(Array.from({length:5},()=>request("runner/jobs/claim",{method:"POST",token:runner.token})));
  assert.deepEqual(leases.map(result=>result.status).sort(),[200,204,204,204,204]);
  const leased = await leases.find(result=>result.status===200)?.json() as {id:string;leaseToken:string;target:{host:string}};
  assert.equal(leased.id,job.id);
  assert.equal(leased.target.host,host);
  await expectStatus(await request("runner/jobs/"+job.id+"/heartbeat",{method:"POST",token:runner.token,lease:leased.leaseToken}),204);
  const upload = "runner/jobs/"+job.id+"/results";
  const observation = certificate(host,5);
  await expectStatus(await request(upload,{method:"POST",token:otherRunner.token,lease:leased.leaseToken,body:observation}),409);
  await expectStatus(await request(upload,{method:"POST",token:runner.token,lease:leased.leaseToken,body:"x".repeat(33000)}),413);
  await expectStatus(await request(upload,{method:"POST",token:runner.token,lease:leased.leaseToken,body:certificate("other.example.com",5)}),400);
  const submitted = await Promise.all(Array.from({length:3},()=>request(upload,{method:"POST",token:runner.token,lease:leased.leaseToken,body:observation})));
  for (const result of submitted) await expectStatus(result,200);
  const replies = await Promise.all(submitted.map(result=>result.json() as Promise<{duplicate:boolean}>));
  assert.equal(replies.filter(result=>!result.duplicate).length,1);
  assert.equal(await env.DB.prepare("SELECT count(*) AS n FROM scan_results WHERE job_id=?").bind(job.id).first("n"),1);

  const timeline = await expectStatus(await request(workspace+"timeline",{cookie:owner}),200);
  const {items} = await timeline.json() as {items:{id:string;severity:string;category:string}[]};
  assert.equal(items.length,1);
  assert.equal(items[0].severity,"high");
  assert.equal(items[0].category,"potential_failure");
  const finding = workspace+"findings/"+items[0].id;
  await expectStatus(await request(finding+"/status",{method:"PATCH",cookie:owner,body:{status:"acknowledged"}}),200);
  for (const days of [50,4]) {
    const queued = await enqueue(workspace,owner,asset.id);
    const response=await expectStatus(await request("runner/jobs/claim",{method:"POST",token:runner.token}),200);
    const next=await response.json() as {id:string;leaseToken:string};
    assert.equal(next.id,queued.id);
    await expectStatus(await request("runner/jobs/"+next.id+"/results",{method:"POST",token:runner.token,lease:next.leaseToken,body:certificate(host,days)}),200);
  }
  const details = await expectStatus(await request(finding,{cookie:owner}),200);
  const detail=await details.json() as {status:string;history:{status:string}[]};
  assert.equal(detail.status,"open");
  assert.deepEqual(detail.history.map(change=>change.status),["open","resolved","acknowledged","open"]);
  const summary=await expectStatus(await request(workspace+"dashboard/summary",{cookie:owner}),200);
  assert.equal((await summary.json() as {verified_domains:number}).verified_domains,1);
  assert.match(workspaceId,/^[a-z0-9-]{36}$/);
  await expectStatus(await request("auth/logout",{method:"POST",cookie:owner}),204);
  await expectStatus(await request(workspace+"assets",{cookie:owner}),401);
});

test("expired leases are fenced, failure retries are bounded, and revoked tokens stop claims", async()=>{
  const user=await signIn(71);
  const workspace=await createWorkspace(user,"Retry fixture");
  const a = await expectStatus(await request(workspace+"assets",{
    method:"POST",cookie:user,body:{kind:"software",name:"Runtime fixture",product:"nodejs",version:"22"},
  }),201);
  const asset = await a.json() as {id:string};
  const runner=await createRunner(workspace,user);
  const scan=await enqueue(workspace,user,asset.id);
  const claimPath="runner/jobs/claim";
  const first=await expectStatus(await request(claimPath,{method:"POST",token:runner.token}),200);
  const lease1=await first.json() as {leaseToken:string};
  await env.DB.prepare("UPDATE scan_jobs SET lease_until=? WHERE id=?").bind(Date.now()-60_000,scan.id).run();
  const second=await expectStatus(await request(claimPath,{method:"POST",token:runner.token}),200);
  const lease2=await second.json() as {leaseToken:string};
  assert.notEqual(lease1.leaseToken,lease2.leaseToken);
  await expectStatus(await request("runner/jobs/"+scan.id+"/heartbeat",{method:"POST",token:runner.token,lease:lease1.leaseToken}),409);
  const report={version:1,detector:"lifecycle",outcome:"failed",durationMs:25,observedAt:new Date().toISOString(),
    target:{kind:"software",product:"nodejs",version:"22"},error:"Fixture upstream unavailable"};
  const submit = (leaseToken:string)=>request("runner/jobs/"+scan.id+"/results",{method:"POST",token:runner.token,lease:leaseToken,body:report});
  const retried=await expectStatus(await submit(lease2.leaseToken),200);
  assert.equal((await retried.json() as {status:string}).status,"QUEUED");
  await expectStatus(await request(claimPath,{method:"POST",token:runner.token}),204);
  await env.DB.prepare("UPDATE scan_jobs SET available_at=0 WHERE id=?").bind(scan.id).run();
  const third=await expectStatus(await request(claimPath,{method:"POST",token:runner.token}),200);
  const lease3=await third.json() as {leaseToken:string};
  const failed=await expectStatus(await submit(lease3.leaseToken),200);
  assert.equal((await failed.json() as {status:string}).status,"FAILED");
  await expectStatus(await request(claimPath,{method:"POST",token:runner.token}),204);
  const cancelled=await enqueue(workspace,user,asset.id);
  const fourth=await expectStatus(await request(claimPath,{method:"POST",token:runner.token}),200);
  const lease4=await fourth.json() as {leaseToken:string};
  await expectStatus(await request(workspace+"scans/"+cancelled.id+"/cancel",{method:"POST",cookie:user}),204);
  await expectStatus(await request("runner/jobs/"+cancelled.id+"/heartbeat",{method:"POST",token:runner.token,lease:lease4.leaseToken}),409);
  await expectStatus(await request(workspace+"runners/"+runner.id,{method:"DELETE",cookie:user}),204);
  await expectStatus(await request(claimPath,{method:"POST",token:runner.token}),401);
});

test("workspace scan quota is atomic under concurrent requests", async()=>{
  const user=await signIn(72);
  const workspace=await createWorkspace(user,"Budget fixture");
  const registration=await expectStatus(await request(workspace+"assets",{method:"POST",cookie:user,body:{kind:"software",name:"Database",product:"postgresql",version:"16"}}),201);
  const asset=await registration.json() as {id:string};
  const requests=await Promise.all(Array.from({length:22},()=>request(workspace+"scans",{
    method:"POST",cookie:user,key:crypto.randomUUID(),body:{assetId:asset.id},
  })));
  assert.equal(requests.filter(result=>result.status===201).length,20);
  assert.equal(requests.filter(result=>result.status===429).length,2);
});

test("retention prunes expired state while keeping recent jobs", async()=>{
  const user=await signIn(73);
  const workspace=await createWorkspace(user,"Retention fixture");
  const registration=await expectStatus(await request(workspace+"assets",{method:"POST",cookie:user,
    body:{kind:"software",name:"Database",product:"postgresql",version:"16"}}),201);
  const asset=await registration.json() as {id:string};
  const outsider=await signIn(173);
  await expectStatus(await request(workspace+"retention",{method:"PATCH",cookie:outsider,body:{days:7}}),404);
  assert.deepEqual(await (await request(workspace+"retention",{cookie:user})).json(),{days:30});
  await expectStatus(await request(workspace+"retention",{method:"PATCH",cookie:user,body:{days:7}}),200);
  const old=await enqueue(workspace,user,asset.id);
  const recent=await enqueue(workspace,user,asset.id);
  const done="UPDATE scan_jobs SET status='CANCELLED',finished_at=? WHERE id=?";
  await env.DB.batch([
    env.DB.prepare(done).bind(Date.now()-8*86400000,old.id),
    env.DB.prepare(done).bind(Date.now(),recent.id),
    env.DB.prepare("INSERT INTO oauth_flows (state_hash,verifier,expires_at) VALUES ('expired-fixture','expired',0)"),
  ]);
  await cleanup(env.DB);
  await expectStatus(await request(workspace+"scans/"+old.id,{cookie:user}),404);
  await expectStatus(await request(workspace+"scans/"+recent.id,{cookie:user}),200);
  assert.equal(await env.DB.prepare("SELECT * FROM oauth_flows WHERE state_hash='expired-fixture'").first(),null);
});

test("new scanner claims are negotiated and score cron evidence",async()=>{
  const user=await signIn(74);
  const workspace=await createWorkspace(user,"Schedule intelligence");
  const runner=await createRunner(workspace,user);
  const created=await expectStatus(await request(workspace+"assets",{method:"POST",cookie:user,body:{
    kind:"cron",name:"Cleanup window",expression:"*/5 * * * *",timezone:"UTC",durationMinutes:12,allowOverlap:false,maxRuntimeMinutes:8,windowDays:30,
  }}),201);
  const {id}=await created.json() as {id:string};
  await expectStatus(await request(workspace+"assets/"+id,{method:"PATCH",cookie:user,body:{criticality:"critical"}}),200);
  const job=await enqueue(workspace,user,id);
  await expectStatus(await request("runner/jobs/claim",{method:"POST",token:runner.token}),204);
  await expectStatus(await request("runner/jobs/claim",{method:"POST",token:runner.token,detectors:"tls,cron"}),204);
  const response=await expectStatus(await request("runner/jobs/claim",{method:"POST",token:runner.token,detectors:"tls,cron,cron-policy"}),200);
  const claim=await response.json() as {id:string;leaseToken:string;target:object};
  assert.equal(claim.id,job.id);
  const now=new Date();
  const next=new Date(now.getTime()+600_000).toISOString();
  const runtimeLimitAt=new Date(now.getTime()+1_080_000).toISOString();
  await expectStatus(await request("runner/jobs/"+job.id+"/results",{method:"POST",token:runner.token,lease:claim.leaseToken,body:{
    version:1,detector:"cron",outcome:"ok",observedAt:now.toISOString(),durationMs:20,target:claim.target,
    observation:{kind:"cron",next:[next],horizonDays:30,tightestGapMinutes:5,overlapAt:next,runtimeLimitAt,gaps:[],repeats:[]},
  }}),200);
  const timeline=await expectStatus(await request(workspace+"timeline",{cookie:user}),200);
  const {items}=await timeline.json() as {items:{id:string;issue:string;score:number;score_version:number}[]};
  assert.deepEqual(items.map(({issue,score,score_version})=>({issue,score,score_version})),[
    {issue:"cron_overlap",score:60,score_version:1},{issue:"cron_runtime_limit",score:60,score_version:1},
  ]);
  const detail=await expectStatus(await request(workspace+"findings/"+items[0].id,{cookie:user}),200);
  const finding=await detail.json() as {score_detail:{criticality:number}};
  assert.equal(finding.score_detail.criticality,15);
});

test("schedules, graph cycles, and credential deadlines contribute to audited risk",async()=>{
  const user=await signIn(75);
  const workspace=await createWorkspace(user,"Operational graph");
  const runner=await createRunner(workspace,user);
  async function credential(label:string) {
    const response=await expectStatus(await request(workspace+"assets",{method:"POST",cookie:user,
      body:{kind:"credential",label,name:label,expiresOn:new Date(Date.now()+3*86400000).toISOString().slice(0,10)}}),201);
    return (await response.json() as {id:string}).id;
  }
  const [root,dependent,indirect]=[await credential("TLS key"),await credential("Gateway"),await credential("Checkout")];
  for(const edge of [[dependent,root],[indirect,dependent],[root,indirect]]) {
    await expectStatus(await request(workspace+"dependency-graph/edges",{method:"POST",cookie:user,
      body:{assetId:edge[0],dependsOnId:edge[1]}}),201);
  }
  await expectStatus(await request(workspace+"schedules",{method:"POST",cookie:user,body:{assetId:root,minutes:60}}),201);
  const now=Date.now();
  await env.DB.prepare("UPDATE scan_schedules SET next_at=? WHERE asset_id=?").bind(now-1000,root).run();
  await Promise.all([runSchedules(env.DB,now),runSchedules(env.DB,now)]);
  assert.equal(await env.DB.prepare("SELECT count(*) AS n FROM scan_jobs WHERE asset_id=?").bind(root).first("n"),1);
  const claimed=await expectStatus(await request("runner/jobs/claim",{method:"POST",token:runner.token,detectors:"credential"}),200);
  const job=await claimed.json() as {id:string;leaseToken:string;target:{expiresOn:string}};
  const supplied={version:1,detector:"credential",target:job.target,durationMs:1,outcome:"ok",
    observedAt:new Date().toISOString(),observation:{kind:"credential",expiresAt:job.target.expiresOn+"T00:00:00Z"}};
  await expectStatus(await request("runner/jobs/"+job.id+"/results",{method:"POST",token:runner.token,lease:job.leaseToken,body:supplied}),200);
  const findingResults=await expectStatus(await request(workspace+"timeline",{cookie:user}),200);
  const {items}=await findingResults.json() as {items:{id:string}[]};
  const details=await expectStatus(await request(workspace+"findings/"+items[0].id,{cookie:user}),200);
  const {affected,risk_history,score_detail}=await details.json() as {
    affected:{id:string;path:string[]}[];risk_history:unknown[];score_detail:{reach:number};
  };
  assert.deepEqual(affected.map(item=>item.path),[[root,dependent],[root,dependent,indirect]]);
  assert.equal(risk_history.length,1);
  assert.equal(score_detail.reach,6);
});

test("notification outbox retries and signs redacted payloads without duplicate alerts",async()=>{
  const user=await signIn(76);
  const workspace=await createWorkspace(user,"Notification fixture");
  const runner=await createRunner(workspace,user);
  env.NOTIFICATION_KEY="b".repeat(64);
  env.NOTIFICATION_WEBHOOK_ORIGIN="https://notifications.example.com";
  const signingKey="test-signing-key-000000000000000";
  await expectStatus(await request(workspace+"notifications/channels",{method:"POST",cookie:user,body:{
    name:"Alert fixture",cadence:"immediate",minimum:"medium",configuration:{provider:"webhook",path:"/delivery",signingKey},
  }}),201);
  const stored=await env.DB.prepare("SELECT credentials FROM notification_channels WHERE name='Alert fixture'").first<string>("credentials");
  assert.ok(stored&&!stored.includes(signingKey));
  const asset=await expectStatus(await request(workspace+"assets",{method:"POST",cookie:user,body:{
    name:"Private renewal",kind:"credential",label:"Never include this label in an alert",expiresOn:new Date().toISOString().slice(0,10),
  }}),201);
  const {id}=await asset.json() as {id:string};
  await enqueue(workspace,user,id);
  const claimed=await expectStatus(await request("runner/jobs/claim",{method:"POST",token:runner.token,detectors:"credential"}),200);
  const job=await claimed.json() as {id:string;leaseToken:string;target:{expiresOn:string}};
  const report={version:1,detector:"credential",target:job.target,durationMs:1,outcome:"ok",
    observedAt:new Date().toISOString(),observation:{kind:"credential",expiresAt:job.target.expiresOn+"T00:00:00Z"}};
  for(let i=0;i<2;i++)await expectStatus(await request("runner/jobs/"+job.id+"/results",{method:"POST",token:runner.token,lease:job.leaseToken,body:report}),200);
  let sent=0;
  const send:Fetcher=async(input,init)=>{
    assert.equal(init?.redirect,"manual");
    const headers=new Headers(init?.headers);
    assert.equal(new URL(input).href,"https://notifications.example.com/delivery");
    assert.match(headers.get("X-Aftermath-Signature")??"",/^[a-f0-9]{64}$/);
    assert.equal(typeof init?.body,"string");
    assert.doesNotMatch(String(init?.body),/Private renewal|Never include|test-signing/);
    sent++;
    return new Response(null,{status:sent===1?503:204});
  };
  const now=Date.now();
  await runNotifications(env,send,now);
  await runNotifications(env,send,now+60_000);
  assert.equal(sent,1);
  await runNotifications(env,send,now+5*60_000);
  assert.equal(sent,2);
  const delivery=await expectStatus(await request(workspace+"notifications",{cookie:user}),200);
  const data=await delivery.json() as {deliveries:{attempts:number;status:string}[]};
  assert.equal(data.deliveries.length,1);
  assert.equal(data.deliveries[0].attempts,2);
  assert.equal(data.deliveries[0].status,"sent");
  delete env.NOTIFICATION_KEY;
  delete env.NOTIFICATION_WEBHOOK_ORIGIN;
});

test("GitHub App proves installation ownership and deduplicates signed deliveries",async()=>{
  const user=await signIn(77);
  const workspace=await createWorkspace(user,"GitHub fixture");
  const keys=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:Uint8Array.of(1,0,1),hash:"SHA-256"},true,["sign","verify"]);
  const pkcs8=new Uint8Array(await crypto.subtle.exportKey("pkcs8",keys.privateKey));
  const sha="c".repeat(40);
  const base="b".repeat(40);
  const installationAccessToken="ghs_"+"a".repeat(516);
  Object.assign(env,{GITHUB_APP_ID:"123456",GITHUB_APP_SLUG:"after-test",GITHUB_WEBHOOK_SECRET:"github-fixture-secret",
    GITHUB_APP_PRIVATE_KEY:"-----BEGIN PRIVATE KEY-----\n"+btoa(String.fromCharCode(...pkcs8))+"\n-----END PRIVATE KEY-----",
  });
  let posted=0;
  let role="member";
  const file=(content:string)=>Response.json({type:"file",encoding:"base64",size:content.length,content:btoa(content)});
  githubIntegration=async(input,init)=>{
    const url=new URL(input);
    if(url.hostname==="endoflife.date")return Response.json({result:{releases:[{name:"16",isEol:true,eolFrom:"2023-09-11"}]}});
    if(url.pathname==="/app/installations/1001")return Response.json({id:1001,target_type:"User",account:{id:77,login:"tester"}});
    if(url.pathname==="/app/installations/1002")return Response.json({id:1002,target_type:"Organization",account:{id:90,login:"test-org"}});
    if(url.pathname==="/user/memberships/orgs/test-org")return Response.json({role,state:"active",organization:{id:90},user:{id:77}});
    if(url.pathname==="/app/installations/1001/access_tokens")return Response.json({token:installationAccessToken});
    if(url.pathname==="/installation/repositories"){
      assert.equal(new Headers(init?.headers).get("authorization"),"Bearer "+installationAccessToken);
      return Response.json({repositories:[{id:2001,name:"example",owner:{login:"tester"},default_branch:"main",private:false}]});
    }
    if(url.pathname.endsWith("/contents"))return Response.json([
      {name:".nvmrc",type:"file"},{name:"package-lock.json",type:"file"},{name:".github",type:"dir"},
    ]);
    if(url.pathname.endsWith("/contents/.nvmrc"))return file("v16\n");
    if(url.pathname.endsWith("/contents/package-lock.json"))return file(JSON.stringify({lockfileVersion:3,packages:{
      "":{dependencies:{"sample-package":"*"}},"node_modules/sample-package":{version:url.searchParams.get("ref")===base?"2.0.0":"1.0.0"},
    }}));
    if(url.pathname.endsWith("/contents/.github/workflows"))return Response.json([{name:"scheduled.yml",type:"file"}]);
    if(url.pathname.endsWith("/contents/.github/workflows/scheduled.yml"))return file(url.searchParams.get("ref")===base?
      "on:\n  schedule:\n    - cron: '0 * * * *'\n":"on:\n  schedule:\n    - cron: '* * * * *'\n");
    if(url.pathname==="/advisories"){
      assert.equal(url.searchParams.get("affects"),"sample-package@1.0.0");
      return Response.json([{ghsa_id:"GHSA-abcd-efgh-1234",severity:"high"}]);
    }
    if(url.pathname.includes("/contents/"))return new Response(null,{status:404});
    if(url.pathname.includes("/commit")&&url.pathname.endsWith("/check-runs"))return Response.json({check_runs:[]});
    if(url.pathname.endsWith("/check-runs")&&init?.method==="POST"){
      assert.match(String(init.body),/"conclusion":"neutral"/);
      assert.doesNotMatch(String(init.body),/nodejs|2023-09-11|sample-package|scheduled\.yml/);
      posted++;return Response.json({id:1},{status:201});
    }
    throw new Error("Unexpected GitHub fixture route");
  };
  await expectStatus(await request(workspace+"github/installations",{method:"POST",cookie:user,body:{installationId:1001}}),201);
  await expectStatus(await request(workspace+"github/installations",{method:"POST",cookie:user,body:{installationId:1002}}),403);
  async function authorizeOrg(expected:string){
    const begin=await expectStatus(await request("auth/github/organization",{method:"POST",cookie:user,body:{workspace:workspace.split("/")[1],installationId:1002}}),200);
    const {url}=await begin.json() as {url:string};
    assert.equal(new URL(url).searchParams.get("scope"),"read:org");
    const state=new URL(url).searchParams.get("state");
    const cookie=user+"; "+begin.headers.getSetCookie()[0].split(";")[0];
    const callback="auth/callback?code=org-code&state="+state;
    const response=await expectStatus(await request(callback,{cookie}),302);
    assert.equal(response.headers.get("location"),"/app/settings?github="+expected+"&workspace="+workspace.split("/")[1]);
    await expectStatus(await request(callback,{cookie}),400);
  }
  await authorizeOrg("organization_admin");
  role="admin";
  await authorizeOrg("linked");
  await expectStatus(await request(workspace+"github/repositories",{method:"POST",cookie:user,body:{installationId:1001,repositoryId:2001}}),201);
  const body=JSON.stringify({installation:{id:1001},repository:{id:2001},after:sha,ref:"refs/heads/main"});
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(env.GITHUB_WEBHOOK_SECRET),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const mac=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(body));
  const signature="sha256="+Array.from(new Uint8Array(mac),part=>part.toString(16).padStart(2,"0")).join("");
  const headers={"X-GitHub-Delivery":"unique-github-1","X-GitHub-Event":"push","X-Hub-Signature-256":signature};
  await expectStatus(await request("integrations/github/webhook",{method:"POST",additionalHeaders:headers,body:body+" "}),401);
  for(let i=0;i<2;i++) await expectStatus(await request("integrations/github/webhook",{method:"POST",additionalHeaders:headers,body}),200);
  await runGitHub(env,githubIntegration);
  assert.equal(posted,1);
  const reviews=await expectStatus(await request(workspace+"github",{cookie:user}),200);
  const data=await reviews.json() as {activity:{state:string;summary:string}[]};
  assert.equal(data.activity.length,1);
  assert.match(data.activity[0].summary,/nodejs/);
  assert.match(data.activity[0].summary,/frequency_below_github_minimum/);
  assert.match(data.activity[0].summary,/GHSA-abcd-efgh-1234/);
  assert.equal(data.activity[0].state,"completed");
  const pr=JSON.stringify({installation:{id:1001},repository:{id:2001},action:"opened",
    pull_request:{head:{sha,repo:{id:2001}},base:{sha:base}}});
  const prMac=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(pr));
  await expectStatus(await request("integrations/github/webhook",{method:"POST",body:pr,additionalHeaders:{
    "X-GitHub-Event":"pull_request","X-GitHub-Delivery":"unique-github-pr-1",
    "X-Hub-Signature-256":"sha256="+Buffer.from(prMac).toString("hex"),
  }}),200);
  await runGitHub(env,githubIntegration);
  assert.equal(posted,2);
  const prResult=await env.DB.prepare("SELECT summary FROM github_activity WHERE base_sha=?").bind(base).first<{summary:string}>();
  assert.doesNotMatch(prResult?.summary??"",/nodejs/);
  assert.match(prResult?.summary??"",/GHSA-abcd-efgh-1234/);
  githubIntegration=undefined;
});

test("workspace asset imports are atomic and a published API date reaches the findings timeline",async()=>{
  const user=await signIn(78);
  const workspace=await createWorkspace(user,"Lifecycle workspace rules");
  const outsider=await signIn(79);
  const importPath=workspace+"assets/credential-import";
  const rotation={name:"Credential metadata",label:"Synthetic signing key",expiresOn:"2030-01-01"};
  const importBody={credentials:[rotation]};
  await expectStatus(await request(importPath,{method:"POST",cookie:outsider,body:importBody}),404);
  await expectStatus(await request(importPath,{method:"POST",cookie:user,body:{credentials:[{...rotation,secret:"test-value"}]}}),400);
  const imported=await expectStatus(await request(importPath,{method:"POST",cookie:user,body:importBody}),200);
  const {items}=await imported.json() as {items:{id:string}[]};
  const active=await enqueue(workspace,user,items[0].id);
  const nextRotation={...rotation,expiresOn:"2031-01-01"};
  await expectStatus(await request(importPath,{method:"POST",cookie:user,body:{credentials:[nextRotation,{...rotation,label:"New entry"}]}}),409);
  const assets=await (await request(workspace+"assets",{cookie:user})).json() as {items:{expires_on:string}[]};
  assert.equal(assets.items.length,1);
  assert.equal(assets.items[0].expires_on,rotation.expiresOn);
  await expectStatus(await request(workspace+"scans/"+active.id+"/cancel",{method:"POST",cookie:user}),204);
  const updated=await expectStatus(await request(importPath,{method:"POST",cookie:user,body:{credentials:[nextRotation]}}),200);
  assert.deepEqual(await updated.json(),{items:[{id:items[0].id,label:rotation.label}]});

  const registry=await expectStatus(await request(workspace+"api-lifecycle-registry",{cookie:user}),200);
  assert.ok((await registry.json() as {items:{key:string}[]}).items.some(entry=>entry.key==="github-rest-2022-11-28"));
  const sunsetDate=new Date(Date.now()+86400000*3).toISOString().slice(0,10);
  const manual={kind:"api_lifecycle",name:"External service",provider:"Example API",version:"v1",sunsetDate,
    verifiedOn:new Date().toISOString().slice(0,10),source:"https://docs.example.com/sunset"};
  const metadata=await expectStatus(await request(workspace+"assets",{method:"POST",cookie:user,body:manual}),201);
  const {id}=await metadata.json() as {id:string};
  const pending=await enqueue(workspace,user,id);
  const runner=await createRunner(workspace,user);
  await expectStatus(await request("runner/jobs/claim",{method:"POST",token:runner.token,detectors:"api"}),204);
  const lease=await expectStatus(await request("runner/jobs/claim",{method:"POST",token:runner.token,detectors:"api,api-lifecycle"}),200);
  const job=await lease.json() as {id:string;leaseToken:string;target:object};
  assert.equal(job.id,pending.id);
  await expectStatus(await request("runner/jobs/"+job.id+"/results",{method:"POST",token:runner.token,lease:job.leaseToken,body:{
    version:1,detector:"api",outcome:"ok",observedAt:new Date().toISOString(),durationMs:1,target:job.target,
    observation:{kind:"api_lifecycle",sunsetAt:sunsetDate+"T00:00:00Z"},
  }}),200);
  const timeline=await expectStatus(await request(workspace+"timeline",{cookie:user}),200);
  const evidence=await timeline.json() as {items:{source:string;impact:string}[]};
  assert.equal(evidence.items[0].source,manual.source);
  assert.match(evidence.items[0].impact,new RegExp(manual.verifiedOn));
});

test("registration allowlist restricts new identities while allowing existing accounts",async()=>{
  await signIn(85);
  env.SIGNUP_GITHUB_IDS="86";
  try{
    await signIn(85);
    await signIn(86);
    githubIdentity=87;
    const begin=await expectStatus(await request("auth/github"),302);
    const state=new URL(begin.headers.get("location")!).searchParams.get("state");
    const cookie=begin.headers.getSetCookie()[0].split(";")[0];
    await expectStatus(await request("auth/callback?code=code-fixture&state="+state,{cookie}),403);
    assert.equal(await env.DB.prepare("SELECT id FROM users WHERE github_id='87'").first(),null);
  } finally {
    delete env.SIGNUP_GITHUB_IDS;
  }
});

test("configured Turnstile requires the correct hostname and action before OAuth starts",async()=>{
  env.TURNSTILE_SITE_KEY="fixture-site-key";
  env.TURNSTILE_SECRET_KEY="fixture-widget-secret";
  try{
    const open=await expectStatus(await request("auth/github"),200);
    assert.match(await open.text(),/cf-turnstile/);
    assert.equal(open.headers.getSetCookie().length,0);
    async function send(value:string,requestOrigin=origin){
      return app.fetch(new Request(origin+"/api/v1/auth/github",{
        method:"POST",headers:{Origin:requestOrigin,"Content-Type":"application/x-www-form-urlencoded"},
        body:new URLSearchParams({"cf-turnstile-response":value}),
      }),env);
    }
    for(const token of ["","rejected","wrong-host","wrong-action"]){
      const failed=await expectStatus(await send(token),400);
      assert.equal(failed.headers.getSetCookie().length,0);
    }
    await expectStatus(await send("accepted","https://other.example"),403);
    const accepted=await expectStatus(await send("accepted"),303);
    assert.equal(new URL(accepted.headers.get("location")!).origin,"https://github.com");
    assert.match(accepted.headers.getSetCookie()[0],/aftermath_oauth=/);
  }finally{
    delete env.TURNSTILE_SITE_KEY;
    delete env.TURNSTILE_SECRET_KEY;
  }
});
