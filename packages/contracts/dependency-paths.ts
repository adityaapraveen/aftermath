export type Edge={asset_id:string;depends_on_id:string};

export function trace(edges: Edge[],seed:string,direction:"upstream"|"downstream") {
  const neighbors=new Map<string,string[]>();
  for(const edge of edges){
    const from=direction==="upstream"?edge.asset_id:edge.depends_on_id;
    const to=direction==="upstream"?edge.depends_on_id:edge.asset_id;
    const row=neighbors.get(from);
    if (row) row.push(to);
    else neighbors.set(from,[to]);
  }
  const visited=new Map<string,string[]>([[seed,[seed]]]);
  const queue=[seed];
  for(let cursor=0;cursor<queue.length;cursor++){
    const item=queue[cursor];
    const path=visited.get(item)!;
    for(const next of neighbors.get(item)??[]){
      if(visited.has(next))continue;
      visited.set(next,[...path,next]);
      queue.push(next);
    }
  }
  visited.delete(seed);
  return [...visited].map(([id,path])=>({id,path,hops:path.length-1}));
}
