import {useState, type FormEvent} from "react";
import {useSearchParams} from "react-router";
import {detectorNames, type Detector} from "../../../packages/contracts/detectors.ts";
import {type Asset, type List, type Workspace, api, stamp} from "./api.ts";
import {Empty, ErrorNotice, Loading, Status} from "./components.tsx";
import {endpoint,useAction,useData} from "./workspace-data.ts";

type Schedule={id:string;asset_id:string;asset_name:string;detector:Detector;interval_minutes:number;next_at:number;last_outcome:string|null};
type Provider="discord"|"telegram"|"webhook";
type Notifications=List<{id:string;name:string;provider:Provider;cadence:string}>&{deliveries:{id:string;message:string;status:string;attempts:number}[]};
type GitHub={
  installUrl:string|null;installations:{id:number;account:string}[];
  repositories:{id:number;owner:string;repository:string}[];
  activity:{id:string;repository:string;commit_sha:string;state:string;summary:string|null;created_at:number}[];
};
type GitHubRepo={id:number;name:string;owner:{login:string}};
const intervals={60:"Every hour",360:"Every 6 hours",1440:"Daily",10080:"Weekly"};
const githubOutcomes:Record<string,string>={
  linked:"Organization installation linked.",cancelled:"Organization authorization was cancelled.",
  session:"The workspace session changed. Start the link again.",identity:"Authorize the GitHub account you used to sign in to Aftermath.",
  organization_admin:"Authorize as an active GitHub organization owner.",
  installation_conflict:"This installation could not be linked. Check workspace ownership and installation limits.",
  github_unavailable:"GitHub could not verify the organization. Check its OAuth app policy and try again.",
};

function json(method:string,data?:unknown):RequestInit{
  return {method,body:data===undefined?undefined:JSON.stringify(data)};
}

export function WorkspaceIntegrations({workspace}: {workspace:Workspace}){
  return <div className="integrations-grid"><Schedules workspace={workspace}/><Connections workspace={workspace}/><NotificationsPanel workspace={workspace}/></div>;
}

function Schedules({workspace:{id,role}}:{workspace:Workspace}){
  const schedules=useData<List<Schedule>>(id,"schedules",true);
  const assets=useData<List<Asset>>(id,"assets");
  const save=useAction(id,(input:object)=>api(endpoint(id,"schedules"),json("POST",input)));
  const remove=useAction(id,(schedule:string)=>api(endpoint(id,"schedules/"+schedule),json("DELETE")));
  const [asset,setAsset]=useState("");
  const available=assets.data?.items??[];
  const selected=available.find(item=>item.id===asset);

  function add(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const fields=new FormData(event.currentTarget);
    const detector=String(fields.get("detector")??"");
    save.mutate({assetId:asset,minutes:Number(fields.get("interval")),detector:detector||undefined});
  }

  return <section className="panel form-panel"><h2>Scan schedules</h2><p>Queue an authorized asset at a fixed interval.</p>
    <ErrorNotice error={schedules.error??assets.error??save.error??remove.error}/>
    {role==="owner"&&available.length>0&&<form className="asset-form" onSubmit={add}>
      <label>Scheduled asset<select required value={asset} onChange={event=>setAsset(event.target.value)}><option value="">Choose an asset</option>{available.map(item=><option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
      {selected?.kind==="domain"&&<label>Scanner<select name="detector"><option value="tls">TLS</option><option value="dns">DNS</option></select></label>}
      <label>Interval<select name="interval" defaultValue="1440">{Object.entries(intervals).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <button className="button primary" disabled={save.isPending||!asset}>Save schedule</button>
    </form>}
    {schedules.isPending&&<Loading/>}
    {schedules.data?.items.length===0&&<Empty title="No schedules">Register an asset and choose when to scan it.</Empty>}
    <ul className="runner-list">{schedules.data?.items.map(item=><li key={item.id}>
      <span className="list-copy"><strong>{item.asset_name} · {detectorNames[item.detector]}</strong><small>{intervals[item.interval_minutes as keyof typeof intervals]} · {stamp(item.next_at)}{item.last_outcome&&" · "+item.last_outcome}</small></span>
      {role==="owner"&&<button type="button" className="button secondary" disabled={remove.isPending} onClick={()=>remove.mutate(item.id)}>Remove schedule</button>}
    </li>)}</ul>
  </section>;
}

function NotificationsPanel({workspace:{id,role}}:{workspace:Workspace}){
  const notifications=useData<Notifications>(id,"notifications",true);
  const save=useAction(id,(input:object)=>api(endpoint(id,"notifications/channels"),json("POST",input)));
  const remove=useAction(id,(channel:string)=>api(endpoint(id,"notifications/channels/"+channel),json("DELETE")));
  const [provider,setProvider]=useState<Provider>("discord");
  const [show,setShow]=useState(false);
  function add(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const text=(key:string)=>String(form.get(key)??"").trim();
    const settings=provider==="telegram"?{token:text("token"),chatId:text("chatId")}:
      provider==="webhook"?{path:text("path"),signingKey:text("signingKey")}:{url:text("url")};
    save.mutate({name:text("name"),cadence:text("cadence"),minimum:text("minimum"),configuration:{provider,...settings}},
      {onSuccess:()=>setShow(false)});
  }
  return <section className="panel form-panel"><h2>Notifications</h2><p>Send finding changes or scheduled summaries to an authorized channel.</p>
    <ErrorNotice error={notifications.error??save.error??remove.error}/>
    {role==="owner"&&<button className="button secondary" type="button" aria-expanded={show} onClick={()=>setShow(!show)}>{show?"Close channel form":"Add notification channel"}</button>}
    {show&&<form className="asset-form" onSubmit={add}>
      <label>Channel name<input name="name" maxLength={80} required/></label>
      <label>Provider<select value={provider} onChange={event=>setProvider(event.target.value as Provider)}>
        <option value="discord">Discord</option><option value="telegram">Telegram</option><option value="webhook">Signed webhook</option>
      </select></label>
      <label>Delivery<select name="cadence"><option value="immediate">On change</option><option value="daily">Daily digest</option><option value="weekly">Weekly digest</option></select></label>
      <label>Minimum severity<select name="minimum" defaultValue="high"><option>low</option><option>medium</option><option>high</option><option>critical</option></select></label>
      {provider==="discord"&&<label>Discord webhook URL<input type="password" name="url" autoComplete="off" required/></label>}
      {provider==="telegram"&&<><label>Bot token<input type="password" name="token" autoComplete="off" required/></label><label>Telegram chat ID<input name="chatId" required/></label></>}
      {provider==="webhook"&&<><label>Path on approved origin<input name="path" placeholder="/api/aftermath" required/></label><label>Signing key<input type="password" name="signingKey" autoComplete="off" minLength={24} required/></label></>}
      <button className="button primary" disabled={save.isPending}>Save channel</button>
    </form>}
    {notifications.isPending&&<Loading/>}
    <ul className="runner-list">{notifications.data?.items.map(item=><li key={item.id}><span className="list-copy"><strong>{item.name}</strong><small>{item.provider} · {item.cadence}</small></span>
      {role==="owner"&&<button type="button" className="button secondary" disabled={remove.isPending} onClick={()=>remove.mutate(item.id)}>Remove channel</button>}
    </li>)}</ul>
    {notifications.data&&notifications.data.items.length===0&&<Empty title="No notification channels">Choose where Aftermath should send updates.</Empty>}
    {!!notifications.data?.deliveries.length&&<><h3>Recent deliveries</h3><ul className="runner-list">{notifications.data.deliveries.map(item=><li key={item.id}>
      <span className="list-copy"><strong>{item.message}</strong><small>Attempts {item.attempts}</small></span><Status value={item.status}/>
    </li>)}</ul></>}
  </section>;
}

function Connections({workspace:{id,role}}:{workspace:Workspace}){
  const github=useData<GitHub>(id,"github",true);
  const [search]=useSearchParams();
  const outcome=search.get("github");
  const link=useAction(id,(installationId:number)=>api(endpoint(id,"github/installations"),json("POST",{installationId})));
  const linkOrganization=useAction(id,(installationId:number)=>api<{url:string}>("auth/github/organization",json("POST",{installationId,workspace:id})));
  const remove=useAction(id,(installation:number)=>api(endpoint(id,"github/installations/"+installation),json("DELETE")));
  const browse=useAction(id,(number:number)=>api<List<GitHubRepo>>(endpoint(id,`github/installations/${number}/repositories`)));
  const enroll=useAction(id,(input:{installationId:number;repositoryId:number})=>api(endpoint(id,"github/repositories"),json("POST",input)));
  const scan=useAction(id,(repo:number)=>api<{queued:boolean}>(endpoint(id,`github/repositories/${repo}/scan`),json("POST")));
  const [selected,setSelected]=useState(0);
  const [organization,setOrganization]=useState(false);
  return <section className="panel form-panel"><h2>GitHub App</h2><p>Review runtime versions, dependencies, and GitHub Actions schedules on push and pull request.</p>
    <ErrorNotice error={github.error??link.error??linkOrganization.error??browse.error??enroll.error??remove.error??scan.error}/>
    {outcome&&<p role="status">{githubOutcomes[outcome]??"Organization access could not be verified. Start the link again."}</p>}
    {github.isPending&&<Loading/>}
    {role==="owner"&&github.data?.installUrl&&<>
      <a className="text-link" href={github.data.installUrl} target="_blank" rel="noreferrer">Install the GitHub App</a>
      <form className="asset-form" onSubmit={event=>{
        event.preventDefault();
        const installation=Number(new FormData(event.currentTarget).get("installation"));
        if(organization) linkOrganization.mutate(installation,{onSuccess:result=>window.location.assign(result.url)});
        else link.mutate(installation);
      }}>
        <label>Installation type<select value={organization?"organization":"personal"} onChange={event=>setOrganization(event.target.value==="organization")}>
          <option value="personal">Personal account</option><option value="organization">Organization</option>
        </select></label>
        <label>{organization?"Organization installation ID":"Personal installation ID"}<input name="installation" type="number" min={1} required/></label>
        <button className="button primary" disabled={link.isPending||linkOrganization.isPending}>{organization?"Verify organization ownership":"Link installation"}</button>
      </form>
    </>}
    {github.data&&!github.data.installUrl&&<Empty title="GitHub App setup required">Set the GitHub App slug and credentials on the Worker to connect repositories.</Empty>}
    {role==="owner"&&<ul className="runner-list">{github.data?.installations.map(item=><li key={item.id}>
      <span className="list-copy"><strong>{item.account}</strong><small>Installation {item.id}</small></span>
      <button className="button secondary" type="button" disabled={browse.isPending} onClick={()=>{setSelected(item.id);browse.mutate(item.id);}}>Find repositories</button>
      <button className="button secondary" type="button" disabled={remove.isPending} onClick={()=>{if(window.confirm("Unlink this installation and its local review history?"))remove.mutate(item.id,{onSuccess:()=>browse.reset()});}}>Unlink</button>
    </li>)}</ul>}
    {browse.data&&<form className="asset-form" onSubmit={event=>{
      event.preventDefault();enroll.mutate({installationId:selected,repositoryId:Number(new FormData(event.currentTarget).get("repo"))});
    }}>
      <label>Approved repository<select name="repo" required><option value="">Choose a repository</option>{browse.data.items.map(repo=><option key={repo.id} value={repo.id}>{repo.owner.login}/{repo.name}</option>)}</select></label>
      <button className="button primary" disabled={enroll.isPending}>Enable repository</button>
    </form>}
    {scan.data&&<p className="feedback" role="status">{scan.data.queued?"GitHub review queued.":"This commit is already queued or the workspace budget is full."}</p>}
    <ul className="runner-list">{github.data?.repositories.map(repo=><li key={repo.id}>
      <span className="list-copy"><strong>{repo.owner}/{repo.repository}</strong></span>{role==="owner"&&<button className="button secondary"
        disabled={scan.isPending} type="button" onClick={()=>scan.mutate(repo.id)}>Review latest commit</button>}
    </li>)}</ul>
    {!!github.data?.activity.length&&<><h3>Recent repository reviews</h3><ul className="runner-list">{github.data.activity.map(item=><li key={item.id}>
      <span className="list-copy"><strong>{item.repository}</strong><small>{item.commit_sha.slice(0,8)} · {stamp(item.created_at)}</small></span><Status value={item.state}/>
      {!!item.summary&&<details><summary>Review evidence</summary><pre>{JSON.stringify(JSON.parse(item.summary),null,2)}</pre></details>}
    </li>)}</ul></>}
  </section>;
}
