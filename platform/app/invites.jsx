"use client"
import {useEffect,useState} from "react"
import {api,Copy,date} from "./common"
import {Button} from "../components/button"
export function Invites(){
 const [info,set]=useState(null),[issued,show]=useState(null),[busy,lock]=useState(false),[error,tell]=useState("")
 async function reload(path,body){
 lock(true);tell("")
 try{
 if(path){const result=await api(path,body);if(result.code)show(result)}
 set(await api("invites"))
 }catch(e){tell(e.message)}finally{lock(false)}
 }
 useEffect(()=>{reload()},[])
 return <fieldset disabled={busy}>
 {error&&<aside role="alert">{error}</aside>}
 {info&&<>
 <section><div className="row"><div className="grow"><span className="eyebrow">Registration</span><h2>{info.publicSignup?"Open to everyone":"Invite only"}</h2><p>{info.publicSignup?"Anyone can create an account after verification.":"New customers need an unused invite code. Existing users can sign in as usual."}</p></div>
 <label className="row"><input type="checkbox" role="switch" checked={info.publicSignup} onChange={e=>{const enabled=e.target.checked;if(!enabled||confirm("Allow anyone to create a customer account?"))reload("registration",{publicSignup:enabled})}}/> Public signups</label></div></section>
 <section><h2>Create a single-use invite</h2><form onSubmit={e=>{e.preventDefault();reload("invites",{days:Number(new FormData(e.currentTarget).get("days"))})}}><label>Expires after<select name="days" defaultValue="7"><option value="1">24 hours</option><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option></select></label>
 <Button variant="default" type="submit">Generate invite</Button></form>
 {issued&&<div className="message"><p>Copy this code now. It won’t be shown again.</p><code>{issued.code}</code><div className="row mt-2"><Copy value={issued.code}/><Button onClick={()=>show(null)}>Dismiss</Button></div></div>}</section>
 <section><h2>Recent invites</h2>{!info.codes.length&&<p>No codes issued yet.</p>}
 {info.codes.map(r=>{
 const status=r.used_at?"Redeemed":r.revoked?"Revoked":r.expires<=Date.now()/1000?"Expired":"Available"
 return <article className="row" key={r.id}><div className="grow"><span className="badge">{status}</span> {r.redeemed_by||"Invite "+r.id.slice(0,8)}<p>Issued by {r.issued_by} · {date(r.created)} · {r.used_at?"Used "+date(r.used_at):"Expires "+date(r.expires)}</p></div>
 {status==="Available"&&<Button variant="destructive" onClick={()=>{if(confirm("Revoke this invite?")){if(issued?.id===r.id)show(null);reload("invites/"+r.id+"/revoke",{})}}}>Revoke</Button>}</article>
 })}</section></>}
 </fieldset>
}
