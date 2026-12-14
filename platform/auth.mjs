import {invitation} from "./invites.mjs"
import {getCookie,setCookie,deleteCookie} from "hono/cookie"
import {hash,verify,otp,token,digest,open,seal,equal} from "./crypto.mjs"
import {check,now,one,run,stmt,change,staff} from "./lib.mjs"
const cookie="__Host-continet"
function password(s){check(typeof s==="string"&&s.length>=12&&s.length<=256,400,"Use 12 to 256 characters");return s}
function username(s){check(typeof s==="string"&&/^[a-zA-Z0-9_-]{3,32}$/.test(s));return s}
async function challenge(c,b){
 const ip=c.req.header("CF-Connecting-IP")||"local"
 const bucket=await digest(c.env.PEPPER+ip+":"+Math.floor(now()/600))
 const item=await one(c.env,"INSERT INTO attempts VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 RETURNING hits",bucket,now()+600)
 check(item.hits<=10,429,"Too many requests")
 check(c.env.TURNSTILE_SECRET&&b.challenge,403,"Complete the verification")
 const data=new URLSearchParams({secret:c.env.TURNSTILE_SECRET,response:b.challenge})
 const result=await (await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",body:data})).json()
 check(result.success&&result.hostname===new URL(c.req.url).hostname,403,"Verification failed")
}
async function session(c,user,recovery){
 const value=token()
 await run(c.env,"INSERT INTO sessions VALUES (?,?,?,?)",await digest(value),user.id,user.version,now()+43200)
 setCookie(c,cookie,value,{secure:true,httpOnly:true,path:"/",sameSite:"Strict",maxAge:43200})
 return c.json({ok:true,recovery})
}
export function auth(app){
 app.post("/api/signup",async c=>{
 check(new URL(c.req.url).origin===c.env.PANEL_ORIGIN,403)
 const b=await c.req.json();await challenge(c,b)
 const invite=await invitation(c.env,b.invite)
 const id=token(16),recovery=token(20)
 const u=await one(c.env,"INSERT INTO users(id,username,role,password,recovery,created,invitation) VALUES (?,?,'customer',?,?,?,?) ON CONFLICT DO NOTHING RETURNING id,version",id,username(b.username),await hash(c.env,password(b.password)),await digest(recovery),now(),invite).catch(e=>{if(String(e).includes("invitation required"))check(false,403,"Enter a valid, unused invite code.");throw e})
 check(u,409,"Username unavailable")
 return session(c,u,recovery)
 })
 app.post("/api/login",async c=>{
 const b=await c.req.json();await challenge(c,b)
 const u=await one(c.env,"SELECT * FROM users WHERE username=? AND suspended=0",username(b.username))
 check(typeof b.password==="string"&&b.password.length<=256&&await verify(c.env,b.password,u?.password),401,"Invalid credentials")
 check(new URL(c.req.url).origin===(u.role==="customer"?c.env.PANEL_ORIGIN:c.env.ADMIN_ORIGIN),403)
 if(u.role!=="customer"){
 const step=Math.floor(now()/30)
 check(equal(await otp(await open(c.env,u.id,u.totp),step),b.otp),401,"Invalid credentials")
 check((await run(c.env,"UPDATE users SET last_step=? WHERE id=? AND last_step<?",step,u.id,step)).meta.changes,401,"Code already used")
 }
 return session(c,u)
 })
 app.post("/api/recover",async c=>{
 check(new URL(c.req.url).origin===c.env.PANEL_ORIGIN,403)
 const b=await c.req.json();await challenge(c,b)
 const recovery=token(20)
 check(/^[0-9a-f]{40}$/.test(b.code),401)
 const u=await one(c.env,"UPDATE users SET version=version+1,password=?,recovery=? WHERE username=? AND recovery=? AND role='customer' AND suspended=0 RETURNING id,version",await hash(c.env,password(b.password)),await digest(recovery),username(b.username),await digest(b.code))
 check(u,401,"Invalid recovery code")
 return session(c,u,recovery)
 })
 app.use("/api/*",async(c,next)=>{
 const key=await digest(getCookie(c,cookie)||"")
 const u=await one(c.env,"SELECT u.* FROM sessions s JOIN users u ON u.id=s.uid AND u.version=s.version WHERE s.digest=? AND s.expires>? AND u.suspended=0",key,now())
 check(u,401,"Sign in")
 check(new URL(c.req.url).origin===(u.role==="customer"?c.env.PANEL_ORIGIN:c.env.ADMIN_ORIGIN),403)
 c.set("user",u);c.set("session",key);await next()
 })
 app.post("/api/logout",async c=>{
 await run(c.env,"DELETE FROM sessions WHERE digest=?",c.get("session"))
 deleteCookie(c,cookie,{secure:true,path:"/"})
 return c.json({ok:true})
 })
 app.post("/api/code",async c=>{
 const u=c.get("user"),b=await c.req.json()
 check(u.role==="customer"&&await verify(c.env,b.password,u.password),401)
 const recovery=token(20)
 check((await run(c.env,"UPDATE users SET recovery=? WHERE id=? AND version=?",await digest(recovery),u.id,u.version)).meta.changes,409)
 return c.json({recovery})
 })
 app.post("/api/staff",async c=>{
 staff(c,["owner"])
 const b=await c.req.json(),id=token(16)
 check(["support","admin"].includes(b.role)&&/^[A-Z2-7]{32}$/.test(b.secret))
 return change(c,"staff.create",id,stmt(c.env,"INSERT INTO users(id,username,role,password,totp,created) VALUES (?,?,?,?,?,?)",id,username(b.username),b.role,await hash(c.env,password(b.password)),await seal(c.env,id,b.secret),now()))
 })
 app.post("/api/users/:id",async c=>{
 staff(c,["owner","admin","support"])
 const b=await c.req.json(),id=c.req.param("id")
 const target=await one(c.env,"SELECT role FROM users WHERE id=?",id)
 check(target?.role==="customer",403)
 if(c.get("user").role==="support")check(b.action==="password",403)
 let q
 switch(b.action){
 case "password":q=stmt(c.env,"UPDATE users SET password=?, recovery=NULL,version=version+1 WHERE id=?",await hash(c.env,password(b.value)),id);break
 case "username":q=stmt(c.env,"UPDATE users SET username=? WHERE id=?",username(b.value),id);break
 case "suspend":check(typeof b.value==="boolean");q=stmt(c.env,"UPDATE users SET suspended=?,version=version+1 WHERE id=?",+b.value,id);break
 case "delete":q=stmt(c.env,"UPDATE users SET username=?,password='',recovery=NULL,suspended=1,renew=0,version=version+1 WHERE id=?","deleted."+token(12),id);return change(c,"customer.delete",id,q,stmt(c.env,"DELETE FROM links WHERE uid=?",id))
 default:check(false)
 }
 return change(c,"customer."+b.action,id,q)
 })
}
