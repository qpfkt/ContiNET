"use client"
import {useEffect,useRef,useState} from "react"
import {Button} from "../components/button"
import {projectLocations} from "../location-order.mjs"
import {api,formData,Copy,Plans} from "./common"
import {Support} from "./support"
import {Wallet,Overview} from "./customer"
import {Bootstrap} from "./bootstrap"
import {Landing,World} from "./landing"
import {Operator} from "./operator"
function Challenge({siteKey}){
 const ref=useRef(null)
 useEffect(()=>{
 if(!siteKey)return
 let id,active=true
 const render=()=>{if(active&&ref.current&&window.turnstile)id=window.turnstile.render(ref.current,{sitekey:siteKey,size:"flexible"})}
 let script=document.querySelector("script[data-turnstile]")
 if(!script){
 script=document.createElement("script");script.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";script.dataset.turnstile="true";document.head.appendChild(script)
 }
 if(window.turnstile)render();else script.addEventListener("load",render)
 return()=>{active=false;script.removeEventListener("load",render);if(id!=null)window.turnstile?.remove(id)}
 },[siteKey])
 return <div ref={ref}/>
}
function Login({staff,config,submit}){
 const [mode,set]=useState("login"),[attempt,retry]=useState(0)
 useEffect(()=>{if(!staff&&location.hash==="#signup")set("signup")},[])
 const names={login:"Sign in",signup:"Create account",recover:"Reset password"}
 const [show,reveal]=useState(false)
 return <div className="gateway"><div className="gateway-art"><World/><h2>{staff?"Network operations":"Your connection, anywhere."}</h2><p>{staff?"Servers, subscriptions and support.":"One account for your devices and subscription."}</p></div>
 <section className="auth-card"><span className="eyebrow">{staff?"Staff access":"Customer portal"}</span><h1>{mode==="login"?"Welcome back":mode==="signup"?"Create your account":"Reset your password"}</h1>
 <p>{staff?"Use your staff credentials and authenticator.":mode==="login"?"Sign in to manage your subscription.":mode==="signup"?(config.publicSignup?"Choose a username and password.":"Registration is by invitation only. Enter the code you received."):"Enter your saved recovery code and choose a new password."}</p>
 <form key={mode} className="stack" onSubmit={async e=>{e.preventDefault();const d=formData(e.currentTarget);d.challenge=d["cf-turnstile-response"];delete d["cf-turnstile-response"];await submit(mode,d);retry(a=>a+1)}}>
 {mode==="signup"&&!config.publicSignup&&<label>Invite code<input name="invite" placeholder="Enter your single-use code" autoComplete="off" maxLength={64} required/></label>}
 <label>Username<input placeholder="Your username" name="username" required autoComplete="username" minLength={3} maxLength={32} pattern="[a-zA-Z0-9_\-]+"/></label>
 {mode==="recover"&&<label>Recovery code<input name="code" type="password" autoComplete="off" required/></label>}
 <label>{mode==="recover"?"New password":"Password"}<span className="secret-field"><input name="password" type={show?"text":"password"} placeholder={mode==="login"?"Your password":"At least 12 characters"} autoComplete={mode==="login"?"current-password":"new-password"} minLength={12} maxLength={256} required/><button type="button" onClick={()=>reveal(!show)}>{show?"Hide":"Show"}</button></span></label>
 {mode==="signup"&&<p>No email required. You’ll receive a recovery code after signup.</p>}
 {staff&&<label>Authenticator code<input name="otp" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" required/></label>}
 <Challenge key={attempt} siteKey={config.siteKey}/>
 {!config.siteKey&&<p>Sign-in is unavailable while verification is being configured.</p>}
 <Button disabled={!config.siteKey} variant="default" type="submit">{names[mode]}</Button></form>
 {!staff&&<div className="switch-auth">{mode==="login"?<><button type="button" onClick={()=>set("recover")}>Forgot password?</button><p>New to ContiNET? <button type="button" onClick={()=>set("signup")}>Create an account</button></p></>:<p>Already have an account? <button type="button" onClick={()=>set("login")}>Sign in</button></p>}</div>}</section></div>
}
function Recovery({code,done}){
 const [saved,set]=useState(false)
 return <section className="mx-auto mt-12 max-w-lg"><h1>Save your recovery code</h1><p>This is the only time you’ll see it. Keep it somewhere separate from your password.</p>
 <div className="message font-mono">{code}</div><div className="row"><Copy value={code}/><a download="ContiNET-recovery.txt" href={"data:text/plain;charset=utf-8,"+encodeURIComponent(code)}>Download</a></div>
 <label className="block my-5"><input type="checkbox" checked={saved} onChange={e=>set(e.target.checked)}/> I’ve saved it</label><Button disabled={!saved} variant="default" onClick={done}>Continue</Button></section>
}
export default function Portal({site}){
 const [access,authorize]=useState("")
 const staff=site==="operator",home=site==="public"
 const [me,set]=useState(),[config,configure]=useState(),[dark,theme]=useState(true),[code,save]=useState(""),[tab,select]=useState(staff?"Support":"Overview"),[message,tell]=useState(""),[busy,lock]=useState(false),[amount,topup]=useState(null)
 const sessionRequest=useRef(0),configRequest=useRef(0),[sessionLoading,loadingSession]=useState(!home),[configError,setConfigError]=useState(false)
 const current=useRef(tab),writes=useRef(Promise.resolve()),queued=useRef(0),generation=useRef(0)
 const [loaded,mark]=useState({}),[syncError,syncFailed]=useState(false)
 const endpoint=view=>"me?view="+encodeURIComponent(view)
 function clearSession(){
  sessionRequest.current++;generation.current++
  current.current=staff?"Support":"Overview"
  select(current.current);mark({});set(null);topup(null);save("");syncFailed(false)
 }
 async function refresh(view=current.current){
  const request=++sessionRequest.current
  const result=await api(endpoint(view))
  if(request!==sessionRequest.current)return
  set(prev=>prev?.role===result.role&&prev?.username===result.username?{...prev,...result}:result)
  mark(prev=>({...prev,[view]:true}));syncFailed(false)
 }
 function background(view){
  if(document.hidden||queued.current)return
  refresh(view).catch(e=>{
   if(view!==current.current)return
   if(e.status===401)clearSession()
   else syncFailed(true)
  })
 }
 function navigate(view){
  current.current=view;select(view);sessionRequest.current++
  topup(null);tell("");syncFailed(false)
  if(!["Support","Invites","Security"].includes(view))background(view)
 }
 function sendCommand(path,body){
  const id=path.split("/")[1],epoch=generation.current
  sessionRequest.current++;queued.current++;tell("")
  set(prev=>({...prev,servers:prev.servers.map(s=>s.id!==id?s:{...s,
   pendingCommands:(s.pendingCommands||0)+1,report:projectLocations(s.report,body)})}))
  // Serialize dependent edits without blocking navigation or a second move.
  const done=writes.current.then(async()=>{
   if(generation.current!==epoch)return
   try{return await api(path,body)}
   catch(e){
    if(generation.current===epoch){
     if(e.status===401)clearSession()
     tell(e.message)
    }
   }
  }).finally(()=>{
   queued.current--
   if(!queued.current&&epoch===generation.current)background(current.current)
  })
  writes.current=done
  return done
 }
 async function loadConfig(){const request=++configRequest.current;setConfigError(false);try{const result=await api("config");if(request===configRequest.current)configure(result)}catch{if(request===configRequest.current)setConfigError(true)}}
 async function run(fn){
 lock(true);tell("")
 try{const r=await fn();if(r?.message)tell(r.message);return r}
 catch(e){if(e.status===401&&e.message==="Sign in")clearSession();tell(e.message)}
 finally{lock(false)}
 }
 async function update(path,body,cb){
  if(path.endsWith("/command"))return sendCommand(path,body)
  return run(async()=>{const r=await api(path,body);cb?.(r);await refresh();tell("Saved");return r})
 }
 useEffect(()=>{
 if(staff&&/^#setup=[a-f0-9]{64}$/.test(location.hash)){authorize(location.hash.slice(7));history.replaceState(null,"","/")}
 theme(localStorage.theme?localStorage.theme==="dark":true)
 loadConfig()
 if(!home){const request=++sessionRequest.current;api(endpoint(tab)).then(result=>{if(request===sessionRequest.current){set(result);mark({[tab]:true})}}).catch(e=>{if(request===sessionRequest.current){if(e.status!==401)tell(e.message);set(null)}}).finally(()=>{if(request===sessionRequest.current)loadingSession(false)})}
 },[])
 const awaiting=staff&&tab==="Servers"&&me?.servers?.some(s=>s.pendingCommands>0)
 useEffect(()=>{
  if(!me||busy||!["Servers","Links","Overview"].includes(tab))return
  const tick=()=>background(tab)
  const timer=setInterval(tick,awaiting?3000:15000)
  document.addEventListener("visibilitychange",tick)
  return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",tick)}
 },[tab,awaiting,busy,!!me])
 const waiting=!loaded[tab]&&!["Support","Invites","Security"].includes(tab)
 const tabs=staff?me?.role==="support"?["Support","Customers"]:["Support","Customers","Invites","Servers","Links","Plans","Payments","Audit"]:["Overview","Balance","Support","Security"]
 return <main className={"console-ui "+(dark?"dark ":"")+(home?"marketing":me?"workspace":"auth")+(me?(staff?" admin-panel":" customer-panel"):"")}><div className="shell">
 <header className="row"><a className="logo" href="/"><img src="/mark.svg" alt="" width="38" height="38"/>ContiNET</a>
 {home&&<div className="header-links"><a href="#how">How it works</a><a href="#plans">Plans</a><a href="#faq">FAQ</a></div>}
 <button type="button" className="mode" title={dark?"Light mode":"Dark mode"} aria-label={dark?"Light mode":"Dark mode"} onClick={()=>{localStorage.theme=dark?"light":"dark";theme(!dark)}}><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">{dark?<><circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/></>:<path d="M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z"/>}</svg></button>
 {home&&config&&<a className="signin" href={config.panel}>Sign in ↗</a>}
 {me&&!code&&<Button onClick={()=>run(async()=>{await api("logout",{});clearSession()})}>Log out</Button>}</header>
 {message&&<aside role="status" onClick={()=>tell("")}>{message}</aside>}
 <fieldset disabled={busy}>
 {home?(config?<Landing config={config}/>:<div className="session-state" role={configError?"alert":"status"} aria-live="polite"><span className="session-pulse"/><span>{configError?"Service settings unavailable":"Preparing your portal"}</span>{configError?<button type="button" onClick={loadConfig}>Retry</button>:<span className="session-state__dots" aria-hidden="true">···</span>}</div>):(
 code?<Recovery code={code} done={()=>{save("");run(refresh)}}/>:
 access?<Bootstrap access={access} run={run} finish={()=>authorize("")}/>:sessionLoading?<div className="session-state" role="status" aria-live="polite"><span className="session-pulse"/><span>Securing your connection</span><span className="session-state__dots" aria-hidden="true">···</span></div>:
 !me?(config?<Login staff={staff} config={config} submit={(mode,d)=>run(async()=>{const r=await api(mode,d);if(r.recovery)save(r.recovery);else await refresh()})}/>:<div className="session-state" role={configError?"alert":"status"} aria-live="polite"><span>{configError?"Sign-in settings unavailable":"Session checked"}</span>{configError?<button type="button" onClick={loadConfig}>Retry settings</button>:<span>Preparing secure sign-in…</span>}</div>):
 !config?<div className="session-state" role={configError?"alert":"status"} aria-live="polite"><span>{configError?"Portal settings unavailable":"Session checked"}</span>{configError?<button type="button" onClick={loadConfig}>Retry settings</button>:<span>Loading workspace settings…</span>}</div>:
 <div className="workspace-body">
 <nav aria-label="Workspace" className="row tabs">{tabs.map((t,i)=><Button key={t} aria-current={t===tab?"page":undefined} variant={t===tab?"default":"outline"} onClick={()=>navigate(t)}><span aria-hidden="true">{String(i+1).padStart(2,"0")}</span>{t}</Button>)}</nav>
 <div className="workspace-view">
 <div className="row workspace-heading"><div className="grow"><div className="console-id">{staff?"Administration":"Customer panel"} / {me.username}</div><h1>{tab}</h1></div><Button onClick={()=>run(refresh)}><span aria-hidden="true">↻</span> Refresh</Button></div>
 {syncError&&<p role="alert">Refresh failed. <Button onClick={()=>background(tab)}>Retry</Button></p>}
 {waiting?<p role="status">{syncError?"Updates paused":"Loading "+tab.toLowerCase()+"…"}</p>:tab==="Support"?<Support staff={staff} run={run} topup={amount} onClear={()=>topup(null)}/>:staff?<Operator me={me} tab={tab} update={update}/>:
 tab==="Overview"?<Overview me={me} config={config} update={update} refresh={refresh}/>:
 tab==="Balance"?<Wallet me={me} config={config} run={run} refresh={refresh} contact={n=>{navigate("Support");topup(n)}}/>:
 <section><h2>Replace recovery code</h2><p>Your previous code will stop working immediately.</p><form onSubmit={e=>{e.preventDefault();const b=formData(e.currentTarget);run(async()=>save((await api("code",b)).recovery))}}><label>Current password<input type="password" required name="password" autoComplete="current-password"/></label><Button type="submit">Generate new code</Button></form></section>}</div></div>)}
 </fieldset></div></main>
}
