import {useMutation, useQuery, useQueryClient} from "@tanstack/react-query";
import {Activity, ArrowLeft, ArrowRight, ArrowUpRight, CalendarDays, ExternalLink, GitBranch, Layers3, LogIn, LogOut, Moon, Plus, Radio, ScanLine, Settings2, ShieldCheck, Sun, TriangleAlert} from "lucide-react";
import {CredentialImport,Retention,ScheduleGroups,type RegistryEntry} from "./workspace-policies.tsx";
import {useState, type FormEvent} from "react";
import {Link, NavLink, Navigate, Outlet, Route, Routes, useLocation, useNavigate, useOutletContext, useParams, useSearchParams} from "react-router";
import {detectorNames, type Detector} from "../../../packages/contracts/detectors.ts";
import {products} from "../../../packages/contracts/products.ts";
import {type Asset, type Finding, type FindingDetail, type List, type Runner, type Scan, type ScanDetail, type Summary, type Workspace, api, day, deadline, stamp} from "./api.ts";
import {Brand, Empty, ErrorNotice, FindingList, FormName, Heading, Horizon, Loading, Status, grades} from "./components.tsx";
import {ContinuousTabs} from "./watermelon/continuous-tabs.tsx";
import {CopyConfirm} from "./watermelon/copy-confirm.tsx";
import {GridlineMetric} from "./watermelon/gridline-metric.tsx";

import {endpoint, useAction, useData} from "./workspace-data.ts";
import {WorkspaceGraph} from "./workspace-graph.tsx";
import {WorkspaceIntegrations} from "./workspace-integrations.tsx";
const sessionKey = ["session"];
const workspaceKey = ["workspaces"];
const periods = [{id:"7",label:"7d"},{id:"30",label:"30d"},{id:"90",label:"90d"}];
const timelinePeriods = [...periods,{id:"custom",label:"Custom"},{id:"all",label:"All findings"}];

function horizonPath(now: number) {
  const hour = 3_600_000;
  const from = now-now%hour;
  return `timeline?from=${from}&to=${from+91*day}`;
}

function datedWithin(items: Finding[], anchor: number, days: number) {
  return items.filter(item=>item.event_at!==null && item.event_at>=anchor && item.event_at<=anchor+days*day);
}

function useWorkspace() {
  return useOutletContext<Workspace>();
}

const routes = [
  {to:"/app", label:"Overview", icon:Activity, end:true, queries:["dashboard/summary","scans"]},
  {to:"/app/timeline", label:"Timeline", icon:CalendarDays, end:false, queries:[]},
  {to:"/app/assets", label:"Assets", icon:Layers3, end:false, queries:["assets"]},
  {to:"/app/scans", label:"Scans", icon:ScanLine, end:false, queries:["scans"]},
  {to:"/app/graph", label:"Graph", icon:GitBranch, end:false, queries:["dependency-graph"]},
  {to:"/app/settings", label:"Settings", icon:Settings2, end:false, queries:["runners","dashboard/summary"]},
];

export function Dashboard({theme,toggleTheme}: {theme:string;toggleTheme:()=>void}) {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const session = useQuery({queryKey:sessionKey,queryFn:()=>api<{user:{id:string;login:string}|null}>("auth/session")});
  const list = useQuery({queryKey:workspaceKey,queryFn:()=>api<List<Workspace>>("workspaces"),enabled:!!session.data?.user});
  const [active,setActive] = useState<string|null>(null);
  const [creating,setCreating] = useState(false);
  const returnedWorkspace=location.pathname==="/app/settings"?new URLSearchParams(location.search).get("workspace"):null;
  const workspace = list.data?.items.find(item=>item.id===(returnedWorkspace??active)) ?? list.data?.items[0];
  const create = useMutation({
    mutationFn:(name:string)=>api<Workspace>("workspaces",{method:"POST",body:JSON.stringify({name})}),
    onSuccess:async item=>{
      await cache.invalidateQueries({queryKey:workspaceKey});
      setActive(item.id);setCreating(false);void navigate("/app");
    },
  });
  const logout = useMutation({mutationFn:()=>api("auth/logout",{method:"POST"}),onSuccess:()=>{
    cache.clear();setActive(null);void navigate("/app");
  }});
  const modeLabel = theme==="dark"?"Switch to light theme":"Switch to dark theme";

  if (session.isPending) return <main className="sign-in"><Brand/><Loading/></main>;
  if (session.isError || !session.data.user) return <main className="sign-in">
    <header><Brand/><button className="button icon secondary" onClick={toggleTheme} aria-label={modeLabel}>{theme==="dark"?<Sun size={18}/>:<Moon size={18}/>}</button></header>
    <section className="sign-panel panel">
      <h1>Open your workspace.</h1>
      <p>Sign in with GitHub to register assets, run scans and follow upcoming infrastructure risks.</p>
      <ErrorNotice error={session.error}/>
      <a className="button primary" href="/api/v1/auth/github"><LogIn size={18}/> Continue with GitHub <ArrowRight size={15}/></a>
      <Link className="text-link" to="/#interactive-demo">Explore the synthetic demo <ExternalLink size={14}/></Link>
    </section>
  </main>;

  function warm(id: string,to: string,paths: string[]) {
    const targets = to==="/app" || to==="/app/timeline" ? [...paths,horizonPath(Date.now())] : paths;
    for (const path of targets) {
      void cache.prefetchQuery({queryKey:[id,path],queryFn:()=>api(endpoint(id,path)),staleTime:5000});
    }
  }

  return <div className="workspace-shell">
    <a href="#main-content" className="skip-link">Skip to content</a>
    <aside className="sidebar">
      <Brand/>
      <div className="workspace-control">
        <label htmlFor="workspace-select">Workspace</label>
        <div><select id="workspace-select" disabled={!workspace} value={workspace?.id ?? ""} onChange={event=>{setActive(event.target.value);void navigate("/app");}}>
          {!workspace && <option value="">No workspace</option>}
          {list.data?.items.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select><button className="button icon secondary" aria-label="Create workspace" onClick={()=>setCreating(!creating)}><Plus size={17}/></button></div>
      </div>
      {workspace && <nav aria-label="Workspace navigation">
        {routes.map(({to,label,icon:Icon,end,queries})=><NavLink key={to} to={to} end={end}
          onPointerEnter={()=>warm(workspace.id,to,queries)} onFocus={()=>warm(workspace.id,to,queries)}><Icon size={18}/>{label}</NavLink>)}
      </nav>}
      <div className="sidebar-footer"><span className="avatar">{session.data.user.login.slice(0,2).toUpperCase()}</span>
        <span className="account-name">{session.data.user.login}</span>
        <button className="button icon plain" type="button" aria-label="Sign out" disabled={logout.isPending} onClick={()=>logout.mutate()}><LogOut size={16}/></button></div>
    </aside>
    <div className="workspace-body">
      <header className="app-topbar"><span>{workspace?.name ?? "Aftermath"} <i>/</i> {routes.findLast(item=>location.pathname.startsWith(item.to))?.label ?? "Overview"}</span>
        <button className="button icon secondary" onClick={toggleTheme} aria-label={modeLabel}>{theme==="dark"?<Sun size={17}/>:<Moon size={17}/>}</button></header>
      <main className="workspace-content" id="main-content" tabIndex={-1}>
        <ErrorNotice error={list.error ?? logout.error}/>
        {list.isPending && <Loading/>}
        {(creating || (list.isSuccess && !workspace)) && <section className="panel form-panel new-workspace">
          <h2>Create a workspace</h2><p>Workspaces scope assets, scans, findings and runner credentials.</p>
          <FormName label="Workspace name" button="Create workspace" busy={create.isPending} submit={value=>create.mutate(value)}/>
          <ErrorNotice error={create.error}/>
        </section>}
        {workspace && <div className="route-content" key={workspace.id+location.pathname}><Outlet context={workspace}/></div>}
      </main>
    </div>
  </div>;
}

export function Overview() {
  const {id} = useWorkspace();
  const navigate = useNavigate();
  const [days,setDays] = useState(30);
  const [anchor] = useState(Date.now);
  const summary = useData<Summary>(id,"dashboard/summary",true);
  const timeline = useData<List<Finding>>(id,horizonPath(anchor),true);
  const scans = useData<List<Scan>>(id,"scans",true);
  const events = datedWithin(timeline.data?.items ?? [],anchor,days);
  const data = summary.data;

  return <>
    <Heading title="Infrastructure overview" description="See what’s coming due and what your runners have verified.">
      <Link className="button primary" to="/app/assets"><Plus size={17}/> Add asset</Link>
    </Heading>
    <ErrorNotice error={summary.error}/>
    <div className="overview-bento">
      <div className="overview-metrics" aria-busy={summary.isPending}>
        <GridlineMetric title="Critical upcoming" value={data?.critical_upcoming} detail="Next 30 days" to="/app/timeline?severity=critical" icon={TriangleAlert} emphasis={!!data?.critical_upcoming}/>
        <GridlineMetric title="Monitored assets" value={data?.assets} detail={`${data?.verified_domains ?? 0} verified domains`} to="/app/assets" icon={Layers3}/>
        <GridlineMetric title="Active findings" value={data?.active_findings} detail="Open or acknowledged" to="/app/timeline?range=all&status=active" icon={Activity}/>
        <GridlineMetric title="Pending scans" value={data?.pending} detail="Queued or running" to="/app/scans" icon={ScanLine}/>
      </div>
      <section className="panel full-timeline">
        <div className="section-top"><div><h2>Failure timeline</h2><p>{events.length} upcoming {events.length===1?"deadline":"deadlines"}</p></div>
          <ContinuousTabs label="Overview timeline period" tabs={periods} activeId={String(days)} onChange={value=>setDays(Number(value))}/>
        </div>
        <ErrorNotice error={timeline.error}/>
        {timeline.isPending && <Loading/>}
        {timeline.data && <><Horizon items={events} days={days} start={anchor} onSelect={finding=>void navigate("/app/findings/"+finding.id)}/>
          <FindingList items={events.slice(0,4)} link={finding=>"/app/findings/"+finding.id}/></>}
        <div className="panel-footer"><Link className="text-link" to={"/app/timeline?range="+days}>Open timeline <ArrowUpRight size={15}/></Link></div>
      </section>
      <section className="panel scanner-coverage">
        <div className="section-top"><div><h2>Scanner coverage</h2><p>Assets ready for their next scan</p></div><ShieldCheck size={20} className="coverage-icon" aria-hidden="true"/></div>
        {summary.isPending && <Loading/>}
        {data && <>
          <ul className="coverage-list">
            <li><span className="small-icon"><Radio size={15}/></span><div><strong>TLS certificates</strong><small>Verified domains</small></div><b>{data.verified_domains}</b></li>
            <li><span className="small-icon"><Layers3 size={15}/></span><div><strong>Software lifecycle</strong><small>Registered releases</small></div><b>{data.software_assets}</b></li>
          </ul>
          <div className="verify-meta"><Activity size={15}/><span>Last successful scan</span><strong>{data.last_verified?stamp(data.last_verified):"Awaiting a scan"}</strong></div>
        </>}
      </section>
      <section className="panel recent">
        <div className="section-top"><div><h2>Recent scans</h2><p>Runner jobs and verification outcomes</p></div><Link className="text-link" to="/app/scans">View scans <ArrowUpRight size={15}/></Link></div>
        <ErrorNotice error={scans.error}/>{scans.isPending && <Loading/>}
        {scans.data && <ScanRows items={scans.data.items.slice(0,5)}/>}
      </section>
      <section className="panel distribution">
        <div className="section-top"><div><h2>Risk distribution</h2><p>Current findings by severity</p></div></div>
        {summary.isPending && <Loading/>}
        {data && <div className="risk-bars">{grades.map(severity=>{
          const count = data.severity.find(value=>value.severity===severity)?.count ?? 0;
          const share = data.active_findings?count/data.active_findings:0;
          return <div key={severity}><Status value={severity}/><span className="risk-track"><i className={severity} style={{transform:`scaleX(${share})`}}/></span><strong>{count}</strong></div>;
        })}</div>}
      </section>
    </div>
  </>;
}

export function Timeline() {
  const {id} = useWorkspace();
  const [params,setParams] = useSearchParams();
  const requested = params.get("range");
  const range = requested && timelinePeriods.some(period=>period.id===requested)?requested:"30";
  const days = range==="all"||range==="custom"?30:Number(range);
  const severity = grades.find(grade=>grade===params.get("severity")) ?? "all";
  const statusFilters = ["all","active","open","acknowledged","resolved"];
  const status = statusFilters.find(value=>value===params.get("status")) ?? "all";
  const [detector,setDetector] = useState("all");
  const [confidence,setConfidence] = useState("all");
  const [assetId,setAssetId] = useState("all");
  const [layout,setLayout] = useState("timeline");
  const [fromDate,setFromDate] = useState(()=>new Date().toISOString().slice(0,10));
  const [toDate,setToDate] = useState(()=>new Date(Date.now()+30*day).toISOString().slice(0,10));
  const assetList = useData<List<Asset>>(id,"assets");

  const [anchor] = useState(Date.now);
  const [cursor,setCursor] = useState("");
  const navigate = useNavigate();
  const findings = cursor ? "findings?cursor="+encodeURIComponent(cursor) : "findings";
  const from = Date.parse(fromDate);
  const to = Date.parse(toDate) + day - 1;
  const customValid = Number.isFinite(from)&&Number.isFinite(to)&&to>from&&to-from<=91*day;
  const selectedStart = range==="custom"&&customValid?from:anchor;
  const selectedDays = range==="custom"&&customValid?(to-from)/day:days;
  const customPath = customValid?`timeline?from=${from}&to=${to}`:horizonPath(anchor);
  const source = useData<List<Finding>>(id,range==="all"?findings:range==="custom"?customPath:horizonPath(anchor),true);
  const visible = source.data?.items ?? [];
  const items = (range==="all"?visible:datedWithin(visible,selectedStart,selectedDays))
    .filter(item=>(severity==="all"||item.severity===severity)&&(detector==="all"||item.detector===detector))
    .filter(item=>(confidence==="all"||item.confidence===confidence)&&(assetId==="all"||item.asset_id===assetId))
    .filter(item=>range!=="all" || status==="all" || (status==="active" ? item.status!=="resolved"&&(!item.disposition||item.disposition==="snoozed"&&(item.snoozed_until??0)<=Date.now()) : item.status===status));

  function changeFilter(key: string,value: string) {
    setParams(old=>{
      const next=new URLSearchParams(old);
      if ((key==="severity"||key==="status") && value==="all") next.delete(key);
      else next.set(key,value);
      return next;
    },{replace:true});
    if (key==="range") setCursor("");
  }

  return <>
    <Heading title="Failure timeline" description="See scheduled support changes and potential certificate failures with evidence for each finding."/>
    <section className="panel">
      <div className="section-top"><div><h2>{range==="all"?"Finding history":"Upcoming deadlines"}</h2><p>{range==="all"?"Includes current, undated and resolved findings.":"Dated findings within the selected window."}</p></div>
        <ContinuousTabs label="Timeline period" tabs={timelinePeriods} activeId={range} onChange={value=>changeFilter("range",value)}/>
      </div>
      <div className="filters">
        <label>Severity <select value={severity} onChange={event=>changeFilter("severity",event.target.value)}><option value="all">All severities</option>{grades.map(grade=><option key={grade}>{grade}</option>)}</select></label>
        <label>Scanner <select value={detector} onChange={event=>setDetector(event.target.value)}><option value="all">All scanners</option>{Object.entries(detectorNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        <label>Confidence <select value={confidence} onChange={event=>setConfidence(event.target.value)}><option value="all">All confidence levels</option><option value="high">High</option><option value="medium">Medium</option></select></label>
        <label>Asset <select value={assetId} onChange={event=>setAssetId(event.target.value)}><option value="all">All assets</option>{assetList.data?.items.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        {range==="custom"&&<><label>From <input type="date" value={fromDate} onChange={event=>setFromDate(event.target.value)}/></label>
          <label>To <input type="date" value={toDate} onChange={event=>setToDate(event.target.value)}/></label></>}
        {range!=="all"&&<label>View <select value={layout} onChange={event=>setLayout(event.target.value)}><option value="timeline">Timeline</option><option value="calendar">Calendar</option></select></label>}
        {range==="all"&&<label>Status <select value={status} onChange={event=>changeFilter("status",event.target.value)}>
          <option value="all">All statuses</option><option value="active">Active</option><option value="open">Open</option><option value="acknowledged">Acknowledged</option><option value="resolved">Resolved</option>
        </select></label>}
      </div>
      <ErrorNotice error={source.error}/>{source.isPending && <Loading/>}
      {range==="custom"&&!customValid&&<p className="error" role="alert">Choose a valid date range of up to 91 days.</p>}
      {source.data&&(range!=="custom"||customValid)&&<>
        {range!=="all"&&layout==="calendar"
          ? <RiskCalendar start={selectedStart} days={selectedDays} items={items}/>
          : <>{range!=="all"&&<Horizon items={items} days={selectedDays} start={selectedStart} onSelect={finding=>void navigate("/app/findings/"+finding.id)}/>}
              <FindingList items={items} link={finding=>"/app/findings/"+finding.id}/></>}
        {range==="all" && <div className="pagination">
          {cursor && <button className="button secondary" onClick={()=>setCursor("")}>First page</button>}
          {source.data.nextCursor && <button className="button secondary" onClick={()=>setCursor(source.data.nextCursor ?? "")}>Older findings <ArrowRight size={15}/></button>}
        </div>}
      </>}
    </section>
  </>;
}

function RiskCalendar({start,days,items}: {start:number;days:number;items:Finding[]}) {
  const first = start-start%day;
  const columns = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  const dates = Array.from({length:Math.ceil((start+days*day-first)/day)},(_,index)=>first+day*index);
  const buckets=new Map<number,Finding[]>();
  for (const item of items) {
    if (item.event_at===null) continue;
    const date=item.event_at-item.event_at%day;
    buckets.set(date,[...(buckets.get(date)??[]),item]);
  }
  const label=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",timeZone:"UTC"});
  return <div className="risk-calendar" aria-label="Deadline calendar (UTC)">
    <div className="risk-calendar-grid">{columns.map(name=><span key={name}>{name}</span>)}
      {Array.from({length:new Date(first).getUTCDay()},(_,index)=><div key={"pad"+index} aria-hidden="true"/>)}
      {dates.map(date=><div key={date}><time dateTime={new Date(date).toISOString().slice(0,10)}>{label.format(date)}</time>
        {buckets.get(date)?.map(finding=><Link key={finding.id} to={"/app/findings/"+finding.id} title={finding.title} className={finding.severity}>{finding.title}</Link>)}
      </div>)}
    </div>
  </div>;
}

export function Assets() {
  const workspace=useWorkspace();
  const {id,role}=workspace;
  const assets = useData<List<Asset>&{proofAge:number}>(id,"assets",true);
  const registry = useData<List<RegistryEntry>>(id,"api-lifecycle-registry");
  const [form,setForm] = useState(false);
  const [kind,setKind] = useState<Asset["kind"]>("domain");
  const [registryId,setRegistryId]=useState("");
  const [feedback,setFeedback] = useState("");
  const submit = useAction(id,(input:Record<string,unknown>)=>api(endpoint(id,"assets"),{method:"POST",body:JSON.stringify(input)}));
  const scan = useAction(id,(input:{assetId:string;detector?:Detector})=>api<{id:string}>(endpoint(id,"scans"),{method:"POST",headers:{"Idempotency-Key":crypto.randomUUID()},body:JSON.stringify(input)}));
  const changeAsset = useAction(id,({assetId,...configuration}:{assetId:string;criticality?:Asset["criticality"];mitigated?:boolean;expiresOn?:string;resourceGroup?:string|null})=>api(endpoint(id,"assets/"+assetId),{method:"PATCH",body:JSON.stringify(configuration)}));
  const verify = useAction(id,({assetId,mode}:{assetId:string;mode:string})=>api(endpoint(id,`assets/${assetId}/${mode}`),{method:"POST"}));

  function add(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text=(field:string)=>String(data.get(field)??"");
    const optionalNumber=(field:string)=>text(field)===""?undefined:Number(text(field));
    const base={kind,name:text("name")};
    let input: Record<string,unknown>;
    switch (kind) {
      case "domain": input={...base,host:text("host"),expected:text("expected").split(/[ ,]+/).filter(Boolean).map(value=>value.toUpperCase())};break;
      case "software": input={...base,product:text("product"),version:text("version")};break;
      case "dependency": input={...base,ecosystem:text("ecosystem"),package:text("package"),version:text("version"),relationship:text("relationship")||undefined};break;
      case "api": input={...base,host:text("host").trim().toLowerCase(),path:text("path"),expectedStatus:Number(text("expectedStatus")),
        fields:text("fields").split(/[ ,]+/).filter(Boolean).map(value=>{const [name,type]=value.split(":");return {name,type};}),
        sunsetDate:text("sunsetDate")||undefined,source:text("source")||undefined};break;
      case "api_lifecycle": input=registryId?{...base,registryId}:{...base,provider:text("provider"),version:text("version"),
        sunsetDate:text("sunsetDate"),source:text("source"),verifiedOn:text("verifiedOn")};break;
      case "credential": input={...base,label:text("label"),expiresOn:text("expiresOn")};break;
      case "cron": input={...base,expression:text("expression"),timezone:text("timezone"),durationMinutes:Number(text("duration")),allowOverlap:data.has("overlap"),
        maxRuntimeMinutes:optionalNumber("maxRuntimeMinutes"),completionDeadlineMinutes:optionalNumber("completionDeadlineMinutes"),
        minIntervalMinutes:optionalNumber("minIntervalMinutes"),windowDays:optionalNumber("windowDays"),resourceGroup:text("resourceGroup").trim()||undefined};break;
    }
    submit.mutate(input,{onSuccess:()=>{setForm(false);setFeedback("Asset registered.");}});
  }
  return <>
    <Heading title="Assets" description="Register what you need to track, from verified endpoints to credential rotation dates.">
      <button className="button primary" aria-expanded={form} onClick={()=>setForm(!form)}><Plus size={17}/>{form?"Close asset form":"Add asset"}</button>
    </Heading>
    {form && <section className="panel form-panel"><h2>Register an asset</h2>
      <form className="asset-form" onSubmit={add}>
        <label>Asset type<select value={kind} onChange={event=>setKind(event.target.value as Asset["kind"])}><option value="domain">Domain</option><option value="software">Software</option><option value="dependency">Dependency</option><option value="cron">Cron schedule</option><option value="api">API contract</option><option value="api_lifecycle">API lifecycle</option><option value="credential">Credential expiry</option></select></label>
        <label>Asset name<input name="name" placeholder="Checkout service" maxLength={80} required/></label>
        {kind==="domain"&&<><label>Hostname<input name="host" placeholder="checkout.example.com" maxLength={254} required/></label>
          <label>Expected DNS types<input name="expected" placeholder="Optional, e.g. A MX" maxLength={48}/></label></>}
        {kind==="software"&&<><label>Product<select name="product">{products.map(product=><option key={product}>{product}</option>)}</select></label>
          <label>Release version<input name="version" placeholder="3.11" maxLength={19} required/></label></>}
        {kind==="dependency"&&<><label>Ecosystem<select name="ecosystem"><option>npm</option><option value="Go">Go module</option></select></label>
          <label>Package name<input name="package" maxLength={214} required/></label><label>Exact version<input name="version" placeholder="1.2.3" maxLength={96} required/></label>
          <label>Dependency relationship<select name="relationship"><option value="">Unknown</option><option value="direct">Direct</option><option value="transitive">Transitive</option></select></label></>}
        {kind==="cron"&&<><label>Cron expression<input name="expression" placeholder="30 2 * * *" maxLength={120} required/></label>
          <label>IANA timezone<input name="timezone" defaultValue="UTC" maxLength={64} required/></label>
          <label>Expected duration (minutes)<input type="number" name="duration" min="0" max="1440" defaultValue="0" required/></label>
          <label>Resource group<input name="resourceGroup" maxLength={80} placeholder="Optional, e.g. Shared database"/></label>
          <label>Maximum runtime (minutes)<input type="number" name="maxRuntimeMinutes" min="1" max="1440" placeholder="Optional"/></label>
          <label>Completion deadline after start (minutes)<input type="number" name="completionDeadlineMinutes" min="1" max="1440" placeholder="Optional"/></label>
          <label>Minimum time between starts (minutes)<input type="number" name="minIntervalMinutes" min="1" max="1440" placeholder="Optional"/></label>
          <label>Simulation window (days)<input type="number" name="windowDays" min="1" max="90" placeholder="90"/></label>
          <label className="inline-check"><input type="checkbox" name="overlap"/> Allow overlapping runs</label></>}
        {kind==="api"&&<><label>Verified hostname<input name="host" placeholder="api.example.com" maxLength={253} required/></label>
          <label>Read-only path<input name="path" defaultValue="/health" maxLength={200} required/></label>
          <label>Expected HTTP status<input type="number" name="expectedStatus" min="200" max="499" defaultValue="200" required/></label>
          <label>Expected fields<input name="fields" placeholder="Optional, e.g. status:string" maxLength={900}/></label>
          <label>Manual sunset date<input type="date" name="sunsetDate"/></label>
          <label>Sunset documentation<input type="url" name="source" maxLength={240}/></label></>}
        {kind==="api_lifecycle"&&<>
          <label>Published lifecycle<select value={registryId} onChange={event=>setRegistryId(event.target.value)}>
            <option value="">Enter a published date</option>{registry.data?.items.map(item=><option key={item.key} value={item.key}>{item.provider} {item.version}</option>)}
          </select></label>
          <ErrorNotice error={registry.error}/>
          {registryId?registry.data?.items.filter(item=>item.key===registryId).map(item=><p key={item.key}>
            <a className="text-link" href={item.source} target="_blank" rel="noreferrer">Sunset {item.sunsetDate} · verified {item.verifiedOn}</a>
          </p>):<>
            <label>Provider or API<input name="provider" maxLength={80} required/></label>
            <label>API version<input name="version" maxLength={48} required/></label>
            <label>Sunset date<input name="sunsetDate" type="date" required/></label>
            <label>Last verified<input name="verifiedOn" type="date" required/></label>
            <label>Official documentation<input name="source" type="url" maxLength={240} required/></label>
          </>}
        </>}
        {kind==="credential"&&<><label>Credential label<input name="label" maxLength={80} required/></label>
          <label>Rotation deadline<input type="date" name="expiresOn" required/></label><p>Use a label and date. Keep the credential in your secret manager.</p></>}
        <button className="button primary" disabled={submit.isPending}>Register asset</button>
      </form>
      <ErrorNotice error={submit.error}/>
    </section>}
    {role==="owner"&&<CredentialImport key={id} workspace={workspace}/>}
    <ErrorNotice error={assets.error ?? scan.error ?? verify.error ?? changeAsset.error}/>
    {feedback && <div className="feedback" role="status">{feedback} {feedback.startsWith("Scan")&&<Link to="/app/scans">See scan history</Link>}</div>}
    {assets.isPending && <Loading/>}
    {assets.data?.items.length===0&&<section className="panel"><Empty title="No assets yet">Register a domain or software release to run a scan.</Empty></section>}
    <div className="asset-list">
      {assets.data?.items.map(asset=>{
        const verified = asset.kind!=="domain" || (asset.verified_at ?? 0)>Date.now()-(assets.data?.proofAge ?? 30*day);
        const proofExpired = (asset.proof_expires_at ?? 0)<=Date.now();
        return <article className="panel asset" key={asset.id}>
          <div className="asset-top"><span className="asset-icon">{asset.kind==="domain"?<Radio size={20}/>:<Layers3 size={20}/>}</span>
            <span className="list-copy"><strong>{asset.name}</strong><small>{asset.kind==="software"&&asset.product+" "}{asset.target}{asset.expires_on&&" · "+asset.expires_on}{asset.resource_group&&" · "+asset.resource_group}</small></span>
            <Status value={asset.kind!=="domain"?"registered":verified?"verified":"unverified"}/>
            <button disabled={!verified||scan.isPending} className="button secondary" onClick={()=>scan.mutate({assetId:asset.id},{onSuccess:()=>setFeedback("Scan queued. A workspace runner can claim it.")})}><ScanLine size={16}/> Queue scan</button>
            {asset.kind==="domain"&&<button disabled={!verified||scan.isPending} className="button secondary" onClick={()=>scan.mutate({assetId:asset.id,detector:"dns"},{onSuccess:()=>setFeedback("Scan queued. A workspace runner can claim it.")})}>Queue DNS scan</button>}
            <select aria-label={"Criticality for "+asset.name} value={asset.criticality} disabled={changeAsset.isPending} onChange={event=>changeAsset.mutate({assetId:asset.id,criticality:event.target.value as Asset["criticality"]})}>
              <option value="low">Low impact</option><option value="standard">Standard impact</option><option value="critical">Critical impact</option>
            </select>
          </div>
          <details className="asset-proof"><summary>Mitigation settings</summary>
            <label className="asset-mitigation"><input type="checkbox" checked={asset.mitigated===1} disabled={changeAsset.isPending}
              onChange={event=>changeAsset.mutate({assetId:asset.id,mitigated:event.target.checked})}/> A mitigation is in place</label>
            {asset.kind==="credential"&&<form className="asset-form" onSubmit={event=>{event.preventDefault();changeAsset.mutate({
              assetId:asset.id,expiresOn:String(new FormData(event.currentTarget).get("rotation"))
            });}}>
              <label>Updated rotation deadline<input type="date" name="rotation" defaultValue={asset.expires_on??""} required/></label>
              <button className="button secondary" disabled={changeAsset.isPending}>Update deadline</button>
            </form>}
            {asset.kind==="cron"&&<form className="asset-form" key={asset.resource_group??""} onSubmit={event=>{
              event.preventDefault();changeAsset.mutate({assetId:asset.id,resourceGroup:String(new FormData(event.currentTarget).get("resourceGroup")??"").trim()||null});
            }}>
              <label>Update resource group<input name="resourceGroup" maxLength={80} defaultValue={asset.resource_group??""}/></label>
              <button className="button secondary" disabled={changeAsset.isPending}>Save resource group</button>
            </form>}
          </details>
          {asset.kind==="domain" && <details className="asset-proof" open={!verified?true:undefined}>
            <summary>DNS ownership</summary>
            <p>Publish this TXT record before verifying ownership.</p>
            <dl><dt>Record name</dt><dd><code>_aftermath.{asset.target}</code></dd><dt>Record value</dt><dd><code>{asset.proof}</code></dd></dl>
            <div className="actions">
              <button className="button secondary" disabled={verify.isPending} onClick={()=>verify.mutate({assetId:asset.id,mode:"proof"},{onSuccess:()=>setFeedback("New DNS challenge generated.")})}>Generate new challenge</button>
              <button className="button primary" disabled={proofExpired||verify.isPending} onClick={()=>verify.mutate({assetId:asset.id,mode:"verify"},{onSuccess:()=>setFeedback("Domain ownership verified.")})}>Verify DNS</button>
            </div>
          </details>}
        </article>;
      })}
    </div>
  </>;
}

function ScanRows({items}: {items:Scan[]}) {
  if (items.length===0) return <Empty title="No scans yet">A queued scan appears here while it waits for a runner.</Empty>;
  return <ul className="finding-list scan-list">{items.map(scan=><li key={scan.id}><Link to={"/app/scans/"+scan.id}>
    <span className="small-icon"><ScanLine size={16}/></span><span className="list-copy"><strong>{scan.asset_name}</strong><small>{scan.id.slice(0,8)} <span className="list-division">Attempt {scan.attempts}</span></small></span>
    <span className="list-date">{stamp(scan.created_at,true)}</span><Status value={scan.status}/><ArrowUpRight size={15} className="row-arrow"/>
  </Link></li>)}</ul>;
}

export function Scans() {
  const {id} = useWorkspace();
  const [cursor,setCursor] = useState("");
  const scans = useData<List<Scan>>(id,cursor?"scans?cursor="+encodeURIComponent(cursor):"scans",true);
  return <>
    <Heading title="Scans" description="Inspect queued jobs, runner attempts and completed observations."><Link className="button secondary" to="/app/assets">Manage assets <ArrowRight size={15}/></Link></Heading>
    <section className="panel"><ErrorNotice error={scans.error}/>{scans.isPending&&<Loading/>}{scans.data&&<ScanRows items={scans.data.items}/>}
      <div className="pagination">{cursor&&<button className="button secondary" onClick={()=>setCursor("")}>First page</button>}{scans.data?.nextCursor&&<button className="button secondary" onClick={()=>setCursor(scans.data?.nextCursor ?? "")}>Older scans <ArrowRight size={15}/></button>}</div>
    </section>
  </>;
}

export function ScanView() {
  const {id} = useWorkspace();
  const {scanId} = useParams();
  const scan = useData<ScanDetail>(id,"scans/"+scanId,true);
  const cancel = useAction(id,()=>api(endpoint(id,`scans/${scanId}/cancel`),{method:"POST"}));
  return <>
    <Link className="text-link back" to="/app/scans"><ArrowLeft size={15}/> Scans</Link>
    <Heading title="Scan observation" description={scanId ?? ""}/>
    <ErrorNotice error={scan.error ?? cancel.error}/>{scan.isPending&&<Loading/>}
    {scan.data&&<section className="panel form-panel">
      <div className="actions"><Status value={scan.data.status}/>{["QUEUED","RUNNING"].includes(scan.data.status)&&<button className="button secondary" disabled={cancel.isPending} onClick={()=>cancel.mutate(undefined)}>Cancel scan</button>}</div>
      <dl className="detail-grid"><dt>Created</dt><dd>{stamp(scan.data.created_at)}</dd><dt>Finished</dt><dd>{stamp(scan.data.finished_at)}</dd><dt>Attempts</dt><dd>{scan.data.attempts}</dd></dl>
      {scan.data.error&&<div className="error" role="status">{scan.data.error}</div>}
      {scan.data.observation&&<><h2>Evidence</h2><pre>{JSON.stringify(scan.data.observation,null,2)}</pre></>}
    </section>}
  </>;
}

export function FindingView() {
  const {id} = useWorkspace();
  const {findingId} = useParams();
  const detail = useData<FindingDetail>(id,"findings/"+findingId);
  const update = useAction(id,(status:string)=>api(endpoint(id,`findings/${findingId}/status`),{method:"PATCH",body:JSON.stringify({status})}));
  const workflow = useAction(id,(input:object)=>api(endpoint(id,`findings/${findingId}/workflow`),{method:"PATCH",body:JSON.stringify(input)}));
  const session = useQuery({queryKey:sessionKey,queryFn:()=>api<{user:{login:string}|null}>("auth/session")});
  const finding = detail.data;
  return <>
    <Link className="text-link back" to="/app/timeline"><ArrowLeft size={15}/> Timeline</Link>
    <Heading title={finding?.title ?? "Finding"} description={finding?.asset_name ?? "Evidence and remediation"}/>
    <ErrorNotice error={detail.error ?? update.error ?? workflow.error}/>{detail.isPending&&<Loading/>}
    {finding&&<div className="overview-grid">
      <section className="panel form-panel">
        <div className="actions"><Status value={finding.severity}/><Status value={finding.status}/>{finding.disposition&&<Status value={finding.disposition}/>}</div>
        <h2>Potential impact</h2><p>{finding.impact}</p>
        <h2>Recommended remediation</h2><p>{finding.remediation}</p>
        <h2>Supporting evidence</h2><pre>{JSON.stringify(finding.evidence,null,2)}</pre>
        <a className="text-link" href={finding.source} target="_blank" rel="noreferrer">Open evidence source <ArrowUpRight size={15}/></a>
      </section>
      <section className="panel form-panel">
        <h2>Finding status</h2>
        <dl className="detail-grid"><dt>Event</dt><dd>{deadline(finding)}</dd><dt>First detected</dt><dd>{stamp(finding.first_seen_at)}</dd><dt>Last verified</dt><dd>{stamp(finding.last_seen_at)}</dd>
          <dt>Confidence</dt><dd>{finding.confidence}</dd><dt>Category</dt><dd>{finding.category.replaceAll("_"," ")}</dd></dl>
        <div className="actions">{["open","acknowledged","resolved"].filter(status=>status!==finding.status).map(status=>
          <button key={status} className="button secondary" disabled={update.isPending} onClick={()=>update.mutate(status)}>{status==="open"?"Reopen":status==="acknowledged"?"Acknowledge":"Resolve"}</button>)}</div>
        {finding.score!=null&&<><h2>Risk score</h2><p><strong>{finding.score} / 100</strong> · formula v{finding.score_version}</p>
          {finding.score_detail&&<dl className="detail-grid">{Object.entries(finding.score_detail).map(([label,value])=><div key={label} className="risk-factor"><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}</>}
        <details className="asset-proof"><summary>Disposition and assignment</summary>
          {finding.assignee&&<p>Assigned to {finding.assignee}</p>}
          {finding.disposition==="snoozed"&&<p>Snoozed until {stamp(finding.snoozed_until??null)}</p>}
          <div className="actions">
            <button className="button secondary" disabled={workflow.isPending} onClick={()=>workflow.mutate({action:"snoozed",until:new Date(Date.now()+day).toISOString()})}>Snooze for 24 hours</button>
            <button className="button secondary" disabled={workflow.isPending} onClick={()=>workflow.mutate({action:"accepted"})}>Accept risk</button>
            <button className="button secondary" disabled={workflow.isPending} onClick={()=>workflow.mutate({action:"false_positive"})}>Mark false positive</button>
            {finding.disposition&&<button className="button secondary" disabled={workflow.isPending} onClick={()=>workflow.mutate({action:"clear"})}>Clear disposition</button>}
            {session.data?.user&&<button className="button secondary" disabled={workflow.isPending} onClick={()=>workflow.mutate({
              action:"assign",assignee:finding.assignee===session.data?.user?.login?null:session.data?.user?.login
            })}>{finding.assignee===session.data.user.login?"Unassign me":"Assign to me"}</button>}
          </div>
        </details>
        {!!finding.affected.length&&<p><Link className="text-link" to={"/app/graph?asset="+finding.asset_id}>{finding.affected.length} potentially affected assets <ArrowUpRight size={15}/></Link></p>}
        {!!finding.risk_history.length&&<><h2>Risk history</h2><ul className="audit-list">{finding.risk_history.map((entry,index)=><li key={index}><strong>{entry.score} / 100</strong><span>v{entry.score_version} · {stamp(entry.created_at)}</span></li>)}</ul></>}
        <h2>Status history</h2>
        <ul className="audit-list">{finding.history.map((change,index)=><li key={index}><Status value={change.status}/><span>{change.actor} <span className="list-division">{stamp(change.created_at)}</span></span></li>)}</ul>
      </section>
    </div>}
  </>;
}

export function Settings() {
  const workspace=useWorkspace();
  const {id,role} = workspace;
  const runners = useData<List<Runner>>(id,"runners",true);
  const summary = useData<Summary>(id,"dashboard/summary");
  const create = useAction(id,(name:string)=>api<{token:string;expiresAt:number}>(endpoint(id,"runners"),{method:"POST",body:JSON.stringify({name})}));
  const revoke = useAction(id,(runnerId:string)=>api(endpoint(id,"runners/"+runnerId),{method:"DELETE"}));
  return <>
    <Heading title="Settings" description="Manage runners, schedules, repository reviews, and notification channels."/>
    <div className="overview-grid">
      <section className="panel form-panel"><h2>Runner credentials</h2><p>A runner can only claim jobs in this workspace. Credentials expire after 90 days.</p>
        {role==="owner"&&<FormName label="Runner name" button="Create runner token" busy={create.isPending} submit={value=>create.mutate(value)}/>}
        <ErrorNotice error={runners.error??create.error??revoke.error}/>{runners.isPending&&<Loading/>}
        {create.data&&<div className="secret-box"><strong>Copy this token now</strong><p>Aftermath displays it once. It expires {stamp(create.data.expiresAt)}.</p>
          <code>{create.data.token}</code><div className="actions"><CopyConfirm key={create.data.token} value={create.data.token}/><button className="button secondary" onClick={()=>create.reset()}>Hide token</button></div>
          <pre><code>{"# Set AFTERMATH_RUNNER_TOKEN in your environment\naftermath runner start --api "+window.location.origin+" --once"}</code></pre>
        </div>}
        {runners.data?.items.length===0&&<Empty title="No active runners">Create a credential and give it to your Go runner.</Empty>}
        <ul className="runner-list">{runners.data?.items.map(runner=><li key={runner.id}>
          <span className="list-copy"><strong>{runner.name}</strong><small>{runner.last_seen_at?"Last seen "+stamp(runner.last_seen_at):"Waiting for first contact"}</small></span>
          {role==="owner"&&<button className="button secondary" disabled={revoke.isPending} onClick={()=>{if(window.confirm("Revoke this runner credential?"))revoke.mutate(runner.id);}}>Revoke</button>}
        </li>)}</ul>
      </section>
      <section className="panel form-panel"><h2>Scan budgets</h2><p>Daily scan counts reset at 00:00 UTC.</p>
        <ErrorNotice error={summary.error}/>{summary.isPending&&<Loading/>}
        {summary.data&&<dl className="detail-grid"><dt>Scans today</dt><dd>{summary.data.scans_today} / {summary.data.daily_limit}</dd>
          <dt>Pending jobs</dt><dd>{summary.data.pending} / {summary.data.pending_limit}</dd></dl>}
      </section>
    </div>
    <div className="overview-grid"><Retention key={id+"-retention"} workspace={workspace}/><ScheduleGroups key={id+"-groups"} workspace={workspace}/></div>
    <WorkspaceIntegrations workspace={workspace}/>
  </>;
}

function GraphRoute(){return <WorkspaceGraph workspace={useWorkspace()}/>;}

export default function DashboardRoutes({theme,toggleTheme}: {theme:string;toggleTheme:()=>void}) {
  return <Routes>
    <Route element={<Dashboard theme={theme} toggleTheme={toggleTheme}/>}>
      <Route index element={<Overview/>}/>
      <Route path="timeline" element={<Timeline/>}/>
      <Route path="assets" element={<Assets/>}/>
      <Route path="scans" element={<Scans/>}/>
      <Route path="graph" element={<GraphRoute/>}/>
      <Route path="scans/:scanId" element={<ScanView/>}/>
      <Route path="findings/:findingId" element={<FindingView/>}/>
      <Route path="settings" element={<Settings/>}/>
      <Route path="*" element={<Navigate to="/app" replace/>}/>
    </Route>
  </Routes>;
}
