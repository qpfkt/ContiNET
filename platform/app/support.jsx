"use client"
import {useState,useEffect} from "react"
import {Button} from "../components/button"
import {api,usd,date,formData} from "./common"
export function Support({staff,run,topup,onClear}){
 const [list,set]=useState([]),[item,view]=useState(null),[create,edit]=useState(topup!=null),[offset,page]=useState(0)
 async function reload(id,start=offset){
 const [rows,thread]=await Promise.all([api("tickets?offset="+start),id?api("tickets/"+id):null])
 set(rows);showError(false);view(thread);page(start)
 }
 const [error,showError]=useState(false)
 useEffect(()=>{
  let active=true
  const poll=async()=>{
   if(document.hidden)return
   try{const rows=await api("tickets?offset="+offset);if(active){set(rows);showError(false)}}
   catch{if(active)showError(true)}
  }
  poll()
  const timer=setInterval(poll,30000)
  return()=>{active=false;clearInterval(timer)}
 },[offset])
 async function send(b){
 const result=await api("tickets"+(item?"/"+item.id:""),b)
 edit(false);onClear();await reload(result.id,0)
 }
 return <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
 <section><div className="row"><h2 className="grow">{staff?"Support inbox":"My tickets"}</h2><Button onClick={()=>run(()=>reload(item?.id))}>Refresh</Button></div>
 {!staff&&<Button className="my-4" variant="default" onClick={()=>{view(null);onClear();edit(true)}}>New ticket</Button>}
 {list.map(t=><button type="button" className={"ticket "+(t.id===item?.id?"selected":"")} key={t.id} onClick={()=>run(async()=>{edit(false);onClear();await reload(t.id)})}><span className="badge">{t.status}</span> {t.subject}<p>{staff?t.username+" · ":""}{t.category} · {date(t.updated)}</p></button>)}
 {error?<p role="alert">Could not refresh tickets.</p>:!list.length&&<p>No tickets here yet.</p>}
 <div className="row">{offset>0&&<Button onClick={()=>page(offset-50)}>Previous</Button>}{list.length===50&&<Button onClick={()=>page(offset+50)}>Next</Button>}</div></section>
 {create&&!staff?<section><h2>{topup!=null?"Pay with another method":"Contact support"}</h2>
 {topup!=null&&<p>Requested top-up of {usd(topup)}. Tell us which payment method you would like to use. Your balance changes only after payment is verified.</p>}
 <form className="stack" onSubmit={e=>{e.preventDefault();const d=formData(e.currentTarget);run(()=>send({...d,...(topup!=null?{category:"payment",cents:topup}:{})}))}}>
 {topup==null&&<label>Category<select name="category"><option value="technical">Technical issue</option><option value="account">Account</option><option value="payment">Payment</option><option value="other">Other</option></select></label>}
 <label>Subject<input name="subject" required maxLength={100} defaultValue={topup!=null?"Alternative payment · "+usd(topup):""}/></label>
 <label>Message<textarea name="body" rows={6} required maxLength={4000}/></label><p>Never include passwords, recovery codes, card details, wallet keys or subscription URLs.</p>
 <Button type="submit" variant="default">Send ticket</Button></form></section>:
 item?<section><h2>{item.subject}</h2><p>{item.category} · {item.status} {item.cents?usd(item.cents):""}</p>
 {item.messages.map((m,i)=><div className="message" key={i}><p>{m.role==="customer"?"Customer":"Support"} · {date(m.at)}</p><div className="whitespace-pre-wrap">{m.body}</div></div>)}
 {item.status!=="closed"&&<form key={item.id} className="stack" onSubmit={e=>{e.preventDefault();const f=e.currentTarget,d=formData(f);run(async()=>{await send({action:"reply",body:d.body});f.reset()})}}><label>Reply<textarea required name="body" maxLength={4000} rows={4}/></label><Button variant="default" type="submit">Send reply</Button></form>}
 <Button className="mt-4" onClick={()=>run(()=>send({action:item.status==="closed"?"reopen":"close"}))}>{item.status==="closed"?"Reopen ticket":"Close ticket"}</Button></section>:
 <section><h2>Conversations</h2><p>Select a ticket to read or reply.</p></section>}
 </div>
}
