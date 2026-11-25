import {createHash} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawn,spawnSync} from "node:child_process";

const persist = mkdtempSync(join(tmpdir(),"aftermath-browser-"));
const config = "apps/api/wrangler.jsonc";
const wrangler = "node_modules/.bin/wrangler";
const port = process.env.AFTERMATH_FIXTURE_PORT ?? "8795";
const flags = ["--config",config,"--persist-to",persist];
const environment = {...process.env,CI:"1",WRANGLER_LOG_PATH:join(persist,"wrangler.log"),WRANGLER_SEND_METRICS:"false"};
const session = "e".repeat(64);
const hash = createHash("sha256").update(session).digest("hex");

function setup(args:string[]) {
  const result = spawnSync(wrangler,args,{env:environment,encoding:"utf8"});
  if (result.status===0) return;
  console.error(result.error ?? result.stderr ?? result.stdout);
  rmSync(persist,{recursive:true,force:true});
  process.exit(1);
}

setup(["d1","migrations","apply","aftermath","--local",...flags]);
setup(["d1","execute","aftermath","--local",...flags,"--command",
  `INSERT INTO users(id,github_id,login) VALUES ('test-user','42','test-operator');
  INSERT INTO sessions(token_hash,user_id,expires_at) VALUES ('${hash}','test-user',${Date.now()+3_600_000});`,
]);

const worker = spawn(wrangler,["dev","--local",...flags,"--ip","127.0.0.1","--port",port],{env:environment,stdio:"inherit"});
for (const signal of ["SIGTERM","SIGINT"] as const) process.on(signal,()=>worker.kill(signal));
worker.on("exit",code=>{
  rmSync(persist,{recursive:true,force:true});
  process.exit(code ?? 0);
});
