import {useMutation, useQuery, useQueryClient} from "@tanstack/react-query";
import {Activity, ArrowLeft, ArrowRight, ArrowUpRight, CalendarDays, ExternalLink, Layers3, LogIn, LogOut, Moon, Plus, Radio, ScanLine, Settings2, Sun} from "lucide-react";
import {useState, type FormEvent} from "react";
import {Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useOutletContext, useParams} from "react-router";
import {products} from "../../../packages/contracts/products.ts";
import {type Asset, type Finding, type FindingDetail, type List, type Runner, type Scan, type ScanDetail, type Summary, type Workspace, api, day, deadline, stamp} from "./api.ts";
import {Brand, CopyButton, Empty, ErrorNotice, FindingList, FormName, Heading, Horizon, Loading, Status, grades} from "./components.tsx";

const queryDelay = 15_000;
const sessionKey = ["session"];
const workspaceKey = ["workspaces"];

function endpoint(workspace: string, path: string) {
  return "workspaces/" + workspace + "/" + path;
}

function useData<T>(workspace: string, path: string, live = false) {
  return useQuery({queryKey:[workspace,path],queryFn:()=>api<T>(endpoint(workspace,path)),refetchInterval:live?queryDelay:false});
}

function useAction<T, V>(workspace: string, mutationFn: (value: V) => Promise<T>) {
  const cache = useQueryClient();
  return useMutation({mutationFn,onSuccess:()=>cache.invalidateQueries({queryKey:[workspace]})});
}

function useWorkspace() {
  return useOutletContext<Workspace>();
}

const routes = [
  {to:"/app", label:"Overview", icon:Activity, end:true},
  {to:"/app/timeline", label:"Timeline", icon:CalendarDays, end:false},
  {to:"/app/assets", label:"Assets", icon:Layers3, end:false},
  {to:"/app/scans", label:"Scans", icon:ScanLine, end:false},
  {to:"/app/settings", label:"Settings", icon:Settings2, end:false},
];

export function Dashboard({theme,toggleTheme}: {theme:string;toggleTheme:()=>void}) {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const session = useQuery({queryKey:sessionKey,queryFn:()=>api<{user:{id:string;login:string}|null}>("auth/session")});
  const list = useQuery({queryKey:workspaceKey,queryFn:()=>api<List<Workspace>>("workspaces"),enabled:!!session.data?.user});
  const [active,setActive] = useState<string|null>(null);
  const [creating,setCreating] = useState(false);
  const workspace = list.data?.items.find(item=>item.id===active) ?? list.data?.items[0];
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

  return <div className="workspace-shell">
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
        {routes.map(({to,label,icon:Icon,end})=><NavLink key={to} to={to} end={end}><Icon size={18}/>{label}</NavLink>)}
      </nav>}
      <div className="sidebar-footer"><span className="avatar">{session.data.user.login.slice(0,2).toUpperCase()}</span>
        <span className="account-name">{session.data.user.login}</span>
        <button className="button icon plain" type="button" aria-label="Sign out" disabled={logout.isPending} onClick={()=>logout.mutate()}><LogOut size={16}/></button></div>
    </aside>
    <div className="workspace-body">
      <header className="app-topbar"><span>{workspace?.name ?? "Aftermath"} <i>/</i> {routes.findLast(item=>location.pathname.startsWith(item.to))?.label ?? "Overview"}</span>
        <button className="button icon secondary" onClick={toggleTheme} aria-label={modeLabel}>{theme==="dark"?<Sun size={17}/>:<Moon size={17}/>}</button></header>
      <main className="workspace-content" id="main-content">
        <ErrorNotice error={list.error ?? logout.error}/>
        {list.isPending && <Loading/>}
        {(creating || (list.isSuccess && !workspace)) && <section className="panel form-panel new-workspace">
          <h2>Create a workspace</h2><p>Workspaces scope assets, scans, findings and runner credentials.</p>
          <FormName label="Workspace name" button="Create workspace" busy={create.isPending} submit={value=>create.mutate(value)}/>
          <ErrorNotice error={create.error}/>
        </section>}
        {workspace && <Outlet context={workspace}/>}
      </main>
    </div>
  </div>;
}

export function Overview() {
  const {id} = useWorkspace();
  const navigate = useNavigate();
  const summary = useData<Summary>(id,"dashboard/summary",true);
  const timeline = useData<List<Finding>>(id,"timeline",true);
  const scans = useData<List<Scan>>(id,"scans",true);
  const stats = [
    {label:"Monitored assets",value:summary.data?.assets,detail:`${summary.data?.verified_domains ?? 0} verified domains`},
    {label:"Active findings",value:summary.data?.active_findings,detail:"Open or acknowledged"},
    {label:"Critical upcoming",value:summary.data?.critical_upcoming,detail:"Next 30 days"},
    {label:"Pending scans",value:summary.data?.pending,detail:"Queued or running"},
  ];
  return <>
    <Heading title="Infrastructure overview" description="Track verified deadlines, open findings and scanner activity.">
      <Link className="button primary" to="/app/assets"><Plus size={17}/> Add asset</Link>
    </Heading>
    <ErrorNotice error={summary.error}/>
    <div className="stat-grid panel">
      {stats.map(({label,value,detail})=><article className="stat" key={label}>
        <div>{label}</div><strong>{value ?? "—"}</strong><small>{value===undefined?"Waiting for data":detail}</small>
      </article>)}
    </div>
    <div className="overview-grid">
      <section className="panel full-timeline">
        <div className="section-top"><div><h2>Failure timeline</h2><p>Upcoming deadlines in the next 30 days</p></div>
          <Link className="text-link" to="/app/timeline">View timeline <ArrowUpRight size={15}/></Link></div>
        <ErrorNotice error={timeline.error}/>
        {timeline.isPending && <Loading/>}
        {timeline.data && <><Horizon items={timeline.data.items} days={30} start={Date.now()} onSelect={finding=>void navigate("/app/findings/"+finding.id)}/>
        <FindingList items={timeline.data.items.slice(0,5)} link={finding=>"/app/findings/"+finding.id}/></>}
      </section>
      <section className="panel distribution"><div className="section-top"><div><h2>Risk distribution</h2><p>Current findings by severity</p></div></div>
        {summary.isPending && <Loading/>}
        {summary.data && <>
          <div className="risk-bars">{grades.map(severity=>{
            const count = summary.data?.severity.find(value=>value.severity===severity)?.count ?? 0;
            const total = summary.data?.active_findings ?? 0;
            return <div key={severity}><Status value={severity}/><span className="risk-track"><i className={severity} style={{width:`${total?100*count/total:0}%`}}/></span><strong>{count}</strong></div>;
          })}</div>
          <div className="verify-meta"><Activity size={15}/><span>Last successful scan</span><strong>{stamp(summary.data.last_verified)}</strong></div>
          <div className="verify-meta"><Layers3 size={15}/><span>Software assets</span><strong>{summary.data.software_assets}</strong></div>
        </>}
      </section>
    </div>
    <section className="panel recent"><div className="section-top"><div><h2>Recent scans</h2><p>Runner jobs and verification outcomes</p></div><Link className="text-link" to="/app/scans">View scans <ArrowUpRight size={15}/></Link></div>
      <ErrorNotice error={scans.error}/>{scans.isPending && <Loading/>}
      {scans.data && <ScanRows items={scans.data.items.slice(0,5)}/>}
    </section>
  </>;
}

export function Timeline() {
  const {id} = useWorkspace();
  const [days,setDays] = useState(30);
  const [severity,setSeverity] = useState("all");
  const [detector,setDetector] = useState("all");
  const [state,setState] = useState("upcoming");
  const [anchor] = useState(Date.now);
  const [cursor,setCursor] = useState("");
  const navigate = useNavigate();
  const upcoming = `timeline?from=${anchor}&to=${anchor+days*day}`;
  const findings = cursor ? "findings?cursor="+encodeURIComponent(cursor) : "findings";
  const source = useData<List<Finding>>(id,state==="upcoming"?upcoming:findings,true);
  const items = source.data?.items.filter(item=>(severity==="all"||item.severity===severity)&&(detector==="all"||item.detector===detector)) ?? [];
  return <>
    <Heading title="Failure timeline" description="See scheduled support changes and potential certificate failures with evidence for each finding."/>
    <section className="panel">
      <div className="section-top"><div><h2>{state==="upcoming"?"Upcoming deadlines":"Finding history"}</h2><p>{state==="upcoming"?"Dated findings within the selected window.":"Includes current, undated and resolved findings."}</p></div>
        <div className="segments" aria-label="Timeline period">
          {[7,30,90].map(value=><button key={value} type="button" aria-pressed={days===value && state==="upcoming"} onClick={()=>{setState("upcoming");setDays(value);}}>{value}d</button>)}
          <button aria-pressed={state==="all"} onClick={()=>{setState("all");setCursor("");}}>All findings</button>
        </div>
      </div>
      <div className="filters">
        <label>Severity <select value={severity} onChange={event=>setSeverity(event.target.value)}><option value="all">All severities</option>{grades.map(grade=><option key={grade}>{grade}</option>)}</select></label>
        <label>Scanner <select value={detector} onChange={event=>setDetector(event.target.value)}><option value="all">All scanners</option><option value="tls">TLS</option><option value="lifecycle">Lifecycle</option></select></label>
      </div>
      <ErrorNotice error={source.error}/>{source.isPending && <Loading/>}
      {source.data && <>
        {state==="upcoming" && <Horizon items={items} days={days} start={anchor} onSelect={finding=>void navigate("/app/findings/"+finding.id)}/>}
        <FindingList items={items} link={finding=>"/app/findings/"+finding.id}/>
        {state==="all" && <div className="pagination">
          {cursor && <button className="button secondary" onClick={()=>setCursor("")}>First page</button>}
          {source.data.nextCursor && <button className="button secondary" onClick={()=>setCursor(source.data.nextCursor ?? "")}>Older findings <ArrowRight size={15}/></button>}
        </div>}
      </>}
    </section>
  </>;
}

export function Assets() {
  const {id} = useWorkspace();
  const assets = useData<List<Asset>&{proofAge:number}>(id,"assets",true);
  const [form,setForm] = useState(false);
  const [kind,setKind] = useState<Asset["kind"]>("domain");
  const [feedback,setFeedback] = useState("");
  const submit = useAction(id,(input:Record<string,string|undefined>)=>api(endpoint(id,"assets"),{method:"POST",body:JSON.stringify(input)}));
  const scan = useAction(id,(assetId:string)=>api<{id:string}>(endpoint(id,"scans"),{method:"POST",headers:{"Idempotency-Key":crypto.randomUUID()},body:JSON.stringify({assetId})}));
  const verify = useAction(id,({assetId,mode}:{assetId:string;mode:string})=>api(endpoint(id,`assets/${assetId}/${mode}`),{method:"POST"}));

  function add(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const input = kind==="domain"
      ? {kind,name:String(data.get("name")),host:String(data.get("host"))}
      : {kind,name:String(data.get("name")),product:String(data.get("product")),version:String(data.get("version"))};
    submit.mutate(input,{onSuccess:()=>{setForm(false);setFeedback("Asset registered.");}});
  }
  return <>
    <Heading title="Assets" description="Register public domains you control and software releases you depend on.">
      <button className="button primary" aria-expanded={form} onClick={()=>setForm(!form)}><Plus size={17}/>{form?"Close asset form":"Add asset"}</button>
    </Heading>
    {form && <section className="panel form-panel"><h2>Register an asset</h2>
      <form className="asset-form" onSubmit={add}>
        <label>Asset type<select value={kind} onChange={event=>setKind(event.target.value as Asset["kind"])}><option value="domain">Domain</option><option value="software">Software</option></select></label>
        <label>Asset name<input name="name" placeholder="Checkout service" maxLength={80} required/></label>
        {kind==="domain"
          ? <label>Hostname<input name="host" placeholder="checkout.example.com" maxLength={254} required/></label>
          : <><label>Product<select name="product">{products.map(product=><option key={product}>{product}</option>)}</select></label>
          <label>Release version<input name="version" placeholder="3.11" maxLength={19} required/></label></>}
        <button className="button primary" disabled={submit.isPending}>Register asset</button>
      </form>
      <ErrorNotice error={submit.error}/>
    </section>}
    <ErrorNotice error={assets.error ?? scan.error ?? verify.error}/>
    {feedback && <div className="feedback" role="status">{feedback} {feedback.startsWith("Scan")&&<Link to="/app/scans">See scan history</Link>}</div>}
    {assets.isPending && <Loading/>}
    {assets.data?.items.length===0&&<section className="panel"><Empty title="No assets yet">Register a domain or software release to run a scan.</Empty></section>}
    <div className="asset-list">
      {assets.data?.items.map(asset=>{
        const verified = asset.kind==="software" || (asset.verified_at ?? 0)>Date.now()-(assets.data?.proofAge ?? 30*day);
        const proofExpired = (asset.proof_expires_at ?? 0)<=Date.now();
        return <article className="panel asset" key={asset.id}>
          <div className="asset-top"><span className="asset-icon">{asset.kind==="domain"?<Radio size={20}/>:<Layers3 size={20}/>}</span>
            <span className="list-copy"><strong>{asset.name}</strong><small>{asset.product && asset.product+" "}{asset.target}</small></span>
            <Status value={asset.kind==="software"?"registered":verified?"verified":"unverified"}/>
            <button disabled={!verified||scan.isPending} className="button secondary" onClick={()=>scan.mutate(asset.id,{onSuccess:()=>setFeedback("Scan queued. A workspace runner can claim it.")})}><ScanLine size={16}/> Queue scan</button>
          </div>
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
  const finding = detail.data;
  return <>
    <Link className="text-link back" to="/app/timeline"><ArrowLeft size={15}/> Timeline</Link>
    <Heading title={finding?.title ?? "Finding"} description={finding?.asset_name ?? "Evidence and remediation"}/>
    <ErrorNotice error={detail.error ?? update.error}/>{detail.isPending&&<Loading/>}
    {finding&&<div className="overview-grid">
      <section className="panel form-panel">
        <div className="actions"><Status value={finding.severity}/><Status value={finding.status}/></div>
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
        <h2>Status history</h2>
        <ul className="audit-list">{finding.history.map((change,index)=><li key={index}><Status value={change.status}/><span>{change.actor} <span className="list-division">{stamp(change.created_at)}</span></span></li>)}</ul>
      </section>
    </div>}
  </>;
}

export function Settings() {
  const {id,role} = useWorkspace();
  const runners = useData<List<Runner>>(id,"runners",true);
  const summary = useData<Summary>(id,"dashboard/summary");
  const create = useAction(id,(name:string)=>api<{token:string;expiresAt:number}>(endpoint(id,"runners"),{method:"POST",body:JSON.stringify({name})}));
  const revoke = useAction(id,(runnerId:string)=>api(endpoint(id,"runners/"+runnerId),{method:"DELETE"}));
  return <>
    <Heading title="Settings" description="Manage scoped runner credentials and review scan budgets."/>
    <div className="overview-grid">
      <section className="panel form-panel"><h2>Runner credentials</h2><p>A runner can only claim jobs in this workspace. Credentials expire after 90 days.</p>
        {role==="owner"&&<FormName label="Runner name" button="Create runner token" busy={create.isPending} submit={value=>create.mutate(value)}/>}
        <ErrorNotice error={runners.error??create.error??revoke.error}/>{runners.isPending&&<Loading/>}
        {create.data&&<div className="secret-box"><strong>Copy this token now</strong><p>Aftermath displays it once. It expires {stamp(create.data.expiresAt)}.</p>
          <code>{create.data.token}</code><div className="actions"><CopyButton value={create.data.token}/><button className="button secondary" onClick={()=>create.reset()}>Hide token</button></div>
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
          <dt>Pending jobs</dt><dd>{summary.data.pending} / {summary.data.pending_limit}</dd><dt>Terminal job retention</dt><dd>30 days</dd></dl>}
      </section>
    </div>
  </>;
}

export function NotFound() { return <Navigate to="/app" replace/>; }
