import {previewLocations} from "./locations.mjs"
import {report,isolated} from "./diagnostics.mjs"
import {wallets,configured} from "./wallets.mjs"
import {publicSignup,invitations} from "./invites.mjs"
import {support} from "./support.mjs"
import {Hono} from "hono"
import {bodyLimit} from "hono/body-limit"
import {HTTPException} from "hono/http-exception"
import {token,open,hash,seal,equal,otp,digest} from "./crypto.mjs"
import {auth} from "./auth.mjs"
import {publicFleet,adminFleet,links,currentUsage} from "./fleet.mjs"
import {billing,renewals,assets,amount,paymentUrl} from "./billing.mjs"
import {watch} from "./watcher.mjs"
import {now,check,one,all,stmt,staff,change,number,run} from "./lib.mjs"
export const app=new Hono()
app.onError((err,c)=>{
 const status=err instanceof HTTPException?err.status:500
 if(status>=500){
   const path=c.req.path
   const scope=path.startsWith("/agent/")?"agent":path.startsWith("/s/")?"subscription":"api"
   report(scope+".failure",{status})
 }
 return c.json({error:err instanceof HTTPException?err.message:"Request could not be completed"},status)
})
app.use("*",async(c,next)=>{
 c.header("Cache-Control","private, no-store")
 c.header("Referrer-Policy","no-referrer")
 c.header("X-Content-Type-Options","nosniff")
 c.header("X-Frame-Options","DENY")
 const path=c.req.path,origin=new URL(c.req.url).origin
 if(path.startsWith("/s/"))check(origin===c.env.SUB_ORIGIN,404)
 else if(path.startsWith("/agent/"))check(origin===c.env.ADMIN_ORIGIN,404)
 else{
 check([c.env.ADMIN_ORIGIN,c.env.PANEL_ORIGIN,c.env.PUBLIC_ORIGIN].includes(origin),404)
 if(origin===c.env.PUBLIC_ORIGIN)check(path==="/api/config"||!path.startsWith("/api/"),403)
 if(c.req.method!=="GET")check(c.req.header("origin")===origin&&c.req.header("X-VPN")==="1"&&c.req.header("content-type")?.startsWith("application/json"),403)
 }
 if(c.env.PAYMENTS==="enabled"&&["/api/config","/api/topup","/api/assign"].includes(path))c.env=await configured(c.env)
 await next()
})
app.use("/api/*",bodyLimit({maxSize:65536}))
app.use("/agent/*",bodyLimit({maxSize:4000000}))
const availableCoins=env=>Object.keys(assets).filter(coin=>
 env[assets[coin][0]+"_ADDRESS"]&&(!coin.startsWith("SOL_")||env[coin+"_MINT"])&&(assets[coin][0]!=="TRON"||env.TRON_CONTRACT))
app.get("/api/config",async c=>c.json({publicSignup:await publicSignup(c.env),siteKey:c.env.SITE_KEY,panel:c.env.PANEL_ORIGIN,plans:await all(c.env,"SELECT * FROM plans WHERE active=1"),coins:c.env.PAYMENTS==="enabled"?availableCoins(c.env):[]}))
app.post("/api/bootstrap",async c=>{
 const b=await c.req.json()
 check(new URL(c.req.url).origin===c.env.ADMIN_ORIGIN&&c.env.BOOTSTRAP?.length>=32&&equal(c.env.BOOTSTRAP,b.key),403)
 check(/^[A-Za-z0-9_-]{3,32}$/.test(b.username)&&b.password?.length>=12&&b.password.length<=256)
 check(!await one(c.env,"SELECT id FROM users WHERE role='owner'"),409)
 const step=Math.floor(now()/30)
 check(equal(b.otp,await otp(b.secret,step)),403)
 const id=token(16)
 await c.env.DB.batch([stmt(c.env,"INSERT INTO users(id,username,role,password,totp,last_step,created) VALUES (?,?,'owner',?,?,?,?)",id,b.username,await hash(c.env,b.password),await seal(c.env,id,b.secret),step,now()),stmt(c.env,"INSERT INTO audit(actor,action,target,at) VALUES (?,'bootstrap',?,?)",id,id,now())])
 return c.json({ok:true})
})
publicFleet(app)
auth(app)
wallets(app)
support(app)
invitations(app)
adminFleet(app)
billing(app)
function telegramConfigured(e){
 return /^\d+:[\w-]+$/.test(e.TELEGRAM_BOT_TOKEN)&&/^-?[1-9]\d{0,15}$/.test(e.TELEGRAM_CHAT_ID)
}
app.post("/api/telegram",async c=>{
 staff(c,["owner"])
 const b=await c.req.json()
 check(typeof b?.enabled==="boolean"&&Object.keys(b).length===1)
 check(!b.enabled||telegramConfigured(c.env),409,"Configure the Telegram Worker secrets first")
 return change(c,"telegram."+(b.enabled?"enable":"disable"),"alerts",
   stmt(c.env,"UPDATE telegram_settings SET enabled=? WHERE id=1",+b.enabled))
})
const nodeRef=async(id,name)=>(await digest(id+":"+name)).slice(0,12)
app.get("/api/me",async c=>{
 const e=c.env,u=c.get("user")
 const view=c.req.query("view")
 const wants=(...views)=>!view||views.includes(view)
 const result={role:u.role,username:u.username}
 if(u.role!=="customer"){
 const privileged=u.role!=="support"
 if(privileged&&wants("Servers","Links")){
 const servers=await all(e,`SELECT id,name,enabled,seen,revision,applied,report,
 (SELECT json_group_array(json_object('id',id,'body',body)) FROM
  (SELECT id,body FROM commands WHERE server=servers.id AND status='queued' ORDER BY rowid)) AS queue,
 (SELECT status FROM commands WHERE server=servers.id ORDER BY rowid DESC LIMIT 1) AS lastCommand
 FROM servers`)
 for(const s of servers){
 s.online=s.seen>now()-150
 s.report=s.online&&s.report?await open(e,s.id,s.report):null
 await previewLocations(e,s)
 if(u.role==="owner")for(const node of s.report?.health||[])node.ref=await nodeRef(s.id,node.name)
 }
 result.servers=servers
 }
 const tasks=[]
 const load=(key,query)=>tasks.push(query.then(value=>{result[key]=value}))
 if(wants("Customers"))load("users",all(e,"SELECT id,username,role,plan,expires,balance,suspended,renew FROM users WHERE username NOT LIKE 'deleted.%' ORDER BY created DESC"))
 if(u.role==="owner"){
 if(wants("Payments"))load("wallets",all(e,"SELECT * FROM wallets"))
 if(wants("Servers","Links"))load("telegram",one(e,"SELECT enabled,last_sent,last_failure FROM telegram_settings WHERE id=1").then(t=>({configured:telegramConfigured(e),enabled:!!t.enabled,lastSent:t.last_sent,lastFailure:t.last_failure})))
 }
 if(privileged){
 if(wants("Links")){
  const uid=view==="Links"?c.req.query("customer")||null:undefined
  load("links",links(e,uid,{includeAssignments:true}))
 }
 if(wants("Audit"))load("audit",all(e,"SELECT * FROM audit ORDER BY id DESC LIMIT 200"))
 if(wants("Payments")){
 load("unmatched",all(e,"SELECT * FROM transfers WHERE request IS NULL"))
 load("invoices",all(e,"SELECT * FROM requests ORDER BY created DESC LIMIT 200"))
 }
 if(wants("Plans","Customers"))load("plans",all(e,"SELECT * FROM plans"))
 }
 await Promise.all(tasks)
 return c.json(result)
 }
 Object.assign(result,{plan:u.plan,expires:u.expires,renew:u.renew,balance:u.balance})
 if(wants("Overview")){
 const [pending,list]=await Promise.all([one(e,"SELECT plan,cents,created+600 AS deadline FROM pending_purchases WHERE uid=? AND created>unixepoch()-600",u.id),links(e,u.id)])
 Object.assign(result,{pending,links:list})
 }
 if(wants("Balance")){
 const [invoices,ledger]=await Promise.all([all(e,"SELECT r.*,t.tx FROM requests r LEFT JOIN transfers t ON r.paid=t.id WHERE r.uid=? ORDER BY created DESC",u.id),all(e,"SELECT * FROM ledger WHERE uid=? ORDER BY at DESC LIMIT 100",u.id)])
 Object.assign(result,{ledger,invoices:invoices.map(r=>({...r,amount:amount(r.coin,r.units),qr:paymentUrl(e,r)}))})
 }
 return c.json(result)
})
app.post("/api/grant",async c=>{
 staff(c);const b=await c.req.json()
 const plan=await one(c.env,"SELECT * FROM plans WHERE id=?",b.plan)
 check(plan)
 const {provision}=await import("./fleet.mjs")
 const statements=await one(c.env,"SELECT id FROM links WHERE uid=?",b.uid)?[]:await provision(c.env,b.uid,"Personal")
 const expiry=number(b.expires)
 statements.push(stmt(c.env,"DELETE FROM quota_terms WHERE uid=? AND starts>unixepoch() AND starts>=?",b.uid,expiry),
   stmt(c.env,`INSERT OR IGNORE INTO quota_terms(uid,starts)
     SELECT id,unixepoch() FROM users WHERE id=? AND role='customer' AND expires<=unixepoch() AND ?>unixepoch()`,b.uid,expiry))
 return change(c,"plan.grant",b.uid,...statements,stmt(c.env,"UPDATE users SET plan=?,expires=?,renew=0 WHERE id=? AND role='customer'",plan.id,expiry,b.uid),stmt(c.env,"UPDATE links SET bytes=?,devices=? WHERE uid=?",plan.bytes,plan.devices,b.uid))
})
app.get("*",c=>{
 const origin=new URL(c.req.url).origin
 const path=origin===c.env.PUBLIC_ORIGIN?"/public/":origin===c.env.PANEL_ORIGIN?"/panel/":"/operator/"
 if(c.req.path.startsWith("/_next/")||["/mark.svg","/orbit.svg","/manrope.woff2","/manrope-license.txt"].includes(c.req.path))return c.env.ASSETS.fetch(c.req.raw)
 check(c.req.path==="/"||c.req.path===path,404)
 return c.env.ASSETS.fetch(new Request(origin+path))
})
// Keep names, device lists, subscription material and report text out of Telegram.
// Server and link IDs are Worker-generated. Agent-provided node names are hashed.
async function alertStates(e,time){
 const states=new Map()
 const servers=await all(e,"SELECT id,seen,report FROM servers WHERE enabled=1 AND seen>0")
 for(const s of servers){
   const online=s.seen>time-150,server="Server "+s.id.slice(0,12)
   states.set("server:"+s.id,{label:server,state:online?"online":"offline",healthy:online})
   if(!online||!s.report)continue
   let report
   try{report=await open(e,s.id,s.report)}catch{continue}
   for(const node of report.health||[]){
     const sample=node.samples.at(-1)
     if(!sample||sample[0]<time-900)continue
     const ref=await nodeRef(s.id,node.name),healthy=sample[1]===1
     states.set(`node:${s.id}:${ref}`,{label:`${server} / node ${ref}`,state:healthy?"healthy":"unreachable",healthy})
   }
 }
 // Use the same UTC reset boundary and cross-server totals as subscriptions.
 const rows=await all(e,`SELECT l.id,l.bytes,l.reset_day,l.term_start,l.carry_from,u.expires,a.period,a.used
   FROM quota_links l LEFT JOIN users u ON u.id=l.uid LEFT JOIN assignments a ON a.link=l.id
   WHERE l.enabled=1 AND (l.uid IS NULL OR u.suspended=0) AND (l.bytes>0 OR u.expires>0)`)
 const totals=new Map()
 for(const r of rows){
   let total=totals.get(r.id)
   if(!total){total={id:r.id,bytes:r.bytes,reset_day:r.reset_day,expires:r.expires,used:0};totals.set(r.id,total)}
   total.used+=currentUsage(r,r,time)||0
 }
 for(const r of totals.values()){
   const label="Link "+r.id.slice(0,12)
   if(r.expires>0&&r.expires<=time+3*86400){
     states.set("expiry:"+r.id,{label,state:r.expires<=time?"expired":"expires within 3 days"})
   }
   if(r.bytes>0&&r.used>=r.bytes*0.9){
     states.set("quota:"+r.id,{label,state:r.used>=r.bytes?"quota exhausted":"quota at 90% or more"})
   }
 }
 return states
}
async function sendTelegram(e,lines){
 try{
   const response=await fetch(`https://api.telegram.org/bot${e.TELEGRAM_BOT_TOKEN}/sendMessage`,{
     method:"POST",redirect:"error",signal:AbortSignal.timeout(6000),headers:{"Content-Type":"application/json"},
     body:JSON.stringify({chat_id:e.TELEGRAM_CHAT_ID,text:["ContiNET",...lines].join("\n"),link_preview_options:{is_disabled:true}})
   })
   return response.ok&&(await response.json()).ok===true
 }catch{return false} // A fetch exception can contain the bot token. Never log or store it.
}
async function telegramAlerts(e){
 if(!telegramConfigured(e))return
 const time=now(),retry=time+300
 // Claim before reading delivered states. Other cron invocations and failures wait five minutes.
 if(!await one(e,`UPDATE telegram_settings SET retry_at=? WHERE id=1 AND enabled=1
   AND retry_at<=? RETURNING id`,retry,time))return
 const states=await alertStates(e,time)
 const previous=await all(e,"SELECT subject,state,last_problem FROM telegram_alerts")
 const changes=[],lines=[],cooldown=900
 const delivered=new Map(previous.map(row=>[row.subject,row]))
 for(const row of previous){
   const {subject,state,last_problem}=row
   if(state!=="ok"){
     if(states.has(subject))continue
     // Missing health is unknown while a server is offline. Retain the incident for a day.
     if(subject.startsWith("node:")&&states.has("server:"+subject.split(":")[1])&&time-last_problem<86400)continue
   }
   if(time-last_problem>=cooldown)changes.push(stmt(e,"DELETE FROM telegram_alerts WHERE subject=?",subject))
   else if(state!=="ok")changes.push(stmt(e,"UPDATE telegram_alerts SET state='ok' WHERE subject=?",subject))
   if(changes.length===40)break
 }
 for(const [subject,{label,state,healthy}] of states){
   const old=delivered.get(subject)
   if(healthy&&(!old||old.state==="ok"))continue
   if(state===old?.state)continue
   const escalation=old&&old.state!=="ok"&&(state==="quota exhausted"||state==="expired")
   if(!healthy&&!escalation&&old&&time-old.last_problem<cooldown)continue
   lines.push(`${label}: ${state}`)
   changes.push(stmt(e,"INSERT OR REPLACE INTO telegram_alerts(subject,state,last_problem) VALUES(?,?,?)",
     subject,healthy?"ok":state,healthy?old.last_problem:time))
   if(lines.length===40)break
 }
 if(lines.length){
   if(!await one(e,"SELECT id FROM telegram_settings WHERE id=1 AND enabled=1 AND retry_at=?",retry))return
   if(!await sendTelegram(e,lines)){
     report("alerts.delivery_failed")
     await run(e,"UPDATE telegram_settings SET last_failure=? WHERE id=1",time)
     return
   }
 }
 changes.push(stmt(e,`UPDATE telegram_settings SET retry_at=0,last_sent=coalesce(?,last_sent)
   WHERE id=1 AND retry_at=?`,lines.length?time:null,retry))
 await e.DB.batch(changes)
}
export async function maintenance(e){
 const cleanup=await isolated("cleanup.failed",()=>e.DB.batch([
   stmt(e,"DELETE FROM pending_purchases WHERE created<=?",now()-600),
   stmt(e,"DELETE FROM sessions WHERE expires<?",now()),
   stmt(e,"DELETE FROM attempts WHERE until_at<?",now()),
   stmt(e,"UPDATE servers SET report=NULL WHERE seen<? AND report IS NOT NULL",now()-150)
 ]))
 // Expiry alerts should reflect completed renewals even if one account failed.
 const renewed=await isolated("renewals.failed",()=>renewals(e))
 const alerted=await isolated("alerts.failed",()=>telegramAlerts(e))
 if(!cleanup||!renewed||!alerted)throw Error("Maintenance incomplete")
}
export default {fetch:app.fetch,async scheduled(event,env,ctx){
 ctx.waitUntil(maintenance(env))
 if(env.PAYMENTS==="enabled")ctx.waitUntil(isolated("payments.scan_failed",()=>configured(env).then(watch))
   .then(ok=>{if(!ok)throw Error("Payment scan incomplete")}))
}}
