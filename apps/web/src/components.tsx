import {AnimatePresence} from "motion/react";
import * as m from "motion/react-m";
import {useReducedMotion} from "./reduced-motion.ts";
import {useId, useState, type FormEvent, type ReactNode} from "react";
import {Activity, ArrowDownRight, ArrowRight, ArrowUpRight, CalendarDays, CircleAlert, Fingerprint, Layers3, Moon, Radar, Sun, Terminal} from "lucide-react";
import {Link} from "react-router";
import {detectorNames, type Detector} from "../../../packages/contracts/detectors.ts";
import {ContinuousTabs} from "./watermelon/continuous-tabs.tsx";
import {type Finding, type Severity, day, deadline} from "./api.ts";

export const grades: Severity[] = ["critical","high","medium","low"];

export function Brand() {
  return <Link to="/" className="brand"><span className="brand-mark"><Activity size={19} strokeWidth={2.2}/></span><span>aftermath<span className="brand-dot">.</span></span></Link>;
}

export function Status({value}: {value: string}) {
  return <span className={"status status-" + value.toLowerCase()}><i/>{value.replaceAll("_"," ").toLowerCase()}</span>;
}

export function Empty({title, children}: {title: string; children: ReactNode}) {
  return <div className="empty"><span className="empty-icon"><Radar size={21}/></span><strong>{title}</strong><div>{children}</div></div>;
}

export function ErrorNotice({error}: {error: unknown}) {
  if (!error) return null;
  return <div className="error" role="alert"><CircleAlert size={17}/>{error instanceof Error ? error.message : "The request could not be completed."}</div>;
}

export function Loading() {
  return <div className="loading" role="status"><span/> Loading workspace data…</div>;
}

export function Heading({title,description,children}: {title:string; description:string;children?:ReactNode}) {
  return <div className="page-heading">
    <div><h1>{title}</h1><p>{description}</p></div>
    {children}
  </div>;
}

export function FormName({label, button, busy, submit}: {label:string; button:string; busy:boolean; submit:(name:string) => void}) {
  const id = useId();
  const [value,setValue] = useState("");
  function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (value.trim()) submit(value.trim());
  }
  return <form className="form-row" onSubmit={handle}>
    <label htmlFor={id}>{label}</label><input id={id} value={value} onChange={event=>setValue(event.target.value)} required maxLength={80}/>
    <button className="button primary" disabled={busy}>{button}</button>
  </form>;
}

export function FindingList({items,link}: {items: Finding[]; link: (finding: Finding) => string}) {
  if (items.length === 0) return <Empty title="No findings here">Findings appear after a runner verifies an asset.</Empty>;
  return <ul className="finding-list">
    {items.map(finding => <li key={finding.id}>
      <Link to={link(finding)}>
        <span className={"indicator " + finding.severity}><i/></span>
        <span className="list-copy"><strong>{finding.title}</strong><small>{finding.asset_name} <span className="list-division">{detectorNames[finding.detector as Detector] ?? finding.detector}</span></small></span>
        <span className="list-date">{deadline(finding,true)}</span>{finding.score!=null&&<span className="finding-score" aria-label={"Risk score "+finding.score}>{finding.score}</span>}<Status value={finding.severity}/>
        <ArrowUpRight size={15} className="row-arrow"/>
      </Link>
    </li>)}
  </ul>;
}

export function Horizon({items,days,start,onSelect}: {items:Finding[]; days:number; start:number; onSelect:(finding:Finding)=>void}) {
  const reduceMotion = useReducedMotion();
  const finish = start+days*day;
  const events = items.filter(finding=>finding.event_at!==null && finding.event_at>=start && finding.event_at<=finish)
    .sort((a,b)=>(a.event_at ?? 0)-(b.event_at ?? 0));
  const lastPositions = [-100,-100,-100];
  const markers = events.slice(0,24).map(finding=>{
    const offset = ((finding.event_at ?? start)-start)/(finish-start)*100;
    const freeLane = lastPositions.findIndex(previous=>offset-previous>=7);
    const lane = freeLane === -1 ? lastPositions.indexOf(Math.min(...lastPositions)) : freeLane;
    lastPositions[lane] = offset;
    return {finding,offset,lane};
  });
  return <div className="horizon-block">
    <div className="horizon" aria-label="Dated risk markers">
      <div className="horizon-line"/>
      {Array.from({length:7},(_,index)=><div className="tick" key={index} style={{left:`${index/6*100}%`}}><span>{index===0?"Today":`+${Math.round(days*index/6)}d`}</span></div>)}
      <AnimatePresence initial={false}>{markers.map(({finding,offset,lane})=><m.button key={finding.id}
        type="button" layout={reduceMotion?false:"position"} initial={reduceMotion?false:{opacity:0}} animate={{opacity:1}} exit={{opacity:0}}
        transition={{duration:reduceMotion?0:.19,layout:{type:"spring",stiffness:450,damping:38}}}
        className={`horizon-marker ${finding.severity} ${finding.category}`}
        aria-label={finding.title + ", " + deadline(finding,true)}
        title={finding.title + " (" + deadline(finding,true) + ")"}
        style={{left:`${offset}%`,bottom:`${31+lane*16}px`}}
        onClick={()=>onSelect(finding)}><i/><span className="marker-connector" style={{height:`${16+lane*16}px`}}/></m.button>)}</AnimatePresence>
    </div>
    {markers.length>0 && <div className="horizon-legend"><span><i/>Potential failure</span><span><i/>Scheduled event</span></div>}
  </div>;
}

const demoNow = Date.now();
const demoRanges = [{id:"7",label:"7d"},{id:"30",label:"30d"}];
const demo = [
  {id:"tls",title:"TLS certificate expires soon",asset_name:"checkout.example",detector:"tls",category:"potential_failure",severity:"high",event_at:demoNow+6*day,
   impact:"Clients may reject the current certificate after expiry unless renewal succeeds."},
  {id:"api",title:"Security support ends soon",asset_name:"Node.js 22",detector:"lifecycle",category:"scheduled_event",severity:"medium",event_at:demoNow+17*day,
   impact:"Upstream security fixes end for this release. Schedule an upgrade to a maintained release."},
  {id:"ops",title:"Active support ends soon",asset_name:"Platform runtime",detector:"lifecycle",category:"scheduled_event",severity:"low",event_at:demoNow+26*day,
   impact:"The release will receive fewer upstream fixes after active maintenance ends."},
] as Finding[];

export function Landing({theme, toggleTheme}: {theme:string;toggleTheme:()=>void}) {
  const [days,setDays] = useState(30);
  const [active,setActive] = useState(demo[0]);
  const reduceMotion = useReducedMotion();
  const visible = demo.filter(finding=>finding.event_at!==null && finding.event_at<=demoNow+days*day);
  return <main className="landing">
    <header className="landing-nav">
      <Brand/>
      <nav aria-label="Main navigation"><a href="#how-it-works">How it works</a><a href="#install">CLI</a></nav>
      <div className="header-actions">
        <button className="button icon secondary" onClick={toggleTheme} aria-label={theme==="dark"?"Switch to light theme":"Switch to dark theme"}>{theme==="dark"?<Sun size={16}/>:<Moon size={16}/>}</button>
        <Link className="button secondary" to="/app">Dashboard</Link>
      </div>
    </header>
    <section className="hero wrap">
      <div className="hero-copy">
        <h1>Know what<br/>breaks next.</h1>
        <p>See certificate expirations and software support deadlines before they become your next production surprise.</p>
        <div className="hero-actions">
          <Link className="button primary" to="/app">Open dashboard <ArrowRight size={17}/></Link>
          <a className="button secondary" href="#interactive-demo">Explore the demo <ArrowDownRight size={15}/></a>
        </div>
      </div>
      <section className="demo-panel panel" id="interactive-demo" aria-labelledby="demo-title">
        <div className="demo-bar"><span><CalendarDays size={16}/> Failure timeline</span><span className="demo-label">Synthetic data</span></div>
        <div className="demo-inner">
          <div className="section-top"><div><h2 id="demo-title">Upcoming deadlines</h2></div>
          <ContinuousTabs label="Demo time range" tabs={demoRanges} activeId={String(days)} onChange={value=>{
            setDays(Number(value));
            if (value==="7") setActive(demo[0]);
          }}/></div>
          <Horizon items={visible} days={days} start={demoNow} onSelect={setActive}/>
          <ul className="demo-list">
            {visible.map(finding=><li key={finding.id}><button type="button" aria-pressed={active.id===finding.id} className={active.id===finding.id?"selected":""} onClick={()=>setActive(finding)}>
              <span className={"indicator "+finding.severity}><i/></span><span className="list-copy"><strong>{finding.title}</strong><small>{finding.asset_name}</small></span><span className="list-date">{deadline(finding,true)}</span>{finding.score!=null&&<span className="finding-score" aria-label={"Risk score "+finding.score}>{finding.score}</span>}<Status value={finding.severity}/>
            </button></li>)}
          </ul>
          <div className="demo-evidence"><Fingerprint size={15}/><m.div key={active.id}
            initial={reduceMotion?false:{opacity:0,y:3}} animate={{opacity:1,y:0}} transition={{duration:reduceMotion?0:.17}}>
            <strong>Potential impact</strong><p>{active.impact}</p></m.div></div>
          <Link className="text-link demo-workspace-link" to="/demo">Open the sample dashboard <ArrowUpRight size={15}/></Link>
        </div>
      </section>
    </section>
    <section className="wrap landing-features" id="how-it-works">
      <h2>From scan to evidence.</h2>
      <div className="feature-grid">
        <article><Radar size={23}/><h3>Inspect your endpoints</h3><p>The native Go runner inspects TLS on verified domains and matches software releases against published support policies.</p></article>
        <article><CalendarDays size={23}/><h3>See what comes due</h3><p>Sort deadlines by date and severity. Open any finding to see its source, impact and remediation.</p></article>
        <article><Layers3 size={23}/><h3>Run it on your terms</h3><p>Sign in with GitHub. Host the dashboard on Cloudflare and run the scanner locally, in CI or in a container.</p></article>
      </div>
    </section>
    <section className="wrap install" id="install"><div><h2>Scan from your terminal.</h2>
      <p>Build the Go CLI from the source checkout to inspect a public hostname.</p></div><pre><Terminal size={17}/><code>{"cd engine\ngo build -o aftermath ./cmd/aftermath\n./aftermath scan tls --domain example.com"}</code></pre>
    </section>
    <footer className="wrap landing-footer"><Brand/><span>TLS evidence and published support dates.</span><a href="https://github.com/adityaapraveen/aftermath">Source on GitHub <ArrowUpRight size={14}/></a></footer>
  </main>;
}
