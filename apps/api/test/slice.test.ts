import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {after,before,test} from "node:test";
import {getPlatformProxy} from "wrangler";
import type {Bindings, Fetcher} from "../src/http.ts";
import {cleanup, createApp} from "../src/index.ts";

const origin = "http://127.0.0.1:8787";
let dispose: () => Promise<void>;
let env: Bindings;
let proof = "";
let githubIdentity = 42;
const fetchFixture: Fetcher = async (input, init) => {
  const url = new URL(input);
  if (url.pathname === "/login/oauth/access_token") {
    assert.ok(init?.body instanceof URLSearchParams);
    assert.match(init.body.get("code_verifier") ?? "", /^[0-9a-f]{64}$/);
    assert.equal(init.body.get("redirect_uri"), origin+"/api/v1/auth/callback");
    return Response.json({access_token:"fixture-provider-token"});
  }
  if (url.hostname === "api.github.com") return Response.json({id:githubIdentity,login:"fixture-user"+githubIdentity});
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
  env = {...platform.env,PUBLIC_ORIGIN:origin,GITHUB_CLIENT_ID:"app-fixture",GITHUB_CLIENT_SECRET:"secret-fixture",LIMITER:undefined};
  const migration = await readFile("migrations/0001_vertical_slice.sql","utf8");
  const statements = migration.trim().split(/;\n(?=\n|CREATE)/).map(sql=>env.DB.prepare(sql.trim()));
  await env.DB.batch(statements);
});
after(async()=>{await dispose?.();});

async function request(path:string, options: {method?:string; cookie?:string; token?:string; lease?:string; key?:string; body?:object|string; crossOrigin?:boolean} = {}) {
  const headers = new Headers();
  if (options.cookie) headers.set("Cookie",options.cookie);
  if (options.token) headers.set("Authorization","Bearer "+options.token);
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
  const old=await enqueue(workspace,user,asset.id);
  const recent=await enqueue(workspace,user,asset.id);
  const done="UPDATE scan_jobs SET status='CANCELLED',finished_at=? WHERE id=?";
  await env.DB.batch([
    env.DB.prepare(done).bind(Date.now()-31*86400000,old.id),
    env.DB.prepare(done).bind(Date.now(),recent.id),
    env.DB.prepare("INSERT INTO oauth_flows VALUES ('expired-fixture','expired',0)"),
  ]);
  await cleanup(env.DB);
  await expectStatus(await request(workspace+"scans/"+old.id,{cookie:user}),404);
  await expectStatus(await request(workspace+"scans/"+recent.id,{cookie:user}),200);
  assert.equal(await env.DB.prepare("SELECT * FROM oauth_flows WHERE state_hash='expired-fixture'").first(),null);
});
