import {useState,type FormEvent} from "react";
import {type List,type Workspace,api,day,stamp} from "./api.ts";
import {Empty,ErrorNotice,Loading} from "./components.tsx";
import {endpoint,useAction,useData} from "./workspace-data.ts";

export type RegistryEntry={
  key:string;provider:string;version:string;sunsetDate:string;source:string;verifiedOn:string;
};
type GroupJob={id:string;name:string;resourceGroup:string;expression:string;timezone:string;durationMinutes:number};
type Interval={start:number;end:number};
type Preview={through:number;excluded:string[];conflicts:{left:string;right:string;overlap:Interval}[]};
const simulationCap=512;

function firstOverlap(left:Interval[],right:Interval[],through:number) {
  for(let i=0,j=0;i<left.length&&j<right.length;){
    const a=left[i], b=right[j];
    const start=Math.max(a.start,b.start);
    const end=Math.min(a.end,b.end,through);
    if(start<end) return {start,end};
    if(a.end<b.end) i++;
    else j++;
  }
  return undefined;
}

async function compareSchedules(jobs:GroupJob[], days:number, now:number):Promise<Preview>{
  const {Cron}=await import("croner");
  const until=now+days*day;
  const preview:Preview={through:until,excluded:[],conflicts:[]};
  const windows:{name:string;intervals:Interval[]}[]=[];
  for(const job of jobs){
    if(!Number.isInteger(job.durationMinutes)||job.durationMinutes<=0){
      preview.excluded.push(job.name);
      continue;
    }
    try {
      const schedule=new Cron(job.expression,{mode:"5-part",timezone:job.timezone,stopAt:new Date(until)});
      const starts=schedule.nextRuns(simulationCap+1,new Date(now));
      if(starts.length>simulationCap)preview.through=Math.min(preview.through,starts[simulationCap].getTime());
      windows.push({name:job.name,intervals:starts.slice(0,simulationCap).map(start=>({
        start:start.getTime(),end:start.getTime()+job.durationMinutes*60_000,
      }))});
    }catch{
      preview.excluded.push(job.name);
    }
  }
  for(let i=0;i<windows.length;i++){
    for(const other of windows.slice(i+1)){
      const overlap=firstOverlap(windows[i].intervals,other.intervals,preview.through);
      if(overlap) preview.conflicts.push({left:windows[i].name,right:other.name,overlap});
    }
  }
  preview.conflicts.sort((a,b)=>a.overlap.start-b.overlap.start);
  return preview;
}

export function ScheduleGroups({workspace:{id}}:{workspace:Workspace}){
  const schedules=useData<List<GroupJob>>(id,"schedule-groups");
  const [selected,setSelected]=useState("");
  const [days,setDays]=useState(30);
  const entries=schedules.data?.items;
  const groups=[...new Set(entries?.map(item=>item.resourceGroup))];
  const jobs=entries?.filter(item=>item.resourceGroup===selected)??[];
  const simulate=useActionlessSimulation();
  return <section className="panel form-panel"><h2>Resource groups</h2>
    <p>Compare scheduled execution windows for jobs that share a resource. A match indicates possible contention based on expected durations.</p>
    <ErrorNotice error={schedules.error??simulate.error}/>
    {schedules.isPending&&<Loading/>}
    {groups.length===0&&!schedules.isPending&&<Empty title="No grouped schedules">Assign a resource group and expected duration on cron assets.</Empty>}
    {groups.length>0&&<form className="asset-form" onSubmit={event=>{
      event.preventDefault();
      void simulate.run(jobs,days);
    }}>
      <label>Resource group<select value={selected} onChange={event=>{setSelected(event.target.value);simulate.clear();}} required>
        <option value="">Choose a group</option>{groups.map(group=><option key={group}>{group}</option>)}
      </select></label>
      <label>Simulation window (days)<input type="number" min={1} max={90} value={days} onChange={event=>{setDays(Number(event.target.value));simulate.clear();}} required/></label>
      <button className="button secondary" disabled={jobs.length<2||simulate.busy}>Compare schedules</button>
    </form>}
    {simulate.data&&<div aria-live="polite">
      <p>Compared scheduled starts through {stamp(simulate.data.through)}, with up to {simulationCap} starts per job.</p>
      {simulate.data.excluded.length>0&&<p>Jobs missing a valid schedule or duration: {simulate.data.excluded.join(", ")}.</p>}
      {simulate.data.conflicts.length===0&&<p>No overlaps among the compared execution windows.</p>}
      <ul className="runner-list">{simulate.data.conflicts.slice(0,20).map(({left,right,overlap},index)=>
        <li key={index}><span className="list-copy"><strong>{left} and {right}</strong><small>{stamp(overlap.start)} to {stamp(overlap.end)}</small></span></li>)}</ul>
      {simulate.data.conflicts.length>20&&<p>Showing the earliest 20 of {simulate.data.conflicts.length} overlapping job pairs.</p>}
    </div>}
  </section>;
}

function useActionlessSimulation(){
  const [data,setData]=useState<Preview>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<Error>();
  return {data,busy,error,clear:()=>{setData(undefined);setError(undefined);},async run(jobs:GroupJob[],days:number){
    setData(undefined);
    setError(undefined);
    setBusy(true);
    try{setData(await compareSchedules(jobs,days,Date.now()));}
    catch{setError(new Error("The schedule comparison could not be completed."));}
    finally{setBusy(false);}
  }};
}

export function Retention({workspace:{id,role}}:{workspace:Workspace}){
  const policy=useData<{days:number}>(id,"retention");
  const save=useAction(id,(days:number)=>api(endpoint(id,"retention"),{method:"PATCH",body:JSON.stringify({days})}));
  return <section className="panel form-panel"><h2>History retention</h2>
    <p>Controls how long Aftermath keeps completed scan records, repository reviews and notification deliveries. Existing findings and their audit history stay available.</p>
    <ErrorNotice error={policy.error??save.error}/>
    {policy.isPending&&<Loading/>}
    {policy.data&&(role==="owner"?<form className="asset-form" key={policy.data.days} onSubmit={event=>{
      event.preventDefault();
      const days=Number(new FormData(event.currentTarget).get("days"));
      if(days<policy.data!.days&&!window.confirm("Shorter retention permanently removes older history during cleanup. Save this policy?"))return;
      save.mutate(days);
    }}>
      <label>Keep completed history<select name="days" defaultValue={policy.data.days}>{[7,14,30].map(days=><option key={days} value={days}>{days} days</option>)}</select></label>
      <button className="button secondary" disabled={save.isPending}>Save retention</button>
    </form>:<p>{policy.data.days} days</p>)}
    {save.isSuccess&&<p role="status">Retention saved.</p>}
  </section>;
}

export function CredentialImport({workspace:{id}}:{workspace:Workspace}){
  const [open,setOpen]=useState(false);
  const [error,setError]=useState<Error>();
  const save=useAction(id,(credentials:unknown)=>api<List<{label:string}>>(endpoint(id,"assets/credential-import"),{
    method:"POST",body:JSON.stringify({credentials}),
  }));
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    setError(undefined);
    const candidate=new FormData(event.currentTarget).get("metadata");
    if(!(candidate instanceof File)||!candidate.size||candidate.size>8192){
      setError(new Error("Choose a JSON metadata file under 8 KiB."));
      return;
    }
    try{
      const credentials:unknown=JSON.parse(await candidate.text());
      if(!Array.isArray(credentials)||credentials.length<1||credentials.length>20||
        credentials.some(item=>!item||typeof item!=="object"||Object.keys(item).sort().join(",")!=="expiresOn,label,name")){
        throw new Error("Use an array of 1–20 objects containing only name, label, and expiresOn.");
      }
      save.mutate(credentials,{onSuccess:()=>setOpen(false)});
    }catch(err){
      setError(err instanceof SyntaxError?new Error("The selected file is invalid JSON."):err instanceof Error?err:new Error("Could not read metadata."));
    }
  }
  return <section className="panel form-panel"><h2>Credential metadata</h2>
    <p>Import rotation deadlines from JSON. Each entry needs a name, label, and expiry date in YYYY-MM-DD format.</p>
    <button className="button secondary" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"Close import":"Import metadata"}</button>
    {open&&<form className="asset-form" onSubmit={submit}>
      <label>Credential metadata file<input type="file" accept=".json,application/json" name="metadata" required/></label>
      <button className="button primary" disabled={save.isPending}>Import deadlines</button>
    </form>}
    <ErrorNotice error={error??save.error}/>
    {save.isSuccess&&<p role="status">Saved {save.data.items.length} credential metadata records.</p>}
  </section>;
}
