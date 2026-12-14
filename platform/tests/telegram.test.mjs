import assert from "node:assert/strict"
import {readFileSync,readdirSync} from "node:fs"
import {test} from "node:test"
import {Miniflare} from "miniflare"
import {unstable_splitSqlQuery} from "wrangler"
import worker,{app,maintenance} from "../index.mjs"
import {digest,seal,token} from "../crypto.mjs"
import {month} from "../fleet.mjs"
import {all,now,one,run} from "../lib.mjs"

async function fixture(t){
 const mf=new Miniflare({workers:[{config:{name:"alerts",compatibilityDate:"2026-01-01",
   manifest:{mainModule:"index.mjs",modules:{"index.mjs":{type:"esm",contents:"export default {}"}}},
   env:{DB:{type:"d1",id:"local-alerts"}}
 }}]})
 t.after(()=>mf.dispose())
 const DB=await mf.getD1Database("DB")
 for(const name of readdirSync(new URL("../migrations/",import.meta.url)).filter(f=>f.endsWith(".sql")).sort()){
   const sql=readFileSync(new URL(`../migrations/${name}`,import.meta.url),"utf8")
   await DB.batch(unstable_splitSqlQuery(sql).map(query=>DB.prepare(query)))
 }
 const e={DB,MASTER_KEY:token(),ADMIN_ORIGIN:"https://admin.test",PANEL_ORIGIN:"https://panel.test",
   PUBLIC_ORIGIN:"https://public.test",SUB_ORIGIN:"https://sub.test",TELEGRAM_BOT_TOKEN:"1234:fixture_token",TELEGRAM_CHAT_ID:"-100123456789"}
 await run(e,"UPDATE registration SET public=1")
 const messages=[]
 const send=t.mock.method(globalThis,"fetch",async(url,options)=>{
   messages.push({url,options,body:JSON.parse(options.body)})
   return Response.json({ok:true})
 })
 return {e,messages,send}
}

test("Telegram setup is audited, owner-only and accepts no credentials from browsers",async t=>{
 const {e,messages}=await fixture(t)
 const enable={enabled:true}
 for(const role of ["admin","support","customer","owner"]){
   const key=token(),origin=role==="customer"?e.PANEL_ORIGIN:e.ADMIN_ORIGIN
   await run(e,"INSERT INTO users(id,username,role,password,created) VALUES(?,?,?,'hash',1)",role,role,role)
   await run(e,"INSERT INTO sessions VALUES(?,?,1,?)",await digest(key),role,now()+600)
   const call=(body,headers={},host=origin)=>app.request(host+(body?"/api/telegram":"/api/me"),{
     method:body?"POST":"GET",headers:{origin:host,cookie:"__Host-continet="+key,"X-VPN":"1","Content-Type":"application/json",...headers},
     body:body&&JSON.stringify(body)
   },e)
   const me=async()=>{const r=await call();assert.equal(r.status,200);return r.json()}
   if(role!=="owner"){
     assert.equal((await call(enable)).status,403)
     assert.equal((await me()).telegram,undefined)
     continue
   }
   assert.equal((await call(enable,{origin:e.PANEL_ORIGIN})).status,403)
   assert.equal((await call(enable,{"X-VPN":""})).status,403)
   assert.equal((await call(enable,{"Content-Type":"text/plain"})).status,403)
   assert.equal((await call(enable,{},e.PANEL_ORIGIN)).status,403)
   assert.equal((await call({...enable,token:"browser"})).status,400)
   assert.equal((await call({enabled:1})).status,400)
   const chat=e.TELEGRAM_CHAT_ID
   delete e.TELEGRAM_CHAT_ID
   assert.equal((await call(enable)).status,409)
   assert.equal((await me()).telegram.configured,false)
   e.TELEGRAM_CHAT_ID=chat
   assert.equal((await me()).telegram.enabled,false)
   assert.equal((await call(enable)).status,200)
   const result=await me()
   assert.equal(result.telegram.enabled,true)
   assert.equal(result.telegram.configured,true)
   assert.ok(!JSON.stringify(result).includes(chat)&&!JSON.stringify(result).includes(e.TELEGRAM_BOT_TOKEN))
   delete e.TELEGRAM_BOT_TOKEN
   assert.equal((await call({enabled:false})).status,200)
 }
 assert.deepEqual(await all(e,"SELECT actor,action,target FROM audit WHERE actor='owner' ORDER BY id"),[
   {actor:"owner",action:"telegram.enable",target:"alerts"},{actor:"owner",action:"telegram.disable",target:"alerts"}])
 assert.equal(messages.length,0)
})

test("maintenance batches safe fleet changes, ignores stale or absent samples, deduplicates and cools down flapping nodes",async t=>{
 const {e,messages}=await fixture(t)
 let time=now()
 t.mock.method(Date,"now",()=>time*1000)
 const id=token(16),offline=token(16),privateName="https://sub.test/s/PRIVATE_KEY",node=await digest(id+":"+privateName)
 await run(e,`INSERT INTO servers(id,name,deadline,seen,enabled) VALUES(?,?,0,?,1),(?,'destination.test',0,?,1),
 ('unused','pending',0,0,1),('inactive','disabled',0,1,0)`,id,privateName,time,offline,time-150)
 const report=async ok=>run(e,"UPDATE servers SET seen=?,report=? WHERE id=?",time,await seal(e,id,{
   links:[{devices:["192.0.2.1"]}],nodes:[{privateKey:"private-key"}],nord:{destination:"customer.test"},
   health:[{name:privateName,samples:[[time,ok,null]]},{name:"stale",samples:[[time-901,0,null]]},{name:"empty",samples:[]}]
 }),id)
 await report(1)
 await maintenance(e)
 assert.equal(messages.length,0)
 await run(e,"UPDATE telegram_settings SET enabled=1")
 await Promise.all([maintenance(e),maintenance(e)])
 assert.deepEqual(messages.map(x=>x.body.text),[`ContiNET\nServer ${offline.slice(0,12)}: offline`])
 assert.equal(messages[0].url,`https://api.telegram.org/bot${e.TELEGRAM_BOT_TOKEN}/sendMessage`)
 assert.equal(messages[0].options.redirect,"error")
 assert.equal(messages[0].options.method,"POST")
 assert.equal(messages[0].body.chat_id,e.TELEGRAM_CHAT_ID)
 await report(0)
 await run(e,"UPDATE servers SET seen=? WHERE id=?",time,offline)
 const jobs=[]
 await worker.scheduled({},e,{waitUntil:job=>jobs.push(job)})
 await Promise.all(jobs)
 const prefix=`Server ${id.slice(0,12)} / node ${node.slice(0,12)}: `
 assert.deepEqual(messages[1].body.text.split("\n").sort(),["ContiNET",prefix+"unreachable",`Server ${offline.slice(0,12)}: online`].sort())
 await maintenance(e)
 assert.equal(messages.length,2)
 await report(1)
 await maintenance(e)
 assert.equal(messages[2].body.text,"ContiNET\n"+prefix+"healthy")
 await report(0)
 await maintenance(e)
 assert.equal(messages.length,3)
 time+=901
 await run(e,"UPDATE servers SET seen=? WHERE id=?",time,offline)
 await report(0)
 await maintenance(e)
 assert.equal(messages[3].body.text,"ContiNET\n"+prefix+"unreachable")
 assert.doesNotMatch(JSON.stringify(await all(e,"SELECT * FROM telegram_alerts")),/PRIVATE_KEY|192\.0\.2|customer\.test/)
})

test("quota totals ignore old periods, renewals precede expiry, and escalations bypass warning cooldown",async t=>{
 const {e,messages}=await fixture(t)
 const time=now(),period=month(12,time)
 t.mock.method(Date,"now",()=>time*1000)
 await run(e,"UPDATE telegram_settings SET enabled=1")
 await run(e,`INSERT INTO users(id,username,role,password,created,expires,renew,balance,plan) VALUES
 ('paid','paid','customer','hash',1,1,1,500,'standard'),('due','due','customer','hash',1,?,0,0,'standard')`,time+3*86400)
 await run(e,`INSERT INTO links(id,name,uid,token,secret,bytes,reset_day) VALUES
 ('limited','vless://private','due','a','private',100,12),('renewed','secret','paid','b','private',0,1),
 ('unlimited','secret',NULL,'c','private',0,1)`)
 await run(e,"INSERT INTO servers(id,name,deadline) VALUES ('a','A',1),('b','B',1),('c','C',1)")
 await run(e,`INSERT INTO assignments(server,link,local_id,period,used) VALUES
 ('a','limited','one',?,50),('b','limited','one',?,40),('c','limited','one',?,900),('a','unlimited','two',?,1000)`,period,period,period-1,month(1,time))
 await run(e,"UPDATE servers SET credential='key',guard_ok=1,seen=?,report=? WHERE id='a'",time,await seal(e,"a",{links:[],health:[]}))
 await run(e,"INSERT INTO assignments(server,link,local_id,payload) VALUES('a','renewed','three','sealed')")
 await maintenance(e)
 assert.ok((await one(e,"SELECT expires FROM users WHERE id='paid'")).expires>time)
 assert.equal(messages[0].body.text,"ContiNET\nLink limited: expires within 3 days\nLink limited: quota at 90% or more")
 await run(e,"UPDATE assignments SET used=60 WHERE server='a'")
 await run(e,"UPDATE users SET expires=? WHERE id='due'",time)
 await maintenance(e)
 assert.equal(messages[1].body.text,"ContiNET\nLink limited: expired\nLink limited: quota exhausted")
 await maintenance(e)
 await run(e,"UPDATE assignments SET used=0")
 await run(e,"UPDATE users SET expires=? WHERE id='due'",time+4*86400)
 await maintenance(e)
 assert.equal(messages.length,2)
 assert.equal((await one(e,"SELECT count(*) n FROM telegram_alerts WHERE state<>'ok'")).n,0)
})

test("Telegram errors back off without recording successful delivery or leaking exception details",async t=>{
 const {e,send,messages}=await fixture(t)
 let time=now()
 t.mock.method(Date,"now",()=>time*1000)
 await run(e,"UPDATE telegram_settings SET enabled=1")
 await run(e,"INSERT INTO servers(id,name,deadline,seen) VALUES('abc','A',1,1)")
 send.mock.mockImplementationOnce(async()=>{throw Error(e.TELEGRAM_BOT_TOKEN)})
 await maintenance(e)
 await maintenance(e)
 assert.equal(send.mock.callCount(),1)
 const settings=await one(e,"SELECT * FROM telegram_settings")
 assert.equal(settings.last_failure,time)
 assert.equal(settings.last_sent,null)
 assert.ok(!JSON.stringify(settings).includes(e.TELEGRAM_BOT_TOKEN))
 time+=300
 send.mock.mockImplementationOnce(async()=>Response.json({ok:false}))
 await maintenance(e)
 assert.deepEqual(await all(e,"SELECT * FROM telegram_alerts"),[])
 time+=300
 await maintenance(e)
 time+=3600
 await maintenance(e)
 assert.deepEqual(messages.map(x=>x.body.text),["ContiNET\nServer abc: offline"])
})
