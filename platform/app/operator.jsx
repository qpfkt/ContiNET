"use client"
import {Invites} from "./invites"
import {useEffect,useState} from "react"
import {Button} from "../components/button"
import {api,formData,usd,date,gb,Copy} from "./common"
function Form({fields,send,title}){
 return <form onSubmit={e=>{e.preventDefault();const f=e.currentTarget,d=formData(f);for(const field of fields)if(field[2]==="number")d[field[0]]=Number(d[field[0]]);if("gb" in d){d.bytes=Math.round(d.gb*2**30);delete d.gb}send(d,f)}}>
 {fields.map(([name,caption,type="text",value,optional])=><label key={name}>{caption}<input type={type} required={!optional} autoComplete={type==="password"?"new-password":"off"} name={name} defaultValue={value} {...name==="gb"?{min:0,max:Number.MAX_SAFE_INTEGER/2**30,step:"any"}:{}}/></label>)}
 <Button type="submit" variant="default">{title}</Button></form>
}
const qty=(name,title,n)=>[name,title,"number",n]
const allowance=(bytes,shared=false)=>qty("gb",(shared?"Monthly data":"Data per term")+" (GB, 0 = unlimited)",(bytes??0)/2**30)
const bits=v=>v>=1e9?(v/1e9).toFixed(2)+" Gbit/s":(v/1e6).toFixed(1)+" Mbit/s"
function Telegram({settings,update}){
 const {enabled,configured,lastSent,lastFailure}=settings
 return <section><h2>Telegram alerts · {enabled&&configured?"On":"Off"}</h2>
 <p>Get server and node outages and recoveries, 90% and full quota warnings, and reminders three days before expiry and at expiry. Messages use short IDs only.</p>
 {!configured&&<p>Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID as Worker secrets. The bot needs permission to post in that chat.</p>}
 {lastSent&&<p>Last sent {date(lastSent)}</p>}
 {lastFailure>lastSent&&<p className="health-bad">Delivery failed {date(lastFailure)}. Check the bot and chat settings.</p>}
 <Button disabled={!enabled&&!configured} onClick={()=>update("telegram",{enabled:!enabled})}>{enabled?"Disable":"Enable"} Telegram alerts</Button></section>
}
function flag(cc){
 return /^[A-Z]{2}$/.test(cc)?String.fromCodePoint(...[...cc].map(c=>127397+c.charCodeAt(0))):""
}
function Enrollment({servers,update}){
 const [adding,toggle]=useState(!servers.length),[ticket,setTicket]=useState(null)
 const online=ticket&&servers.some(s=>s.id===ticket.id&&s.online)
 useEffect(()=>{
  if(!ticket)return
  if(online){setTicket(null);toggle(false);return}
  const timer=setTimeout(()=>setTicket(null),15*60*1000)
  return ()=>clearTimeout(timer)
 },[ticket,online])
 return <div className="fleet-enroll">
 <div className="row"><h2 className="grow">Servers · {servers.filter(s=>s.online).length} of {servers.length} online</h2>
 <Button variant={adding?"outline":"default"} aria-expanded={adding} onClick={()=>toggle(!adding)}>{adding?"Close":"+ Add server"}</Button></div>
 {adding&&<section>
 {!ticket?<><h2>Connect a VPN server</h2>
 <p>Choose a name for this dashboard. You’ll get a private code to enter on the new server.</p>
 <form onSubmit={e=>{
  e.preventDefault()
  const name=formData(e.currentTarget).name.trim()
  if(name)update("servers",{name},r=>setTicket({...r,name}))
 }}>
 <label>Server name<input required maxLength={48} name="name" autoComplete="off" placeholder="Tokyo" /></label>
 <Button type="submit" variant="default">Create one-time code</Button></form></>:
 <><h2>Connect {ticket.name}</h2>
 <p>1. On your new server, run this in the folder containing the ContiNET installer.</p>
 <div className="fleet-copy"><code>sudo env CONTINET_CONTROL={window.location.origin} sh setup.sh</code><Copy value={"sudo env CONTINET_CONTROL="+window.location.origin+" sh setup.sh"}/></div>
 <p>2. Enter this private code at the hidden prompt within 15 minutes.</p>
 <div className="fleet-copy"><code>{ticket.invite}</code><Copy value={ticket.invite}/></div>
 <Button onClick={()=>{setTicket(null);toggle(false)}}>Dismiss code</Button></>}
 </section>}
 </div>
}

function LocationForm({node,nodes,command}){
 const [sending,setSending]=useState(false),[error,showError]=useState("")
 const proxy=!node?.direct&&node?.kind!=="wireguard"
 async function save(e){
  e.preventDefault()
  if(sending)return
  const form=e.currentTarget,values=formData(form),name=values.name.trim()
  if(name&&nodes.some(n=>n!==node&&n.name===name))return showError("A location already has that name on this server.")
  const body={name}
  if(proxy){
   body.limit=Number(values.limit||0)
   body.proxy=values.proxy.trim()
   if(!body.proxy&&!node)return showError("Paste your SOCKS5 proxy to add a location.")
  }
  showError("")
  setSending(true)
  try{
   const result=await command(node?"nodes/"+node.name:"nodes",body)
   if(result?.ok){
    if(!node)form.reset()
    else if(proxy)form.elements.proxy.value=""
   }
  }finally{setSending(false)}
 }
 return <div className="fleet-location-form">
 <form onSubmit={save} onInput={()=>showError("")}>
 <label>Name<input name="name" autoComplete="off" maxLength={24}
  defaultValue={node?.auto?"":node?.name||""} placeholder={node?.auto?node.name:(node?.base||"Automatic")}
  pattern="[A-Za-z0-9][A-Za-z0-9 \-]{0,23}" title="Start with a letter or number. Use letters, numbers, spaces or hyphens, up to 24 characters. Leave blank for automatic naming."/></label>
 {proxy&&<><label className="fleet-proxy">{node?"Replacement proxy":"SOCKS5 proxy"}<input name="proxy" type="password" required={!node} autoComplete="new-password" placeholder={node?"Leave blank to keep current proxy":"host:port:user:pass"}/></label>
 <label className="fleet-limit">Thread limit<input type="number" name="limit" min="0" max="100000" defaultValue={node?.limit||""} placeholder="Unlimited"/></label></>}
 <Button type="submit" variant="default" disabled={sending}>{sending?"Sending…":node?"Save location":"Add country"}</Button>
 </form>
 {error&&<p role="alert">{error}</p>}
 <p>{node?"Clear the name to restore automatic naming.":"Leave the name blank to use the exit country. Paste host:port:user:pass or user:pass@host:port."}</p>
 </div>
}

function NordLocations({nord,command}){
 const [editing,edit]=useState(false)
 const places=nord.places||[]
 const selected=places.filter(p=>p.pending??!!p.node)
 const changing=places.some(p=>p.pending!==undefined)
 function activate(active){
  if(!active&&selected.length&&!confirm("Turn off NordVPN? This removes "+selected.map(p=>p.node||p.label).join(", ")+" from all links on this server."))return
  edit(false)
  return command("nord",{active})
 }
 return <div className="nord-card">
 <label className="nord-switch">
  <span><strong>NordVPN SOCKS5</strong>
  <small>{nord.switching?"Updating…":nord.active?(nord.credentials?selected.length+" of "+places.length+" locations selected":"Service credentials required"):"Off"}</small></span>
  <input type="checkbox" role="switch" aria-label="Activate NordVPN proxies" checked={!!nord.active}
   disabled={nord.switching||nord.saving||changing} onChange={e=>activate(e.target.checked)}/>
 </label>
 {nord.active&&(nord.saving?<p role="status">Checking service credentials…</p>:
 !nord.credentials||editing?<fieldset disabled={nord.switching}>
  <p>Use the service credentials from your Nord Account for manual setup.</p>
  <Form fields={[["user","Service username"],["pass","Service password","password"]]} title="Save credentials"
   send={async b=>{if((await command("nord/login",{user:b.user.trim(),pass:b.pass.trim()}))?.ok)edit(false)}}/>
  {editing&&<Button onClick={()=>edit(false)}>Cancel</Button>}
 </fieldset>:<>
 <div className="nord-grid">
 {places.map(p=><label key={p.id} className="nord-switch">
  <span><span aria-hidden="true">{p.flag} </span>{p.label}
  <small>{p.pending!==undefined?(p.pending?"Adding…":"Removing…"):p.node||"Off"}</small></span>
  <input type="checkbox" role="switch" aria-label={p.label} checked={p.pending??!!p.node}
   disabled={nord.switching||p.pending!==undefined}
   onChange={e=>command("nord/places/"+p.id,{on:e.target.checked})}/>
 </label>)}
 </div>
 <div className="row"><p className="grow">New locations appear in links with automatic updates.</p>
 <Button disabled={changing||nord.switching} onClick={()=>edit(true)}>Change credentials</Button></div>
 </>)}
 </div>
}

function Server({s,update}){
 const [drag,dragging]=useState(null),[over,highlight]=useState(null)
 const clearDrag=()=>{dragging(null);highlight(null)}
 const command=(path,body={},method="POST")=>update("servers/"+s.id+"/command",{path,body,method})
 const nodes=s.report?.nodes||[],health=new Map((s.report?.health||[]).map(x=>[x.name,x]))
 const move=(i,offset)=>{
  const names=nodes.map(n=>n.name)
  const [name]=names.splice(i,1)
  names.splice(i+offset,0,name)
  return command("nodes-order",{names})
 }
 const drop=(e,i)=>{
  const from=nodes.findIndex(n=>n.name===drag)
  clearDrag()
  if(from<0||from===i)return
  e.preventDefault()
  move(from,i-from)
 }
 const speed=s.report?.speed
 const speedText=n=>{
  const r=speed?.results?.find(x=>x.name===n.name),busy=!!speed?.running&&speed.job?.node===n.name
  const numbers=r&&(r.down||r.up)?`Speed: ↓ ${bits(r.down)} ↑ ${bits(r.up)}${r.latency?` · ${r.latency} ms`:""}`:""
  const said=r?numbers?`${numbers}${r.problem?` · ${r.problem}`:""} · ${date(r.at)}`:`Speed test didn't work: ${r.problem||"no result"}`:"No speed test yet"
  return <p className={r&&!numbers?"health-bad":undefined}>{said}{busy?" · testing…":""}</p>
 }
 return <section className="fleet-server">
 <div className="fleet-top"><h2>{s.name}</h2><span className={s.online?"health-good":"health-bad"}>{s.online?"Online":"Offline"}</span>
 <span className="fleet-count">{nodes.length} {nodes.length===1?"location":"locations"} · Last report {date(s.seen)}</span></div>
 {s.pendingCommands>0?<p role="status">{s.pendingCommands} pending · Waiting for server confirmation. Changes usually sync in seconds.</p>
 :s.lastCommand==="failed"?<p role="alert">The server could not apply the last change. Check the location name and try again.</p>
 :s.lastCommand==="done"?<p className="health-good">Last change confirmed by the server.</p>:null}
 {nodes.length>0&&<p className="fleet-hint">Drag a location or use Move up and Move down inside Edit. Automatic names follow this order, such as USA-1 and USA-2.</p>}
 <div className="fleet-list">
 {nodes.map((n,i)=>{
 const node=health.get(n.name),h=node?.samples?.at(-1),busy=!!speed?.running&&speed.job?.node===n.name
 const kind=n.direct?"Direct":n.kind==="wireguard"?"WireGuard":s.report?.nord?.places?.some(p=>p.node===n.name)?"NordVPN":"SOCKS5"
 return <details key={n.name} className="fleet-location" data-dragging={drag===n.name} data-drop={over===i&&drag!==n.name}
 onDragOver={e=>{if(drag!==null){e.preventDefault();e.dataTransfer.dropEffect="move";highlight(i)}}}
 onDrop={e=>drop(e,i)} onDragEnd={clearDrag}>
 <summary>
 <span className="fleet-grip" aria-hidden="true" draggable={nodes.length>1} title="Drag to reorder"
 onDragStart={e=>{e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",n.name);dragging(n.name)}}>⠿</span>
 <span className="fleet-title"><strong>{flag(n.cc)} {n.name}</strong><small>{kind}{n.auto===false?" · Custom name":""}</small></span>
 <span className="fleet-load">{n.live?.open??"—"}{n.limit?" / "+n.limit:""} open</span>
 <span className={!h?"fleet-unknown":h[1]===1?"health-good":"health-bad"}>{!h?"Checking":h[1]!==1?"Unreachable":h[2]?h[2]+" ms":"Healthy"}</span>
 <span className="fleet-edit">Edit</span>
 </summary>
 <div className="fleet-fields">
 <div className="row">
 <Button disabled={!i} onClick={()=>move(i,-1)}>Move up</Button>
 <Button disabled={i===nodes.length-1} onClick={()=>move(i,1)}>Move down</Button>
 <p>{h?"Checked "+date(h[0]):"No health sample yet"}{node?.ref&&` · Node ${node.ref}`}</p>
 </div>
 {speedText(n)}
 <LocationForm node={n} command={command} nodes={nodes}/>
 <div className="row mt-3"><Button onClick={()=>command("nodes/"+n.name+"/test")}>Test</Button>
 <Button disabled={busy} title="Download, then upload, through this country for a few seconds each (up to about 35 MB of its data)" onClick={()=>command("speed",{node:n.name})}>{busy?"Testing…":"Speed test"}</Button>
 {!n.direct&&<Button variant="destructive" onClick={()=>confirm("Remove this country?")&&command("nodes/"+n.name,{},"DELETE")}>Remove</Button>}</div></div></details>})}
 </div>
 {s.online&&<div className="fleet-add">
 <h3>Add a SOCKS5 location</h3>
 <LocationForm command={command} nodes={nodes}/>
 </div>}
 {s.online&&s.report?.nord&&<NordLocations nord={s.report.nord} command={command}/>}
 <div className="fleet-tools">
 <details><summary>Server details</summary><p>{s.id} · Revision {s.applied} / {s.revision}</p></details></div></section>
}
function LinkList({me,update,uid=null}){
 const list=me.links.filter(l=>l.uid===uid)
 if(!list.length)return <p>{uid?"No subscription links for this customer.":"No shared links yet."}</p>
 return <>{list.map(l=>{
 const save=b=>update("links/"+l.id,b)
 return <section key={l.id}><h2>{l.name}</h2><p>{me.telegram?.enabled&&`Link ${l.id.slice(0,12)} · `}{l.enabled?"Enabled":"Disabled"} · {gb(l.used)} used{l.live.length>0&&" · "+l.live.join(", ")}</p><Copy value={l.url}/>
 <Form title="Save limits" fields={[["name","Name","text",l.name],qty("devices","Devices",l.devices),allowance(l.bytes,!l.uid),...(l.uid?[]:[qty("day","Reset day",l.reset_day)])]} send={b=>save({...b,enabled:!!l.enabled})}/>
 {me.servers.map(s=><details key={s.id}><summary>{s.name}</summary><form onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget);save({action:"assign",server:s.id,nodes:data.getAll("node"),auto:data.has("auto")})}}>{(s.report?.nodes||[]).map(n=><label key={n.name}><input type="checkbox" name="node" value={n.name} defaultChecked={l.assignments?.find(a=>a.server===s.id)?.nodes?.includes(n.name)}/> {n.name}</label>)}<label><input type="checkbox" name="auto" defaultChecked={!!l.assignments?.find(a=>a.server===s.id)?.auto}/> Auto-add new countries</label><Button type="submit">Set countries</Button></form></details>)}
 <div className="row mt-4"><Button onClick={()=>save({name:l.name,bytes:l.bytes,devices:l.devices,day:l.reset_day,enabled:!l.enabled})}>{l.enabled?"Disable":"Enable"}</Button>{["rotate","reset-usage","delete"].map(action=><Button key={action} onClick={()=>confirm(action+" "+l.name+"?")&&save({action})}>{action}</Button>)}</div></section>})}</>
}

function CustomerLinks({user,update}){
 const [expanded,toggle]=useState(false),[data,set]=useState(null),[failed,fail]=useState(false),[retry,reload]=useState(0)
 useEffect(()=>{
  if(!expanded)return
  let current=true
  fail(false)
  api("me?view=Links&customer="+encodeURIComponent(user.id)).then(result=>{
   if(current)set(result)
  }).catch(()=>{if(current)fail(true)})
  return ()=>{current=false}
 },[expanded,user,retry])
 return <details onToggle={e=>{toggle(e.currentTarget.open);if(!e.currentTarget.open)set(null)}}>
  <summary>Subscription links</summary>
  {expanded&&(failed?<p role="alert">Could not load links. <Button onClick={()=>reload(n=>n+1)}>Retry</Button></p>
  :!data?<p role="status">Loading subscription links…</p>:<>
   <LinkList me={data} update={update} uid={user.id}/>
   <Form fields={[["name","Link name"]]} title="Create customer link" send={(b,f)=>update("links",{...b,uid:user.id},()=>f.reset())}/>
  </>)}
 </details>
}

export function Operator({me,tab,update}){
 if(tab==="Invites")return <Invites/>
 if(tab==="Servers")return <>
 <Enrollment servers={me.servers} update={update}/>
 {me.servers.map(s=><Server key={s.id} s={s} update={update}/>)}
 {me.role==="owner"&&me.telegram&&<Telegram settings={me.telegram} update={update}/>}
 </>
 if(tab==="Links")return <><section><h2>Shared links</h2>
 <p>Manage customer subscriptions under Customers.</p>
 <Form fields={[["name","Link name"]]} title="Create shared link" send={b=>update("links",b)}/></section>
 <LinkList me={me} update={update}/></>
 if(tab==="Plans")return <section><h2>Manage plans</h2>{[{},...me.plans].map(p=><article key={p.id||"new"}><Form title={p.id?"Save":"Create plan"} fields={[["title","Plan title","text",p.title],qty("cents","USD cents",p.cents),qty("days","Days",p.days),allowance(p.bytes),qty("devices","Devices",p.devices)]} send={b=>update("plans",{...b,id:p.id,active:p.active!==0})}/>{p.id&&<Button className="mt-2" onClick={()=>update("plans",{...p,active:!p.active})}>{p.active?"Retire":"Activate"}</Button>}</article>)}</section>
 if(tab==="Payments")return <>{me.role==="owner"&&<section><h2>Receiving addresses</h2><p>Public addresses only. Never enter a seed phrase or private key. Pause checkout before changes. Open quotes on that network must settle or expire. After rotation, the watcher checks the old address for 24 hours while payments are enabled.</p>
 {["TRON","LTC","SOL"].map(network=>{
 const current=me.wallets?.find(w=>w.network===network)?.address
 return <details key={network}><summary>{{TRON:"TRON · USDT",LTC:"Litecoin",SOL:"Solana · SOL, USDT, USDC"}[network]}</summary><p>{current||"No address saved"}</p>
 <Form title="Save address" fields={[["address","Receiving address"],["confirm","Confirm address"]]} send={(b,f)=>{if(confirm("Save the "+network+" receiving address? Verify ownership before continuing."))update("wallets",{...b,network},()=>f.reset())}}/></details>
 })}</section>}<section><h2>Unmatched payments</h2>{me.unmatched.map(t=><article key={t.id}><p>{t.tx} · {date(t.observed)} · {t.address} · {t.units} base units · {t.coin} · Claimant {t.claimed_by||"None"}</p><Form fields={[["uid","Verified customer ID"],qty("cents","Credit in USD cents")]} title="Assign" send={b=>confirm("Credit this verified transfer?")&&update("assign",{...b,id:t.id})}/></article>)}</section><section><h2>Invoices</h2>{me.invoices.map(i=><article key={i.id}>{usd(i.cents)} · {i.coin} · {i.paid?"Paid":i.expires<=Date.now()/1000?"Expired":i.review_only?"Manual review":"Pending"}<p>{i.id} · {i.uid} · {date(i.created)}</p></article>)}</section></>
 if(tab==="Audit")return <section><h2>Recent changes</h2>{me.audit.map(a=><article key={a.id}>{a.action} · {a.target}<p>{a.actor} · {date(a.at)}</p></article>)}</section>
 return <>{me.role==="owner"&&<section><details><summary>Add staff member</summary><Form title="Create staff member" fields={[["username","Username"],["role","Role (admin or support)"],["password","Temporary password","password"],["secret","32-character Base32 authenticator secret","password"]]} send={b=>update("staff",b)}/></details></section>}
 {me.users.filter(u=>u.role==="customer").map(u=>{
 const send=(action,value)=>update("users/"+u.id,{action,value})
 return <section key={u.id}><h2>{u.username} · {usd(u.balance)}</h2><p>{u.id} · Expires {date(u.expires)}</p>
 {me.role!=="support"&&<CustomerLinks user={u} update={update}/>}
 <details><summary>Manage account</summary>
 <Form fields={[["value","New password","password"]]} title="Reset password" send={b=>confirm("Have you verified account ownership?")&&send("password",b.value)}/>
 {me.role!=="support"&&<>
 <Form fields={[["value","New username"]]} title="Rename" send={b=>send("username",b.value)}/>
 <form onSubmit={e=>{e.preventDefault();const b=formData(e.currentTarget);update("grant",{uid:u.id,plan:b.plan,expires:Date.parse(b.expires)/1000})}}><label>Plan<select required name="plan">{me.plans.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></label><label>Expires<input required name="expires" type="datetime-local"/></label><Button type="submit">Set plan</Button></form>
 {me.role==="owner"&&<Form fields={[qty("cents","Signed adjustment in cents"),["reason","Reason"]]} title="Adjust balance" send={b=>confirm("Adjust balance by "+usd(b.cents)+"?")&&update("adjust",{...b,uid:u.id})}/>}
 <div className="row mt-4"><Button onClick={()=>send("suspend",!u.suspended)}>{u.suspended?"Restore":"Suspend"}</Button><Button variant="destructive" onClick={()=>confirm("Revoke links and anonymize this account?")&&send("delete")}>Delete</Button></div></>}</details></section>
 })}</>
}
