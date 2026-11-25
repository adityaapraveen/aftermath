import {ArrowDown, ArrowRight, Boxes, GitBranch, Link2} from "lucide-react";
import {useState, type FormEvent} from "react";
import {useSearchParams} from "react-router";
import {trace, type Edge} from "../../../packages/contracts/dependency-paths.ts";
import {api,type Workspace} from "./api.ts";
import {Empty,ErrorNotice,Heading,Loading} from "./components.tsx";
import {endpoint,useAction,useData} from "./workspace-data.ts";

type GraphNode={id:string;name:string;kind:string};
type GraphData={nodes:GraphNode[];edges:Edge[]};

export function WorkspaceGraph({workspace:{id,role}}:{workspace:Workspace}){
  const graph=useData<GraphData>(id,"dependency-graph",true);
  const [params,setParams]=useSearchParams();
  const [open,setOpen]=useState(false);
  const add=useAction(id,(input:{assetId:string;dependsOnId:string})=>api(endpoint(id,"dependency-graph/edges"),{method:"POST",body:JSON.stringify(input)}));
  const drop=useAction(id,(edge:Edge)=>api(endpoint(id,`dependency-graph/edges/${edge.asset_id}/${edge.depends_on_id}`),{method:"DELETE"}));
  const nodes=graph.data?.nodes??[];
  const edges=graph.data?.edges??[];
  const chosen=nodes.find(node=>node.id===params.get("asset"))??nodes[0];
  const nodeById=new Map(nodes.map(node=>[node.id,node]));
  const name=(node:string)=>nodeById.get(node)?.name??"Unavailable asset";
  const upstream=chosen?trace(edges,chosen.id,"upstream"):[];
  const downstream=chosen?trace(edges,chosen.id,"downstream"):[];
  const direct=edges.filter(edge=>edge.asset_id===chosen?.id||edge.depends_on_id===chosen?.id);
  function select(asset:string){setParams({asset},{replace:true});}
  function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    add.mutate({assetId:String(data.get("consumer")),dependsOnId:String(data.get("provider"))},{onSuccess:()=>setOpen(false)});
  }

  return <>
    <Heading title="Dependency graph" description="Choose an asset to see what it relies on and which services could be affected by a failure.">
      {role==="owner"&&nodes.length>=2&&<button type="button" className="button primary" aria-expanded={open} onClick={()=>setOpen(!open)}><Link2 size={17}/>{open?"Close form":"Add relationship"}</button>}
    </Heading>
    <ErrorNotice error={graph.error??add.error??drop.error}/>
    {graph.isPending&&<Loading/>}
    {open&&<section className="panel form-panel"><h2>Register a dependency</h2>
      <form onSubmit={create} className="asset-form">
        <label>Consumer<select name="consumer" required defaultValue={chosen?.id}>{nodes.map(node=><option key={node.id} value={node.id}>{node.name}</option>)}</select></label>
        <label>Depends on<select name="provider" required defaultValue=""><option value="">Choose an asset</option>{nodes.map(node=><option key={node.id} value={node.id}>{node.name}</option>)}</select></label>
        <button className="button primary" disabled={add.isPending}>Save relationship</button>
      </form>
    </section>}
    {!chosen&&graph.data&&<section className="panel"><Empty title="No assets in this graph">Register assets before adding dependency relationships.</Empty></section>}
    {chosen&&<section className="panel form-panel">
      <label className="graph-selector"><GitBranch size={17}/> Focus asset <select value={chosen.id} onChange={event=>select(event.target.value)}>{nodes.map(node=><option key={node.id} value={node.id}>{node.name}</option>)}</select></label>
      <div className="graph-map">
        <div><h3>Upstream dependencies</h3>{upstream.length===0&&<p>No upstream relationships.</p>}
          {upstream.map(item=><button type="button" key={item.id} className="graph-node" onClick={()=>select(item.id)}><span>{name(item.id)}</span><small>{item.hops} {item.hops===1?"hop":"hops"}</small></button>)}
        </div>
        <span className="graph-arrow"><ArrowRight size={22}/><ArrowDown size={22}/></span>
        <div className="graph-focus"><Boxes size={25}/><strong>{chosen.name}</strong><span>{chosen.kind}</span></div>
        <span className="graph-arrow"><ArrowRight size={22}/><ArrowDown size={22}/></span>
        <div><h3>Potentially affected</h3>{downstream.length===0&&<p>No downstream relationships.</p>}
          {downstream.map(item=><button type="button" key={item.id} className="graph-node graph-affected" onClick={()=>select(item.id)}><span>{name(item.id)}</span><small>{item.hops} {item.hops===1?"hop":"hops"}</small></button>)}
        </div>
      </div>
      {downstream.length>0&&<><h2>Why each asset is affected</h2><ul className="graph-paths">{downstream.map(item=><li key={item.id}><strong>{name(item.id)}</strong>
        <span>{item.path.map(name).join(" → ")}</span></li>)}</ul></>}
      {direct.length>0&&<><h2>Direct relationships</h2><ul className="runner-list">{direct.map(edge=><li key={edge.asset_id+edge.depends_on_id}>
        <span className="list-copy"><strong>{name(edge.asset_id)} depends on {name(edge.depends_on_id)}</strong></span>
        {role==="owner"&&<button type="button" className="button secondary" disabled={drop.isPending} onClick={()=>drop.mutate(edge)}>Remove relationship</button>}
      </li>)}</ul></>}
    </section>}
  </>;
}
