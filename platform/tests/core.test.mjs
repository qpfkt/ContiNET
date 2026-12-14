import {DatabaseSync} from "node:sqlite"
import {readFileSync,readdirSync} from "node:fs"
import {test} from "node:test"
import assert from "node:assert/strict"
import {app,maintenance} from "../index.mjs"
import {token,otp,digest,open,seal} from "../crypto.mjs"
import {record,buy,renewals} from "../billing.mjs"
import {litecoin,solana} from "../watcher.mjs"
import {month,links} from "../fleet.mjs"
import {one,run,now} from "../lib.mjs"
function setup(){
 const db=new DatabaseSync(":memory:")
 for(const file of readdirSync(new URL("../migrations/",import.meta.url)).filter(f=>f.endsWith(".sql")).sort())
   db.exec(readFileSync(new URL("../migrations/"+file,import.meta.url),"utf8"))
 db.exec("DELETE FROM audit")
 db.exec("UPDATE registration SET public=1")
 const env={SUB_ORIGIN:"https://sub.test",PUBLIC_ORIGIN:"https://www.test",ADMIN_ORIGIN:"https://admin.test",PANEL_ORIGIN:"https://panel.test",TURNSTILE_SECRET:token(),MASTER_KEY:token(),PEPPER:token(),BOOTSTRAP:token(),LTC_ADDRESS:"fixture",DB:{
 prepare:sql=>({bind:(...args)=>{const s=db.prepare(sql);return {first:()=>s.get(...args),all:()=>({results:s.all(...args)}),run:()=>({meta:s.run(...args)})}}}),
 batch:queries=>{db.exec("BEGIN");try{const result=queries.map(q=>q.run());db.exec("COMMIT");return result}catch(err){db.exec("ROLLBACK");throw err}}
 }}
 const call=(path,body,cookie="",origin=env.PANEL_ORIGIN)=>app.request(origin+path,{method:body?"POST":"GET",headers:{origin,"X-VPN":"1","Content-Type":"application/json",cookie,Authorization:cookie},body:body&&JSON.stringify(body)},env)
 return {env,call,db}
}

test("payment methods are listed only when their complete network configuration exists",async()=>{
 const {env,call,db}=setup()
 env.PAYMENTS="enabled"
 env.TRON_ADDRESS="tron-address"
 env.SOL_ADDRESS="sol-address"
 env.LTC_ADDRESS="ltc-address"
 env.TRON_CONTRACT="tron-contract"
 env.SOL_USDT_MINT="usdt-mint"
 const response=await call("/api/config",null,"",env.PUBLIC_ORIGIN)
 assert.equal(response.status,200)
 assert.deepEqual((await response.json()).coins,["TRON_USDT","LTC","SOL","SOL_USDT"])
 env.TRON_CONTRACT=undefined
 env.SOL_USDT_MINT=undefined
 const incomplete=await call("/api/config",null,"",env.PUBLIC_ORIGIN)
 assert.deepEqual((await incomplete.json()).coins,["LTC","SOL"])
})
function fixture(db){
 db.exec("INSERT INTO users(id,username,role,password,created) VALUES('u','Demo','customer','hash',1); INSERT INTO plans VALUES('p','Example',500,30,1024,2,1)")
}
const cookie=r=>r.headers.get("set-cookie").split(";")[0]
test("signup, recovery code rotation, session invalidation and role boundaries",async t=>{
 const {call,env,db}=setup()
 t.mock.method(globalThis,"fetch",async()=>Response.json({success:true,hostname:"panel.test"}))
 const b={username:"example",password:token(),challenge:"challenge"}
 const r=await call("/api/signup",b);assert.equal(r.status,200)
 const code=(await r.json()).recovery
 assert.notEqual(db.prepare("SELECT recovery FROM users").get().recovery,code)
 assert.equal((await call("/api/servers",{name:"x"},cookie(r))).status,403)
 assert.equal((await call("/api/me",null,cookie(r),env.ADMIN_ORIGIN)).status,403)
 const next=await call("/api/recover",{...b,code,password:token()})
 assert.equal(next.status,200)
 assert.equal((await call("/api/recover",{...b,code})).status,401)
 assert.equal((await call("/api/me",null,cookie(r))).status,401)
 assert.equal((await call("/api/me",null,cookie(next))).status,200)
 assert.equal((await call("/api/logout",{},cookie(next))).status,200)
 assert.equal((await call("/api/me",null,cookie(next))).status,401)
})
test("owner bootstrap, TOTP replay rejection, audit and one-time enrollment",async t=>{
 const {env,call,db}=setup()
 t.mock.method(globalThis,"fetch",async()=>Response.json({success:true,hostname:"admin.test"}))
 const secret="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",step=Math.floor(now()/30)
 const b={username:"owner",key:env.BOOTSTRAP,password:token(),secret,otp:await otp(secret,step),challenge:"ok"}
 const post=(path,b,key)=>call(path,b,key,env.ADMIN_ORIGIN)
 assert.equal((await post("/api/bootstrap",b)).status,200)
 assert.equal((await post("/api/bootstrap",b)).status,409)
 assert.equal((await post("/api/login",b)).status,401)
 db.exec("UPDATE users SET last_step=-1")
 const session=await post("/api/login",{...b,otp:await otp(secret,Math.floor(now()/30))})
 assert.equal(session.status,200)
 const invite=(await (await post("/api/servers",{name:"Demo"},cookie(session))).json()).invite
 assert.equal(db.prepare("SELECT count(*) n FROM audit").get().n,2)
 const key=token()
 assert.equal((await post("/agent/register",{key,invite})).status,200)
 assert.equal((await post("/agent/register",{key,invite})).status,403)
 const l={id:"all",token:token(16),name:"Legacy",bytes:1000,limit:2,day:1,nodes:["Test"],auto:true,period:month(1),used:100,devices:[],urls:["vless://fixture"]}
 const sync=()=>post("/agent/sync",{links:[l],nodes:[{name:"Test"}],healthy:true,version:"1"},key)
 const r=await sync();assert.equal(r.status,200)
 assert.equal((await r.json()).settings[0].token,l.token)
 assert.equal((await sync()).status,200)
 const sub=await call("/s/"+l.token,null,"",env.SUB_ORIGIN)
 assert.equal(atob(await sub.text()),"REMARKS=ContiNET\nvless://fixture\n")
 assert.match(sub.headers.get("Subscription-Userinfo"),/download=100;/)
 assert.equal(db.prepare("SELECT count(*) n FROM links").get().n,1)
 await maintenance(env)
})
test("settlement is exact, idempotent and late-safe; purchases are atomic",async()=>{
 const {env,db}=setup();fixture(db)
 await run(env,"INSERT INTO requests(id,uid,coin,address,units,cents,created,expires) VALUES('r','u','LTC','fixture',123,500,1,3601)")
 const t={coin:"LTC",address:"fixture",units:123,tx:"transaction",output:0,observed:5000,final:true}
 await assert.rejects(record(env,{...t,final:false}))
 await assert.rejects(record(env,{...t,address:"different"}))
 await record(env,{...t,tx:"wrong",units:124})
 const user=()=>one(env,"SELECT * FROM users WHERE id='u'")
 assert.equal((await user()).balance,0)
 await record(env,t);await record(env,t)
 assert.equal((await user()).balance,0)
 const onTime={...t,tx:"timely",observed:3600}
 await record(env,onTime);await record(env,onTime)
 const before=await user();assert.equal(before.balance,500)
 db.exec(`INSERT INTO servers(id,name,deadline,seen,credential,guard_ok,report) VALUES('s','Demo',0,unixepoch(),'key',1,'sealed');
 INSERT INTO links(id,uid,token,secret,name) VALUES('l','u','link','secret','Demo');
 INSERT INTO assignments(server,link,local_id,payload) VALUES('s','l','l','sealed')`)
 await buy(env,before,"p",true)
 await assert.rejects(buy(env,before,"p",true))
 assert.equal((await user()).balance,0)
 db.exec("UPDATE users SET expires=1")
 await renewals(env);assert.equal((await user()).expires,1)
 db.exec("UPDATE users SET balance=500")
 await renewals(env);assert.ok((await user()).expires>now())
 assert.equal((await user()).balance,0)
})
test("chain adapters reject failed transactions, insufficient depth and foreign mints",()=>{
 const e={LTC_ADDRESS:"to",SOL_ADDRESS:"receiver",SOL_USDC_MINT:"mint"}
 const tx={confirmed:"2026-01-01",block_hash:"b",double_spend:false,confirmations:5,outputs:[{addresses:["to"],value:123}]}
 assert.deepEqual(litecoin(e,tx),[])
 assert.equal(litecoin(e,{...tx,confirmations:6})[0].units,123)
 const sol={blockTime:123,transaction:{signatures:["sig"],message:{accountKeys:[]}},meta:{err:null,preBalances:[0],postTokenBalances:[{accountIndex:0,mint:"wrong",owner:"receiver",uiTokenAmount:{amount:"100",decimals:6}}]}}
 assert.deepEqual(solana(e,sol,"sig"),[])
 sol.meta.postTokenBalances[0].mint="mint"
 assert.equal(solana(e,sol,"sig")[0].units,100)
 sol.meta.err={};assert.deepEqual(solana(e,sol,"sig"),[])
})
test("encrypted data cannot be moved between records",async()=>{
 const {env}=setup();const v=await seal(env,"a",{test:true})
 await assert.rejects(open(env,"b",v));assert.deepEqual(await open(env,"a",v),{test:true})
})
test("payment ticket stays private, reaches support and never mints credit",async()=>{
 const {env,db,call}=setup();fixture(db)
 const keys={}
 for(const [id,role] of [["u","customer"],["other","customer"],["help","support"]]){
 if(id!=="u")db.prepare("INSERT INTO users(id,username,role,password,created) VALUES(?,?,?,'hash',1)").run(id,id,role)
 const key=token();keys[id]="__Host-continet="+key
 db.prepare("INSERT INTO sessions VALUES(?,?,1,?)").run(await digest(key),id,now()+60)
 }
 const request=(id,path="",body)=>call("/api/tickets"+path,body,keys[id],id==="help"?env.ADMIN_ORIGIN:env.PANEL_ORIGIN)
 const r=await request("u","",{subject:"Pay another way",category:"payment",cents:1250,body:"Which methods can I use?"})
 const path="/"+(await r.json()).id
 assert.equal((await request("other",path)).status,404)
 assert.equal((await request("other",path,{action:"close"})).status,404)
 assert.equal((await (await request("other")).json()).length,0)
 const inbox=await (await request("help")).json()
 assert.equal(inbox[0].cents,1250);assert.equal(inbox[0].status,"open")
 await request("help",path,{action:"reply",body:"We can discuss alternatives here."})
 let item=await (await request("u",path)).json()
 assert.equal(item.status,"answered");assert.equal(item.messages.length,2)
 await request("u",path,{action:"reply",body:"Thanks"})
 assert.equal((await (await request("help",path)).json()).status,"open")
 await request("help",path,{action:"close"})
 assert.equal((await request("u",path,{action:"reply",body:"test"})).status,409)
 await request("u",path,{action:"reopen"})
 assert.equal((await (await request("help",path)).json()).status,"open")
 assert.equal(db.prepare("SELECT balance FROM users WHERE id='u'").get().balance,0)
 assert.equal(db.prepare("SELECT count(*) n FROM audit").get().n,2)
 assert.equal((await call("/api/adjust",{uid:"u",cents:1000,reason:"test"},keys.help,env.ADMIN_ORIGIN)).status,403)
})
test("invite-only registration is atomic, audited and reversible",async t=>{
 const {db,env,call}=setup()
 t.mock.method(globalThis,"fetch",async()=>Response.json({success:true,hostname:"panel.test"}))
 db.exec("UPDATE registration SET public=0; INSERT INTO users(id,username,role,password,created) VALUES('owner','owner','owner','x',1)")
 const key=token()
 db.prepare("INSERT INTO sessions VALUES(?,?,1,?)").run(await digest(key),"owner",now()+600)
 const admin=(path,b)=>call("/api/"+path,b,"__Host-continet="+key,env.ADMIN_ORIGIN)
 const signup=(username,invite)=>call("/api/signup",{username,password:token(),challenge:"ok",invite})
 assert.equal((await signup("missing")).status,403)
 assert.throws(()=>fixture(db),/invitation required/)
 const issue=async()=>await (await admin("invites",{days:7})).json()
 const first=await issue()
 await admin("invites/"+first.id+"/revoke",{})
 assert.equal((await signup("revoked",first.code)).status,403)
 const expired=await issue()
 db.prepare("UPDATE invites SET expires=1 WHERE id=?").run(expired.id)
 assert.equal((await signup("expired",expired.code)).status,403)
 const valid=await issue()
 const results=await Promise.all([signup("one",valid.code),signup("two",valid.code)])
 assert.deepEqual(results.map(r=>r.status).sort(),[200,403])
 assert.equal((await signup("third",valid.code)).status,403)
 const history=await (await admin("invites")).json()
 assert.equal(history.codes.filter(c=>c.used_at).length,1)
 assert.ok(!JSON.stringify(history).includes(valid.code))
 await admin("registration",{publicSignup:true})
 assert.equal((await signup("public")).status,200)
 await admin("registration",{publicSignup:false})
 assert.equal((await signup("private")).status,403)
 assert.equal(db.prepare("SELECT count(*) n FROM audit").get().n,6)
})
test("owner-only wallet editing and standard plan",async()=>{
 const {env,call,db}=setup()
 const p=db.prepare("SELECT * FROM plans WHERE id='standard'").get()
 assert.deepEqual([p.cents,p.days,p.bytes,p.devices],[500,30,400*2**30,3])
 const address=await syntheticAddress(65)
 for(const role of ["admin","support","owner"]){
 const key=token()
 db.prepare("INSERT INTO users(id,username,role,password,created) VALUES(?,?,?,'x',1)").run(role,role,role)
 db.prepare("INSERT INTO sessions VALUES(?,?,1,?)").run(await digest(key),role,now()+60)
 const save=confirm=>call("/api/wallets",{network:"TRON",address,confirm},"__Host-continet="+key,env.ADMIN_ORIGIN)
 assert.equal((await save(address)).status,role==="owner"?200:403)
 if(role==="owner")assert.equal((await save("different")).status,400)
 }
 assert.equal(db.prepare("SELECT count(*) n FROM wallets").get().n,1)
})

import {base58,decode,validAddress} from "../addresses.mjs"
async function syntheticAddress(version){
 const payload=crypto.getRandomValues(new Uint8Array(21))
 payload[0]=version
 const sha=d=>crypto.subtle.digest("SHA-256",d)
 return base58([...payload,...new Uint8Array(await sha(await sha(payload))).slice(0,4)])
}
test("wallet networks, checksum failures and leading-zero references",async()=>{
 for(const [network,v] of [["TRON",65],["LTC",48],["LTC",50]]){
 const value=await syntheticAddress(v)
 assert.equal(await validAddress(network,value),true)
 assert.equal(await validAddress(network,value.slice(0,-1)+(value.endsWith("1")?"2":"1")),false)
 assert.equal(await validAddress(network==="TRON"?"LTC":"TRON",value),false)
 }
 const bytes=new Uint8Array(32);bytes[31]=1
 assert.deepEqual(decode(base58(bytes)),bytes)
 assert.equal(await validAddress("SOL",base58(bytes)),true)
 assert.equal(await validAddress("SOL","1".repeat(32)),false)
})

test("renewals drain multiple pages, back off a failing account and respect opt-out",async t=>{
 const {db,env}=setup()
 const time=now()
 t.mock.method(Date,"now",()=>time*1000)
 const errors=t.mock.method(console,"error",()=>{})
 db.exec(`INSERT INTO servers(id,name,deadline,credential,seen,report,guard_ok)
 VALUES('s','Server',1,'credential',${time},'report',1)`)
 for(let i=0;i<19;i++){
  const id="user"+i
  db.prepare("INSERT INTO users(id,username,password,created,role,plan,renew,expires,balance) VALUES(?,?,'x',1,'customer','standard',1,?,500)").run(id,id,i)
  db.prepare("INSERT INTO links(id,uid,name,token,secret) VALUES(?,?,'Personal',?,'secret')").run(id,id,id)
  db.prepare("INSERT INTO assignments(server,link,local_id,payload) VALUES('s',?,?,'payload')").run(id,id)
 }
 db.exec(`CREATE TRIGGER simulate_failure BEFORE INSERT ON purchases WHEN NEW.uid='user0'
 BEGIN SELECT RAISE(ABORT,'private account details'); END;`)
 assert.deepEqual(await renewals(env),{attempted:16,failed:1})
 assert.equal(db.prepare("SELECT count(*) n FROM purchases").get().n,15)
 assert.equal(db.prepare("SELECT retry_at FROM renewal_retries").get().retry_at,time+60)
 assert.deepEqual(errors.mock.calls.at(-1).arguments,[{event:"renewals.deferred",attempted:16,failed:1}])
 assert.deepEqual(await renewals(env),{attempted:3,failed:0})
 assert.equal(db.prepare("SELECT count(*) n FROM purchases").get().n,18)
 db.exec("UPDATE renewal_retries SET retry_at=0")
 await renewals(env)
 assert.equal(db.prepare("SELECT retry_at FROM renewal_retries").get().retry_at,time+120)
 db.exec("UPDATE users SET renew=0 WHERE id='user0'")
 assert.equal(db.prepare("SELECT count(*) n FROM renewal_retries").get().n,0)
 assert.deepEqual(await renewals(env),{attempted:0,failed:0})
})

test("maintenance isolates failures and never logs raw exceptions or subscription URLs",async t=>{
 const {db,env,call}=setup()
 const logs=t.mock.method(console,"error",()=>{})
 db.exec("DROP TABLE renewal_retries")
 env.TELEGRAM_BOT_TOKEN="123:mock"
 env.TELEGRAM_CHAT_ID="123"
 db.exec("UPDATE telegram_settings SET enabled=1,last_sent=1,retry_at=1")
 await assert.rejects(maintenance(env),/Maintenance incomplete/)
 assert.equal(db.prepare("SELECT retry_at FROM telegram_settings").get().retry_at,0)
 // A synthetic error must not include the request path in logs.
 t.mock.method(env.DB,"prepare",()=>{throw Error("private database detail")})
 const response=await call("/s/private-subscription-token",null,"",env.SUB_ORIGIN)
 assert.equal(response.status,500)
 assert.deepEqual(logs.mock.calls.map(x=>x.arguments[0]).filter(x=>typeof x==="object"),[
  {event:"renewals.batch_fallback"},{event:"renewals.failed"},{event:"subscription.failure",status:500}
 ])
})

test("the portal distinguishes a pending checkout from an active paid link",async()=>{
 const {env,db,call}=setup();fixture(db)
 const customerKey=token(),serverKey=token(),session="__Host-continet="+customerKey
 await run(env,"INSERT INTO sessions VALUES(?,?,1,?)",await digest(customerKey),"u",now()+600)
 await run(env,"UPDATE users SET balance=500 WHERE id='u'")
 const purchase=()=>call("/api/buy",{plan:"p",renew:false},session)
 const account=async()=>await (await call("/api/me",null,session)).json()
 assert.equal((await purchase()).status,503)
 await run(env,"INSERT INTO servers(id,name,credential,deadline) VALUES('s','Demo',?,0)",await digest(serverKey))
 const sync=async links=>{
   const r=await call("/agent/sync",{links,healthy:true,nodes:[{name:"Demo"}]},serverKey,env.ADMIN_ORIGIN)
   assert.equal(r.status,200)
   return r.json()
 }
 await sync([])
 const response=await purchase()
 assert.equal(response.status,202)
 assert.equal((await response.json()).pending,true)
 const pending=await account()
 assert.equal(pending.pending.cents,500)
 assert.equal(pending.balance,500)
 assert.equal(pending.expires,0)
 const [r]=(await sync([])).settings
 await sync([{...r,devices:[],nodes:["Demo"],urls:["vless://demo"],used:0}])
 const active=await account()
 assert.ok(!active.pending)
 assert.equal(active.balance,0)
 assert.ok(active.expires>now())
 assert.equal(active.plan,"p")
})

test("bulk renewals charge ready accounts once and leave the backlog for later ticks",async()=>{
 const {db,env}=setup()
 db.exec(`INSERT INTO servers(id,name,deadline,credential,seen,report,guard_ok)
 VALUES('s','Server',1,'credential',unixepoch(),'report',1);
 WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<120)
 INSERT INTO users(id,username,password,created,role,plan,renew,expires,balance)
 SELECT 'u'||n,'user'||n,'x',1,'customer','standard',1,n,1000 FROM ids;
 INSERT INTO links(id,uid,name,token,secret) SELECT id,id,'Personal',id,'secret' FROM users;
 INSERT INTO assignments(server,link,local_id,payload) SELECT 's',id,id,'payload' FROM users;`)
 const first=await renewals(env)
 assert.equal(first.failed,0)
 assert.ok(first.attempted>=100&&first.attempted<120)
 await renewals(env)
 assert.equal(db.prepare("SELECT count(*) n FROM purchases").get().n,120)
 assert.equal(db.prepare("SELECT count(*) n FROM users WHERE balance=500 AND expires>unixepoch()").get().n,120)
 assert.deepEqual(await renewals(env),{attempted:0,failed:0})
})

test("queued moves and renames compose before agent acknowledgement without leaking proxy credentials",async()=>{
 const {env,db,call}=setup()
 const key=token(),origin=env.ADMIN_ORIGIN,cookie="__Host-continet="+key
 db.exec("INSERT INTO users(id,username,role,password,created) VALUES('owner','owner','owner','x',1)")
 db.prepare("INSERT INTO sessions VALUES(?,?,1,?)").run(await digest(key),"owner",now()+600)
 const nodes=["Japan","Turkey","USA"].map(name=>({name}))
 db.prepare("INSERT INTO servers(id,name,deadline,seen,report) VALUES('t','Tokyo',1,?,?)").run(now(),await seal(env,"t",{nodes,links:[]}))
 const send=(path,body)=>call("/api/servers/t/command",{path,method:"POST",body},cookie,origin)
 const read=async()=>{const r=await call("/api/me",null,cookie,origin);assert.equal(r.status,200);return (await r.json()).servers[0]}
 assert.equal((await send("nodes/USA",{name:"bad/name"})).status,400)
 assert.equal((await send("nodes-order",{names:["Japan","USA","Turkey"]})).status,200)
 assert.equal((await send("nodes-order",{names:["USA","Japan","Turkey"]})).status,200)
 assert.equal((await send("nodes/USA",{name:"Boston",proxy:"private-credential"})).status,200)
 const s=await read()
 assert.equal(s.pendingCommands,3)
 assert.deepEqual(s.report.nodes.map(x=>x.name),["Boston","Japan","Turkey"])
 assert.equal(s.queue,undefined)
 assert.ok(!JSON.stringify(s).includes("private-credential"))
 db.exec("UPDATE commands SET status='failed',body=''")
 const after=await read()
 assert.equal(after.pendingCommands,0)
 assert.equal(after.lastCommand,"failed")
 assert.deepEqual(after.report.nodes,nodes)
})

import {projectLocations} from "../location-order.mjs"
test("moving automatic locations renumbers duplicates, protecting custom names and matching stats",()=>{
 const nodes=[
  {name:"USA-1",base:"USA",auto:true,key:1},
  {name:"USA-2",base:"USA",auto:false,key:2},
  {name:"USA-3",base:"USA",auto:true,key:3}
 ]
 const ordered=projectLocations({nodes,health:[{name:"USA-3",samples:[]}]},{method:"POST",path:"nodes-order",body:{names:["USA-3","USA-2","USA-1"]}})
 assert.deepEqual(ordered.nodes.map(n=>[n.name,n.key]),[["USA-1",3],["USA-2",2],["USA-3",1]])
 assert.equal(ordered.health[0].name,"USA-1")
 const reset=projectLocations(ordered,{method:"POST",path:"nodes/USA-2",body:{name:""}})
 assert.equal(reset.nodes[1].auto,true)
})
test("partial server refresh excludes billing, customer and subscription data",async()=>{
 const {env,call,db}=setup(),key=token()
 db.exec("INSERT INTO users(id,username,role,password,created) VALUES('a','admin','owner','x',1)")
 db.prepare("INSERT INTO sessions VALUES(?,?,1,?)").run(await digest(key),"a",now()+600)
 const data=await (await call("/api/me?view=Servers",null,"__Host-continet="+key,env.ADMIN_ORIGIN)).json()
 assert.deepEqual(Object.keys(data).sort(),["role","servers","telegram","username"])
})

test("shared and customer links are scoped independently and staff permissions apply",async()=>{
 const {env,call,db}=setup()
 const sessions={}
 for(const [id,role] of [["a","admin"],["s","support"],["one","customer"],["two","customer"]]){
  const key=token()
  db.prepare("INSERT INTO users(id,username,role,password,created) VALUES(?,?,?,'x',1)").run(id,id,role)
  db.prepare("INSERT INTO sessions VALUES(?,?,1,?)").run(await digest(key),id,now()+600)
  sessions[id]="__Host-continet="+key
 }
 const admin=(path,body,id="a")=>call(path,body,sessions[id],env.ADMIN_ORIGIN)
 for(const uid of [null,"one","two","one"])assert.equal((await admin("/api/links",{name:uid||"Shared",uid})).status,200)
 const path="/api/me?view=Links"
 const shared=await (await admin(path)).json()
 assert.deepEqual(shared.links.map(l=>l.uid),[null])
 const profile=await (await admin(path+"&customer=one")).json()
 assert.deepEqual(profile.links.map(l=>l.uid),["one","one"])
 assert.ok(profile.links.every(l=>Array.isArray(l.assignments)))
 assert.equal((await (await admin(path+"&customer=one",null,"s")).json()).links,undefined)
 const own=await (await call("/api/me?view=Overview&customer=one",null,sessions.two)).json()
 assert.deepEqual(own.links.map(l=>l.uid),["two"])
 assert.equal(own.links[0].assignments,undefined)
})

test("customer node preferences filter only their feed and follow renamed, reordered locations",async()=>{
 const {env,db,call}=setup()
 fixture(db)
 db.exec(`INSERT INTO users(id,username,role,password,created) VALUES('other','other','customer','hash',1);
 UPDATE users SET expires=unixepoch()+3600;`)
 const sessions={}
 for(const id of ["u","other"]){
   const key=token()
   await run(env,"INSERT INTO sessions VALUES(?,?,1,?)",await digest(key),id,now()+600)
   sessions[id]="__Host-continet="+key
 }
 await run(env,"INSERT INTO links(id,uid,name,token,secret) VALUES('l','u','Demo',?,?)",await digest("demo"),await seal(env,"l","demo"))
 const assign=async(server,urls)=>{
   await run(env,"INSERT OR REPLACE INTO assignments(server,link,local_id,selection,payload) VALUES(?,'l','l',?,?)",
    server,JSON.stringify(urls.filter(x=>x.startsWith("vless")).map(x=>x.split("#")[1])),await seal(env,server+":l",urls))
 }
 for(const id of ["a","b"]){
   await run(env,"INSERT INTO servers(id,name,credential,deadline,seen,guard_ok,report) VALUES(?,?,?,0,unixepoch(),1,?)",
    id,id,id,await seal(env,id,{health:[],links:[]}))
 }
 const pair=(id,name)=>["vless://"+id+"@example.org#"+name,"hysteria2://pass"+id+"@example.org#"+name+"-HY2"]
 await assign("a",[...pair("one","First"),...pair("two","Second")])
 await assign("b",pair("one","Third"))
 db.exec("UPDATE servers SET seen=0 WHERE id='b'")
 const request=(body,id="u")=>call("/api/links/l/nodes",body,sessions[id])
 const list=async()=> (await (await request()).json()).nodes
 const feed=async()=>atob(await (await call("/s/demo",null,"",env.SUB_ORIGIN)).text())
 assert.equal((await request(null,"other")).status,404)
 assert.equal((await request({disabled:[]},"other")).status,404)
 const nodes=await list()
 const [first,second,third]=nodes
 assert.deepEqual(nodes.map(n=>n.online),[true,true,false])
 assert.notEqual(first.id,third.id)
 assert.deepEqual(Object.keys(first).sort(),["id","name","online","selected","server"])
 assert.equal((await request({disabled:["unknown"]})).status,400)
 assert.equal((await request({disabled:[first.id,second.id]})).status,409)
 assert.equal((await request({disabled:[first.id]})).status,200)
 assert.equal(await feed(),"REMARKS=ContiNET\n"+pair("two","Second").join("\n")+"\n")
 await assign("a",[...pair("two","Second"),...pair("one","Renamed")])
 assert.deepEqual((await list())[1],{...first,name:"Renamed",selected:false})
 assert.doesNotMatch(await feed(),/Renamed/)
 assert.equal((await request({disabled:[]})).status,200)
 assert.match(await feed(),/Renamed-HY2/)
 await run(env,"UPDATE servers SET report=? WHERE id='a'",await seal(env,"a",{
   health:[{name:"Second",samples:[[now(),0]]}],links:[]
 }))
 assert.equal((await list())[0].online,false)
 assert.equal((await request({disabled:[first.id]})).status,409)
 const rotate=(id,action="rotate")=>call("/api/links/l",{action},sessions[id])
 assert.equal((await rotate("other")).status,404)
 assert.equal((await rotate("u","reset-usage")).status,403)
 assert.equal((await rotate("u","delete")).status,403)
 db.exec("UPDATE assignments SET used=55")
 assert.equal((await rotate("u")).status,200)
 assert.equal((await call("/s/demo",null,"",env.SUB_ORIGIN)).status,404)
 const [fresh]=await links(env,"u")
 assert.notEqual(fresh.url,env.SUB_ORIGIN+"/s/demo")
 assert.equal(db.prepare("SELECT sum(used) n FROM assignments WHERE payload IS NULL").get().n,110)
 assert.equal(db.prepare("SELECT count(*) n FROM audit WHERE action='link.rotate' AND actor='u'").get().n,1)
 db.exec("UPDATE users SET expires=1")
 assert.equal((await request()).status,404)
})

test("migration keeps existing traffic through January 1 and prepayment resets only at the paid boundary",async()=>{
 const {env,db}=setup()
 fixture(db)
 db.exec("DROP VIEW quota_links; DROP TRIGGER purchase_term; DROP TABLE quota_terms")
 let clock=Date.UTC(2026,11,13,7,8,9)/1000
 db.function("unixepoch",()=>clock)
 const start=clock,end=start+30*86400
 db.exec(`UPDATE users SET balance=1500;
 INSERT INTO purchases VALUES('first','u','p',0,unixepoch(),1);
 INSERT INTO servers(id,name,deadline) VALUES('a','A',0),('b','B',0)`)
 await run(env,"INSERT INTO links(id,uid,name,token,secret) VALUES('l','u','Plan','hash',?)",await seal(env,"l","demo"))
 for(const id of ["a","b"])await run(env,"INSERT INTO assignments(server,link,local_id,period,used) VALUES(?,'l','l',?,80)",id,month(1,start))
 db.exec(readFileSync(new URL("../migrations/0010.sql",import.meta.url),"utf8"))
 const check=async(used,next)=>{
  const [l]=await links(env,"u")
  assert.deepEqual([l.used,l.nextReset],[used,next])
 }
 await check(160,end)
 clock=Date.UTC(2027,0,1)/1000
 await check(160,end)
 db.exec("INSERT INTO purchases SELECT 'second',id,plan,expires,unixepoch(),1 FROM users WHERE id='u'")
 await check(160,end)
 clock=end-1
 await check(160,end)
 clock=end
 await check(0,end+30*86400)
 await run(env,"UPDATE assignments SET period=?, used=11 WHERE server='a'",end)
 await check(11,end+30*86400)
 clock=end+31*86400
 db.exec("INSERT INTO purchases SELECT 'third',id,plan,expires,unixepoch(),1 FROM users WHERE id='u'")
 await check(0,clock+30*86400)
})
