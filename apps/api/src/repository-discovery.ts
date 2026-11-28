import {Cron} from "croner";
import {parseDocument} from "yaml";

type PackageVersion={ecosystem:"npm"|"go";name:string;version:string;file:string;relationship?:"direct"|"transitive"};
type Schedule={file:string;expression:string;timezone:string};
type Runtime={slug:string;version:string};
export type RepoSnapshot={packages:PackageVersion[];schedules:Schedule[];runtimes:Runtime[];limited:boolean};
type FileReader=(path:string)=>Promise<string|null>;
const versionPattern=/^v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9+.-]+)?$/;
const runtimePattern=/^v?(\d{1,4}(?:\.\d{1,4}){0,3})$/;
const namePattern=/^(?:@?[A-Za-z0-9][A-Za-z0-9._~-]*)(?:\/[A-Za-z0-9][A-Za-z0-9._~-]*)*$/;
const workflowName=/^[A-Za-z0-9_.-]{1,100}\.ya?ml$/;
const record=(value:unknown)=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
const json=(raw:string)=>JSON.parse(raw) as unknown;
const manifestSections=["dependencies","devDependencies","optionalDependencies"];
const packageLimit=2000;
export const workflowLimit=4;
export const runtimeLimit=6;

export function packageKey(value:PackageVersion){return value.ecosystem+":"+value.name+"@"+value.version;}
export function scheduleKey(value:Schedule){return JSON.stringify([value.file,value.expression,value.timezone]);}
function yaml(raw:string){
  const document=parseDocument(raw,{schema:"core",uniqueKeys:true});
  if(document.errors.length) throw new Error("Invalid repository YAML");
  return document.toJS({maxAliasCount:0}) as unknown;
}

function extractDependencies(name:string,raw:string,manifest:Record<string,unknown>,add:(pkg:PackageVersion)=>void){
  const put=(pkg:string,version:unknown,direct?:boolean,ecosystem:"npm"|"go"="npm")=>{
    if(!namePattern.test(pkg)||pkg.length>160||typeof version!=="string"||version.length>96||!versionPattern.test(version))return;
    add({name:pkg,version,file:name,ecosystem,relationship:direct===undefined?undefined:direct?"direct":"transitive"});
  };
  if(name==="go.mod"){
    const replaces=new Map<string,string>();
    const required:{name:string;version:string;direct:boolean}[]=[];
    let section="";
    for(const line of raw.split("\n")){
      const trimmed=line.trim();
      if(trimmed===")"){section="";continue;}
      const [kind,...args]=trimmed.split(/\s+/);
      if((kind==="require"||kind==="replace")&&args[0]==="("){section=kind;continue;}
      const fields=section?[kind,...args]:args;
      if((section||kind)==="require"&&fields[0]&&fields[1])required.push({name:fields[0],version:fields[1],direct:!trimmed.includes("// indirect")});
      if((section||kind)==="replace"){
        const index=fields.indexOf("=>");
        if(index===1||index===2)replaces.set(fields.slice(0,index).join(" "),fields.slice(index+1,index+3).join(" "));
      }
    }
    for(const pkg of required){
      const replacement=replaces.get(pkg.name+" "+pkg.version)??replaces.get(pkg.name);
      const [resolved,version]=replacement?replacement.split(" "):[pkg.name,pkg.version];
      put(resolved,version,pkg.direct,"go");
    }
    return true;
  }
  if(name==="pnpm-lock.yaml"){
    const lock=record(yaml(raw));
    if(String(lock.lockfileVersion)!=="9"&&String(lock.lockfileVersion)!=="9.0")return false;
    const direct=new Set<string>();
    for(const importer of Object.values(record(lock.importers))){
      for(const section of manifestSections){
        for(const [pkg,item] of Object.entries(record(record(importer)[section]))){
          const version=record(item).version;
          if(typeof version!=="string")continue;
          const ref=version.split("(")[0];
          direct.add(ref.lastIndexOf("@")>0?ref:pkg+"@"+ref);
        }
      }
    }
    for(const path of Object.keys(record(lock.packages))){
      const key=path.split("(")[0];
      const split=key.lastIndexOf("@");
      if(split>0)put(key.slice(0,split),key.slice(split+1),direct.has(key));
    }
    return true;
  }
  const lock=record(json(raw));
  if(lock.lockfileVersion===1){
    const direct=new Set(manifestSections.flatMap(section=>Object.keys(record(manifest[section]))));
    const stack=[{nodes:record(lock.dependencies),depth:0}];
    let visited=0;
    while(stack.length){
      const {nodes,depth}=stack.pop()!;
      for(const [pkg,entry] of Object.entries(nodes)){
        if(visited++>=packageLimit||depth>50)return false;
        const data=record(entry);
        put(pkg,data.version,depth===0&&Object.keys(manifest).length===0?undefined:depth===0&&direct.has(pkg));
        if(data.dependencies)stack.push({nodes:record(data.dependencies),depth:depth+1});
      }
    }
    return true;
  }
  if(lock.lockfileVersion!==2&&lock.lockfileVersion!==3)return false;
  if(!lock.packages||typeof lock.packages!=="object")return false;
  const packages=record(lock.packages);
  const direct=new Set<string>();
  for(const [path,descriptor] of Object.entries(packages)){
    if(("/"+path+"/").includes("/node_modules/")||path.split("/").some(part=>part===".."||part==="."))continue;
    for(const section of manifestSections){
      for(const pkg of Object.keys(record(record(descriptor)[section]))){
        for(const parts=path?path.split("/"):[];;parts.pop()){
          const candidate=[...parts,"node_modules",pkg].join("/");
          if(Object.hasOwn(packages,candidate)){direct.add(candidate);break;}
          if(!parts.length) break;
        }
      }
    }
  }
  for(const [path,descriptor] of Object.entries(packages)){
    const rooted="/"+path;
    const index=rooted.lastIndexOf("/node_modules/");
    const data=record(descriptor);
    if(index<0||data.link===true)continue;
    const pkg=typeof data.name==="string"?data.name:rooted.slice(index+"/node_modules/".length);
    put(pkg,data.version,Object.hasOwn(packages,"")||direct.has(path)?direct.has(path):undefined);
  }
  return true;
}

export async function discoverRepository(files:Set<string>,workflows:string[],read:FileReader):Promise<RepoSnapshot>{
  const lock=["npm-shrinkwrap.json","package-lock.json","pnpm-lock.yaml"].find(file=>files.has(file));
  const selected=[...[".nvmrc","go.mod","Dockerfile","package.json","pyproject.toml"].filter(file=>files.has(file)),
    ...(lock?[lock]:[]),...workflows.filter(file=>workflowName.test(file)).sort().slice(0,workflowLimit).map(file=>".github/workflows/"+file)];
  const sources=new Map<string,string|null>();
  // Limit simultaneous provider connections. A pull request reads its base after its head.
  for(let i=0;i<selected.length;i+=4){
    const batch=await Promise.all(selected.slice(i,i+4).map(async file=>[file,await read(file)] as const));
    for(const [file,raw] of batch)sources.set(file,raw);
  }
  const packages=new Map<string,PackageVersion>();
  const runtimes=new Map<string,Runtime>();
  const schedules=new Map<string,Schedule>();
  let limited=workflows.length>workflowLimit||[...sources.values()].some(value=>value===null)||
    (!lock&&(files.has("yarn.lock")||files.has("bun.lock")||files.has("bun.lockb")));
  const addRuntime=(slug:string,pin:unknown)=>{
    const match=typeof pin==="string"?runtimePattern.exec(pin.trim().replace(/^=/,"")):null;
    if(match)runtimes.set(slug+":"+match[1],{slug,version:match[1]});
  };
  for(const [file,raw] of sources){
    if(raw===null)continue;
    try{
      if(file===lock||file==="go.mod"){
        if(!extractDependencies(file,raw,record(sources.get("package.json")?json(sources.get("package.json")!):null),pkg=>{
          if(packages.size===packageLimit){limited=true;return;}
          const key=packageKey(pkg);
          if(!packages.has(key)||pkg.relationship==="direct")packages.set(key,pkg);
        }))limited=true;
      }
      if(file===".nvmrc")addRuntime("nodejs",raw);
      if(file==="go.mod")addRuntime("go",/^toolchain\s+go(\S+)/m.exec(raw)?.[1]??/^go\s+(\S+)/m.exec(raw)?.[1]);
      if(file==="package.json")addRuntime("nodejs",record(record(json(raw)).engines).node);
      if(file==="pyproject.toml")addRuntime("python",/^\s*requires-python\s*=\s*["']\s*==\s*(\d+(?:\.\d+){0,3})/m.exec(raw)?.[1]);
      if(file==="Dockerfile"){
        const identifiers:Record<string,string>={node:"nodejs",python:"python",golang:"go","eclipse-temurin":"java",
          postgres:"postgresql",mysql:"mysql",redis:"redis",ubuntu:"ubuntu",debian:"debian"};
        for(const match of raw.matchAll(/^\s*FROM\s+(?:--\S+\s+)*([a-z-]+):([0-9.]+)(?:[-\s@]|$)/gim)){
          const slug=identifiers[match[1].toLowerCase()];
          if(slug)addRuntime(slug,match[2]);
        }
      }
      if(file.startsWith(".github/workflows/")){
        const triggers=record(record(yaml(raw)).on);
        if(Array.isArray(triggers.schedule)){
          if(triggers.schedule.length>12)limited=true;
          for(const item of triggers.schedule.slice(0,12)){
            const config=record(item);
            if(typeof config.cron!=="string"||config.cron.length>120){limited=true;continue;}
            const expression=config.cron.trim().replace(/\s+/g," ");
            const timezone=typeof config.timezone==="string"?config.timezone:"UTC";
            if(timezone.length>64){limited=true;continue;}
            const entry={file,expression,timezone};
            schedules.set(scheduleKey(entry),entry);
          }
        }
      }
    }catch{
      limited=true;
    }
  }
  return {packages:[...packages.values()],schedules:[...schedules.values()],runtimes:[...runtimes.values()],limited};
}

export function scheduleRisk(schedule:Schedule,now:number){
  try{
    if(!/^[\w */?,-]+$/.test(schedule.expression)||schedule.expression.split(" ").length!==5||schedule.timezone==="Local")
      return {...schedule,issue:"invalid_schedule"};
    const cron=new Cron(schedule.expression,{mode:"5-part",timezone:schedule.timezone});
    const starts=cron.nextRuns(8,new Date(now));
    if(starts.some((start,index)=>index>0&&start.getTime()-starts[index-1].getTime()<5*60_000))
      return {...schedule,issue:"frequency_below_github_minimum"};
  }catch{
    return {...schedule,issue:"invalid_schedule"};
  }
  return null;
}
