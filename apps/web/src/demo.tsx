import {Activity,ArrowLeft,Layers3,ScanLine,TriangleAlert} from "lucide-react";
import {useState} from "react";
import {Link} from "react-router";
import {type Finding,day,deadline} from "./api.ts";
import {Brand,Horizon,Status} from "./components.tsx";
import {ContinuousTabs} from "./watermelon/continuous-tabs.tsx";
import {GridlineMetric} from "./watermelon/gridline-metric.tsx";

const ranges=[{id:"7",label:"7d"},{id:"30",label:"30d"},{id:"90",label:"90d"}];

function examples(now:number):Finding[]{
  const common={status:"open",confidence:"high",first_seen_at:now-day,last_seen_at:now} as const;
  return [
    {...common,id:"checkout-tls",asset_id:"checkout",asset_name:"Checkout edge",detector:"tls",severity:"critical",score:68,
      category:"potential_failure",event_at:now+18*60*60_000,title:"TLS certificate expires soon",impact:"Checkout clients could reject the endpoint once its current certificate expires.",
      source:"https://www.rfc-editor.org/rfc/rfc5280",remediation:"Verify automated renewal and confirm the replacement certificate from a public client."},
    {...common,id:"events-sunset",asset_id:"events",asset_name:"Events API v1",detector:"api",severity:"medium",score:58,
      category:"scheduled_event",event_at:now+14*day,title:"API sunset is scheduled",impact:"The event producer and reconciliation worker depend on this API version.",
      source:"https://www.rfc-editor.org/rfc/rfc8594",remediation:"Move consumers to the supported API version and replay a known event through staging."},
    {...common,id:"worker-schedule",asset_id:"rollup",asset_name:"Daily rollup",detector:"cron",severity:"medium",score:42,
      category:"potential_failure",event_at:now+39*day,title:"Scheduled local time occurs twice",impact:"The next clock transition can repeat the configured wall time.",
      source:"https://www.iana.org/time-zones",remediation:"Verify the scheduler’s DST behavior and make the rollup idempotent."},
  ];
}

export default function Demo(){
  const [now]=useState(Date.now);
  const [days,setDays]=useState(30);
  const [active,setActive]=useState("checkout-tls");
  const items=examples(now);
  const visible=items.filter(item=>(item.event_at??0)<=now+day*days);
  const selected=items.find(item=>item.id===active)??items[0];

  return <main className="wrap demo-workspace">
    <header className="demo-workspace-header"><Brand/><Link className="text-link" to="/"><ArrowLeft size={16}/> Home</Link></header>
    <div className="page-heading"><div><span className="demo-label">Synthetic workspace</span><h1>Infrastructure overview</h1>
      <p>Explore a sample workspace without connecting services or scanning any targets.</p></div>
      <Link className="button primary" to="/app">Use my workspace</Link></div>
    <div className="overview-bento">
      <div className="overview-metrics">
        <GridlineMetric title="Critical upcoming" value={1} detail="Next 30 days" to="/demo#demo-timeline" icon={TriangleAlert} emphasis/>
        <GridlineMetric title="Sample assets" value={4} detail="Across three scanner types" to="/demo#demo-coverage" icon={Layers3}/>
        <GridlineMetric title="Active findings" value={items.length} detail="Sample observations" to="/demo#demo-timeline" icon={Activity}/>
        <GridlineMetric title="Completed scans" value={3} detail="Simulated scan history" to="/demo#demo-scans" icon={ScanLine}/>
      </div>
      <section className="panel full-timeline" id="demo-timeline">
        <div className="section-top"><div><h2>Failure timeline</h2><p>{visible.length} upcoming {visible.length===1?"deadline":"deadlines"}</p></div>
          <ContinuousTabs label="Sample timeline period" tabs={ranges} activeId={String(days)} onChange={value=>setDays(Number(value))}/>
        </div>
        <Horizon items={visible} days={days} start={now} onSelect={finding=>setActive(finding.id)}/>
        <ul className="demo-list demo-workspace-findings">{visible.map(item=><li key={item.id}><button type="button" onClick={()=>setActive(item.id)}
          aria-pressed={selected.id===item.id} className={selected.id===item.id?"selected":""}>
          <span className={"indicator "+item.severity}><i/></span><span className="list-copy"><strong>{item.title}</strong><small>{item.asset_name}</small></span>
          <span className="list-date">{deadline(item,true)}</span><Status value={item.severity}/>
        </button></li>)}</ul>
      </section>
      <section className="panel scanner-coverage form-panel" id="demo-coverage"><h2>{selected.title}</h2>
        <p>{selected.asset_name} · {deadline(selected)}</p><Status value={selected.severity}/>
        <h3>Potential impact</h3><p>{selected.impact}</p><h3>Remediation</h3><p>{selected.remediation}</p>
        <a className="text-link" href={selected.source} target="_blank" rel="noreferrer">Evidence reference</a>
      </section>
      <section className="panel recent form-panel" id="demo-scans"><h2>Sample scans</h2><ul className="runner-list">
        {items.map(item=><li key={item.id}><span className="list-copy"><strong>{item.asset_name}</strong><small>{item.detector}</small></span><Status value="COMPLETED"/></li>)}
      </ul></section>
      <section className="panel distribution form-panel"><h2>Risk by severity</h2>
        <ul className="runner-list">{(["critical","medium"] as const).map(severity=><li key={severity}><Status value={severity}/><strong>{items.filter(item=>item.severity===severity).length}</strong></li>)}</ul>
      </section>
    </div>
  </main>;
}
