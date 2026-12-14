import {token,digest} from "./crypto.mjs"
import {staff,all,one,stmt,change,check,now,audit,number} from "./lib.mjs"
export async function publicSignup(env){
 return (await one(env,"SELECT public FROM registration WHERE id=1"))?.public===1
}
export async function invitation(env,code){
 if(await publicSignup(env))return null
 const text=typeof code==="string"?code.replace(/[-\s]/g,"").toLowerCase():""
 const value=await digest(text)
 check(text.length===32&&await one(env,"SELECT id FROM invites WHERE digest=? AND revoked=0 AND used_by IS NULL AND expires>?",value,now()),403,"Enter a valid, unused invite code.")
 return value
}
export function invitations(app){
 app.get("/api/invites",async c=>{
 staff(c)
 return c.json({publicSignup:await publicSignup(c.env),codes:await all(c.env,`SELECT i.id,i.created,i.expires,i.revoked,i.used_at,u.username AS redeemed_by,a.username AS issued_by
 FROM invites i JOIN users a ON i.issuer=a.id LEFT JOIN users u ON i.used_by=u.id ORDER BY i.created DESC LIMIT 200`)})
 })
 app.post("/api/invites",async c=>{
 staff(c)
 const b=await c.req.json(),id=token(16),code=token(16)
 const expires=now()+number(b.days,1,90)*86400
 await c.env.DB.batch([stmt(c.env,"INSERT INTO invites(id,digest,issuer,created,expires) VALUES (?,?,?,?,?)",id,await digest(code),c.get("user").id,now(),expires),audit(c,"invite.create",id)])
 return c.json({id,code:code.match(/.{4}/g).join("-"),expires})
 })
 app.post("/api/invites/:id/revoke",async c=>{
 staff(c);const id=c.req.param("id")
 return change(c,"invite.revoke",id,stmt(c.env,"UPDATE invites SET revoked=1 WHERE id=? AND used_by IS NULL",id))
 })
 app.post("/api/registration",async c=>{
 staff(c)
 const b=await c.req.json()
 check(typeof b.publicSignup==="boolean")
 return change(c,b.publicSignup?"signup.public":"signup.invite-only","registration",stmt(c.env,"UPDATE registration SET public=? WHERE id=1",+b.publicSignup))
 })
}
