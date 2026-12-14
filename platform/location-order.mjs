// Mirror State.auto_names. Keep the old labels until older agents send base names.
export function projectLocations(report,{method,path,body}){
 if(!report||method!=="POST")return report
 const nord=report.nord
 if(nord&&path==="nord")return {...report,nord:{...nord,active:body.active,switching:true}}
 if(nord&&path==="nord/login")return {...report,nord:{...nord,saving:true}}
 if(nord&&path.startsWith("nord/places/")){
  const places=nord.places.map(p=>path==="nord/places/"+p.id?{...p,pending:body.on}:p)
  return {...report,nord:{...nord,places}}
 }
 const previous=report.nodes
 let ordered=previous
 if(path==="nodes-order"&&Array.isArray(body.names)){
  const byName=new Map(previous.map(n=>[n.name,n]))
  if(body.names.length!==previous.length||new Set(body.names).size!==previous.length||!body.names.every(n=>byName.has(n)))return report
  ordered=body.names.map(n=>byName.get(n))
 }else if(!/^nodes\/[^/]+$/.test(path)||typeof body.name!=="string")return report
 const nodes=ordered.map(n=>{
  if(path!=="nodes/"+n.name)return n
  const name=body.name.trim()
  if(name===n.name||previous.some(other=>other.name===name))return n
  return {...n,auto:!name,name:name||n.name}
 })
 const taken=new Set(),counts=new Map(),next=new Map()
 for(const n of nodes){
  if(n.auto&&n.base)counts.set(n.base,(counts.get(n.base)||0)+1)
  else taken.add(n.name)
 }
 const rename=new Map()
 const result=nodes.map((n,i)=>{
  let name=n.name
  if(n.auto&&n.base){
   name=n.base
   if(counts.get(name)>1||taken.has(name)){
    let k=next.get(name)||1
    while(taken.has(name+"-"+k))k++
    next.set(name,k+1)
    name+="-"+k
   }
  }
  rename.set(ordered[i].name,name)
  return name===n.name?n:{...n,name}
 })
 const remap=items=>items?.map(x=>({...x,name:rename.get(x.name)||x.name}))
 return {...report,nodes:result,health:remap(report.health),
  ...(report.speed&&{speed:{...report.speed,results:remap(report.speed.results)}}),
  ...(report.nord&&{nord:{...report.nord,places:report.nord.places?.map(p=>({...p,node:rename.get(p.node)||p.node}))}})}
}
