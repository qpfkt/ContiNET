import {token} from "./crypto.mjs"
import {check,now,number,one,all,stmt,audit} from "./lib.mjs"
function text(s,max){
 check(typeof s==="string"&&s.trim().length>0&&s.length<=max)
 return s.trim()
}
async function ticket(c){
 const u=c.get("user")
 const r=await one(c.env,"SELECT * FROM tickets WHERE id=? AND (uid=? OR ?<>'customer')",c.req.param("id"),u.id,u.role)
 check(r,404,"Ticket not found")
 return r
}
export function support(app){
 app.get("/api/tickets",async c=>{
 const u=c.get("user"),start=number(Number(c.req.query("offset")||0))
 const rows=await all(c.env,`SELECT t.*,u.username FROM tickets t JOIN users u ON u.id=t.uid
 WHERE t.uid=? OR ?<>'customer' ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'answered' THEN 1 ELSE 2 END,updated DESC,t.id LIMIT 50 OFFSET ?`,u.id,u.role,start)
 return c.json(rows)
 })
 app.get("/api/tickets/:id",async c=>{
 const r=await ticket(c)
 const messages=await all(c.env,`SELECT m.body,m.at,u.role FROM messages m JOIN users u ON u.id=m.author WHERE m.ticket=? ORDER BY m.id`,r.id)
 return c.json({...r,messages})
 })
 app.post("/api/tickets",async c=>{
 const u=c.get("user"),b=await c.req.json(),id=token(16),time=now()
 check(u.role==="customer",403)
 check(["payment","technical","account","other"].includes(b.category))
 const cents=b.category==="payment"&&b.cents!=null?number(b.cents,100,100000):null
 const count=await one(c.env,"SELECT count(*) n FROM tickets WHERE uid=? AND created>?",u.id,time-3600)
 check(count.n<10,429,"Please reply to an existing ticket")
 await c.env.DB.batch([
 stmt(c.env,"INSERT INTO tickets VALUES(?,?,?,?,?,'open',?,?)",id,u.id,text(b.subject,100),b.category,cents,time,time),
 stmt(c.env,"INSERT INTO messages(ticket,author,body,at) VALUES(?,?,?,?)",id,u.id,text(b.body,4000),time)])
 return c.json({id})
 })
 app.post("/api/tickets/:id",async c=>{
 const r=await ticket(c),u=c.get("user"),b=await c.req.json(),time=now()
 const operator=u.role!=="customer"
 check(["reply","close","reopen"].includes(b.action))
 const q=[]
 if(b.action==="reply"){
 check(r.status!=="closed",409,"Reopen this ticket before replying")
 q.push(stmt(c.env,"INSERT INTO messages(ticket,author,body,at) VALUES(?,?,?,?)",r.id,u.id,text(b.body,4000),time))
 }
 const status=b.action==="close"?"closed":b.action==="reply"&&operator?"answered":"open"
 q.push(stmt(c.env,"UPDATE tickets SET updated=?,status=? WHERE id=?",time,status,r.id))
 if(operator)q.push(audit(c,"ticket."+b.action,r.id))
 await c.env.DB.batch(q)
 return c.json({id:r.id,status})
 })
}
