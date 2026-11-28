import assert from "node:assert/strict";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {execFile,spawn} from "node:child_process";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {promisify} from "node:util";

const exec=promisify(execFile);
const [configPath,binary]=process.argv.slice(2);
if(process.env.AFTERMATH_BENCHMARK_PRODUCTION!=="yes"||!configPath||!binary){
  console.error("Set AFTERMATH_BENCHMARK_PRODUCTION=yes and pass the production Wrangler config and native runner binary.");
  process.exit(2);
}
const config=JSON.parse(await readFile(configPath,"utf8"));
const origin=new URL(config.vars?.PUBLIC_ORIGIN);
const database=config.d1_databases?.find(binding=>binding.binding==="DB")?.database_name;
assert.equal(origin.protocol,"https:");
assert.equal(origin.href,origin.origin+"/");
assert.ok(database);
const idPattern=/^[a-f0-9-]{36}$/;
const identifier=/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/g;
const user=randomUUID();
const marker="aftermath-benchmark-"+user.slice(0,8);
const cookie=randomBytes(32).toString("hex");
const sessionHash=createHash("sha256").update(cookie).digest("hex");
const directory=await mkdtemp(join(tmpdir(),"aftermath-benchmark-"));
const scanConfig=join(directory,"scan.json");
const cli="node_modules/wrangler/bin/wrangler.js";
const wranglerArgs=["--config",configPath];
let workspace;
let runner;
let measuredStart;
let measuredEnd;
const requested=new Map();
const traces=[];
const counts=new Map();
let trailing="";
let tailFailed=false;

function readTrace(payload){
  const request=payload.event?.request;
  if(!request||new Headers(request.headers).get("x-aftermath-benchmark")!==marker)return;
  const result=payload.logs?.map(log=>log.message?.[0]).flatMap(message=>{
    if(typeof message!=="string"||!message.startsWith("{"))return [];
    try{return [JSON.parse(message)];}catch{return [];}
  }).find(message=>message.event==="job_result");
  traces.push({
    route:request.method+" "+new URL(request.url).pathname.replace(identifier,":id"),
    cpu:payload.cpuTime,wall:payload.wallTime,outcome:payload.outcome,timestamp:payload.eventTimestamp,
    reads:result?.d1BatchRowsRead,writes:result?.d1BatchRowsWritten,detector:result?.detector,
  });
}

const tail=spawn(process.execPath,[cli,"tail","--format","json",...wranglerArgs],{stdio:["ignore","pipe","ignore"]});
tail.stdout.setEncoding("utf8").on("data",chunk=>{
  trailing+=chunk;
  const entries=trailing.split(/^}\r?\n/m);
  trailing=entries.pop()??"";
  for(const entry of entries){
    const start=entry.indexOf("{");
    if(start<0)continue;
    try{readTrace(JSON.parse(entry.slice(start)+"}"));}catch{ /* skip non-event output */ }
  }
  if(trailing.length>2_000_000)trailing="";
});
tail.once("error",()=>{tailFailed=true;});
tail.once("exit",()=>{tailFailed=true;});

async function d1(sql){
  const {stdout}=await exec(process.execPath,[cli,"d1","execute",database,"--remote","--json",...wranglerArgs,"--command",sql],{timeout:30_000});
  const records=JSON.parse(stdout);
  assert.ok(records.every(record=>record.success));
}

async function api(path,{method="GET",data,status=200,lease,key,useRunner=false,measure=false}={}){
  const time=performance.now();
  const headers=new Headers({Origin:origin.origin,"X-Aftermath-Benchmark":marker});
  if(useRunner){
    headers.set("Authorization","Bearer "+runner.token);
    headers.set("X-Aftermath-Detectors","tls,lifecycle,dns,dependencies,cron,cron-policy,api,api-lifecycle,credential");
  }else headers.set("Cookie","aftermath_session="+cookie);
  if(data)headers.set("Content-Type","application/json");
  if(key)headers.set("Idempotency-Key",key);
  if(lease)headers.set("X-Lease-Token",lease);
  const response=await fetch(new URL("/api/v1/"+path,origin),{
    method,headers,body:data?JSON.stringify(data):undefined,redirect:"error",signal:AbortSignal.timeout(12000),
  });
  if(measure){
    const label=method+" "+path.replace(identifier,":id");
    const entry=requested.get(label)??[];
    entry.push(performance.now()-time);
    requested.set(label,entry);
    counts.set(response.status,(counts.get(response.status)??0)+1);
  }
  if(response.status!==status) throw new Error(method+" "+path+" returned HTTP "+response.status+" ("+(response.headers.get("x-request-id")??"no request ID")+")");
  return status===204?null:response.json();
}

function distribution(values){
  if(!values.length)return null;
  const sorted=values.toSorted((a,b)=>a-b);
  const at=percentile=>Number(sorted[Math.ceil(percentile*sorted.length)-1].toFixed(2));
  return {p50:at(.5),p95:at(.95),max:at(1),n:values.length};
}

try{
  await wait(3500);
  if(tailFailed)throw new Error("The Cloudflare tail session failed to connect.");
  await d1(`INSERT INTO users (id,github_id,login) VALUES ('${user}','fixture:${user}','production-benchmark');
    INSERT INTO sessions (token_hash,user_id,expires_at) VALUES ('${sessionHash}','${user}',${Date.now()+900_000})`);
  workspace=(await api("workspaces",{method:"POST",data:{name:"Production benchmark "+user.slice(0,8)},status:201})).id;
  assert.match(workspace,idPattern);
  const ws="workspaces/"+workspace+"/";
  const expiry=new Date(Date.now()+86400000*2).toISOString().slice(0,10);
  const profiles=[
    {kind:"credential",name:"Benchmark rotation",label:"Synthetic certificate metadata",expiresOn:expiry},
    {kind:"cron",name:"Benchmark schedule",timezone:"UTC",expression:"*/10 * * * *",durationMinutes:14,allowOverlap:false,
      maxRuntimeMinutes:10,completionDeadlineMinutes:12,minIntervalMinutes:11,windowDays:7},
    {kind:"api_lifecycle",name:"Benchmark sunset",provider:"Synthetic API",version:"v1",sunsetDate:expiry,
      verifiedOn:new Date().toISOString().slice(0,10),source:"https://example.com/"},
  ];
  const assets=[];
  for(const data of profiles)assets.push((await api(ws+"assets",{method:"POST",status:201,data})).id);
  runner=await api(ws+"runners",{method:"POST",data:{name:"Production benchmark runner"},status:201});
  const duration=180_000;
  measuredStart=Date.now();
  console.log("Running 180 seconds of production traffic at one dashboard read per second and up to 12 scan jobs.");
  const workers=await Promise.allSettled([
    (async()=>{
      for(let slot=0;slot<180;slot++){
        const start=Date.now();
        if(start-measuredStart>=duration)break;
        await api(ws+(slot%4===0?"timeline":"dashboard/summary"),{measure:true});
        await wait(Math.max(0,1000-(Date.now()-start)));
      }
    })(),
    (async()=>{
      for(let job=0;job<12;job++){
        const start=Date.now();
        const queued=await api(ws+"scans",{method:"POST",data:{assetId:assets[job%assets.length]},key:randomUUID(),status:201,measure:true});
        const claim=await api("runner/jobs/claim",{method:"POST",useRunner:true,measure:true});
        assert.equal(claim.id,queued.id);
        await writeFile(scanConfig,JSON.stringify({targets:[claim.target]}),{mode:0o600});
        const {stdout}=await exec(binary,["scan","--config",scanConfig,"--format","json"],{timeout:10_000});
        const [data]=JSON.parse(stdout);
        const result=await api("runner/jobs/"+claim.id+"/results",{method:"POST",useRunner:true,lease:claim.leaseToken,data,measure:true});
        assert.equal(result.status,"COMPLETED");
        await wait(Math.max(0,15000-(Date.now()-start)));
      }
    })(),
  ]);
  measuredEnd=Date.now();
  await wait(2800);
  for(const worker of workers)if(worker.status==="rejected")throw worker.reason;
  const retained=traces.filter(trace=>typeof trace.timestamp==="number"&&trace.timestamp>=measuredStart&&trace.timestamp<=measuredEnd);
  const results=retained.filter(trace=>typeof trace.reads==="number");
  const byRoute=Map.groupBy(retained,row=>row.route);
  const byDetector=Map.groupBy(results,row=>row.detector);
  console.log(JSON.stringify({
    start:new Date(measuredStart).toISOString(),end:new Date(measuredEnd).toISOString(),
    responseStatuses:Object.fromEntries(counts),
    edgeMs:Object.fromEntries([...requested].map(([route,values])=>[route,distribution(values)])),
    workerCPUms:distribution(retained.map(r=>r.cpu).filter(Number.isFinite)),
    workerResultCPUms:distribution(results.map(r=>r.cpu).filter(Number.isFinite)),
    workerCPUByRouteMs:Object.fromEntries([...byRoute].map(([route,rows])=>[route,distribution(rows.map(row=>row.cpu).filter(Number.isFinite))])),
    resultCPUByDetectorMs:Object.fromEntries([...byDetector].map(([detector,rows])=>[detector,distribution(rows.map(row=>row.cpu).filter(Number.isFinite))])),
    cpuOver10ms:retained.filter(r=>r.cpu>10).length,
    workerOutcomes:retained.reduce((out,r)=>({...out,[r.outcome]:(out[r.outcome]??0)+1}),{}),
    commitBatches:{count:results.length,rowsRead:results.reduce((a,b)=>a+b.reads,0),rowsWritten:results.reduce((a,b)=>a+b.writes,0)},
  },null,2));
  assert.equal(results.length,12,"Cloudflare did not capture all 12 result-commit measurements");
  assert.ok(retained.some(row=>Number.isFinite(row.cpu)),"Cloudflare did not report CPU timing");
} catch(error) {
  process.exitCode=1;
  console.error("Benchmark failed:", error.code??error.name, error.message.split("\n")[0].slice(0,250));
} finally {
  tail.kill();
  if(runner&&workspace)await api("workspaces/"+workspace+"/runners/"+runner.id,{method:"DELETE",status:204}).catch(()=>{});
  try{
    const onlyFixture=`workspace_id='${workspace}' AND EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id='${workspace}' AND user_id='${user}' AND role='owner')`;
    if(workspace&&idPattern.test(workspace))await d1(`
      DELETE FROM scan_jobs WHERE ${onlyFixture}; DELETE FROM findings WHERE ${onlyFixture};
      DELETE FROM runners WHERE ${onlyFixture}; DELETE FROM assets WHERE ${onlyFixture};
      DELETE FROM workspace_members WHERE workspace_id='${workspace}' AND user_id='${user}';
      DELETE FROM workspaces WHERE id='${workspace}' AND name='Production benchmark ${user.slice(0,8)}';
      DELETE FROM sessions WHERE user_id='${user}'; DELETE FROM users WHERE id='${user}' AND github_id='fixture:${user}'`);
    else await d1(`DELETE FROM sessions WHERE user_id='${user}'; DELETE FROM users WHERE id='${user}' AND github_id='fixture:${user}'`);
    console.log("Removed benchmark identity and workspace.");
  }catch{
    process.exitCode=1;
    console.error("Benchmark cleanup needs attention for workspace",workspace??"(unknown)");
  }
  await rm(directory,{recursive:true,force:true});
}
