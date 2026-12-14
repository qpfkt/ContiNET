import {DatabaseSync} from "node:sqlite"
import {readFileSync} from "node:fs"
import {test} from "node:test"
import assert from "node:assert/strict"
import {Hono} from "hono"
import {token, digest, open} from "../crypto.mjs"
import {buy} from "../billing.mjs"
import {adminFleet, publicFleet, links, month, remoteSeats} from "../fleet.mjs"

function fixture(){
  const db=new DatabaseSync(":memory:")
  db.exec(readFileSync(new URL("../migrations/0001.sql",import.meta.url),"utf8"))
  db.exec(readFileSync(new URL("../migrations/0007.sql",import.meta.url),"utf8"))
  db.exec(readFileSync(new URL("../migrations/0009.sql",import.meta.url),"utf8"))
  db.exec(readFileSync(new URL("../migrations/0010.sql",import.meta.url),"utf8"))
  const env={SUB_ORIGIN:"https://sub.example",MASTER_KEY:token(),DB:{
    prepare:sql=>({bind:(...args)=>{
      const s=db.prepare(sql)
      return {first:()=>s.get(...args),all:()=>({results:s.all(...args)}),run:()=>({meta:s.run(...args)})}
    }}),
    batch:queries=>{
      db.exec("BEGIN")
      try{
        const result=queries.map(q=>q.run())
        db.exec("COMMIT")
        return result
      }catch(err){db.exec("ROLLBACK");throw err}
    }
  }}
  const app=new Hono()
  publicFleet(app)
  app.use("/api/*",async(c,next)=>{c.set("user",{id:"owner",role:"owner"});await next()})
  adminFleet(app)
  const call=(path,body,key="")=>app.request("https://sub.example"+path,{
    method:body?"POST":"GET",headers:{"Content-Type":"application/json",Authorization:key},
    body:body&&JSON.stringify(body)
  },env)
  async function server(name){
    const {id,invite}=await (await call("/api/servers",{name})).json()
    const key=token()
    const r=await call("/agent/register",{invite,key})
    assert.equal(r.status,200)
    return {id,key,sync:async(links=[],ack={})=>{
      const r=await call("/agent/sync",{nodes:[{name}],healthy:true,links,...ack},key)
      assert.equal(r.status,200)
      return r.json()
    }}
  }
  return {call,env,server,db}
}

test("cross-server usage is idempotent, enforced and reset without stale restoration",async()=>{
  const {server,env,call,db}=fixture()
  const a=await server("A"),b=await server("B")
  await a.sync()
  await b.sync()
  await call("/api/links",{name:"Family"})
  const [{id}]=await links(env)
  const path="/api/links/"+id
  await call(path,{name:"Family",enabled:true,day:1,devices:1,bytes:100})
  const [sa,sb]=await Promise.all([a.sync(),b.sync()])
  const first=sa.settings[0],second=sb.settings[0]
  assert.equal(first.token,second.token)
  const row=(r,used,address)=>({...r,used,devices:[address],urls:["vless://"+address],period:month(1),nodes:["Local"]})
  const left=row(first,60,"192.0.2.1"),right=row(second,41,"192.0.2.2")
  await a.sync([left])
  const x=await b.sync([right])
  assert.equal(x.settings[0].peerBytes,60)
  const y=await a.sync([left])
  assert.equal(y.settings[0].peerBytes,41)
  const [info]=await links(env)
  assert.equal(info.used,101)
  assert.equal(info.assignments.length,2)
  const r=await call("/s/"+first.token)
  assert.match(r.headers.get("Subscription-Userinfo"),/download=101; total=100/)
  const body=atob(await r.text())
  assert.match(body,/vless:\/\/192.0.2.1/)
  assert.match(body,/vless:\/\/192.0.2.2/)
  assert.ok(!db.prepare("SELECT report FROM servers LIMIT 1").get().report.includes("192.0.2."))
  await call(path,{action:"reset-usage"})
  const reset=await a.sync([left])
  assert.equal(reset.settings[0].epoch,1)
  assert.equal((await links(env))[0].used,0)
  await call(path,{action:"rotate"})
  await a.sync([left])
  assert.equal((await call("/s/"+first.token)).status,404)
  assert.equal((await call("/s/"+(await b.sync()).settings[0].token)).status,503)
})

test("manual country selection survives a stale report and command payloads are erased on ACK",async()=>{
  const {server,env,call,db}=fixture()
  const a=await server("A")
  await a.sync()
  await call("/api/links",{name:"Private"})
  const [{id}]=await links(env)
  const stale=(await a.sync()).settings[0]
  const path="/api/links/"+id
  await call(path,{action:"assign",nodes:["A"],server:a.id,auto:true})
  const next=(await a.sync([{...stale,nodes:["B"],urls:["vless://B"],used:0,devices:[]}])).settings[0]
  assert.deepEqual(next.nodes,["A"])
  assert.notEqual(next.selection,stale.selection)
  assert.equal((await call("/s/"+stale.token)).status,503)
  const value=token()
  const command=await (await call("/api/servers/"+a.id+"/command",{path:"nord/login",method:"POST",body:{pass:value}})).json()
  assert.ok(!db.prepare("SELECT body FROM commands").get().body.includes(value))
  assert.equal((await a.sync()).commands[0].body.pass,value)
  assert.deepEqual((await a.sync([],{done:[command.id]})).commands,[])
  assert.equal(db.prepare("SELECT body FROM commands").get().body,"")
  assert.equal((await call("/agent/sync",{nodes:[],links:[]},await digest(a.key))).status,403)
})

test("device reservations prefer active incumbents and deduplicate roaming devices",()=>{
  const report=(id,ip,since,idle)=>({id,links:[{link:"family",devices:[ip],since:[since],idle:[idle]}]})
  const a=report("a","192.0.2.1",10,1)
  const b=report("b","192.0.2.2",20,2)
  assert.deepEqual(remoteSeats([a,b],"a","family",1),[])
  assert.deepEqual(remoteSeats([a,b],"b","family",1),["192.0.2.1"])
  a.links[0].idle[0]=11
  assert.deepEqual(remoteSeats([a,b],"a","family",1),["192.0.2.2"])
  assert.deepEqual(remoteSeats([a,b,report("c","192.0.2.2",20,1)],"a","family",1),["192.0.2.2"])
})

test("server rekey replaces the credential on the existing server row",async()=>{
 const {server,call,db}=fixture()
 const a=await server("Rekey")
 const response=await call("/api/servers/"+a.id+"/rekey",{})
 assert.equal(response.status,200)
 const invite=(await response.json()).invite
 const oldKey=a.key
 const nextKey=token()
 assert.equal((await call("/agent/register",{invite,key:nextKey})).status,200)
 assert.equal((await call("/agent/sync",{nodes:[],links:[]},oldKey)).status,403)
 const sync=await call("/agent/sync",{nodes:[],links:[]},nextKey)
 assert.equal(sync.status,200)
 assert.equal(db.prepare("SELECT count(*) n FROM servers WHERE id=?").get(a.id).n,1)
})
test("speed tests are queued for one country and reported as bounded aggregate numbers",async()=>{
  const {server,call,env,db}=fixture()
  const a=await server("Speed")
  assert.equal((await call("/api/servers/"+a.id+"/command",{path:"speed",method:"POST",body:{node:"Speed"}})).status,200)
  const {commands}=await a.sync()
  assert.deepEqual(commands.map(c=>[c.path,c.body]),[["speed",{node:"Speed"}]])
  assert.equal((await call("/api/servers/"+a.id+"/command",{path:"speed",method:"POST",body:{node:"a\nb"}})).status,400)
  assert.equal((await call("/api/servers/"+a.id+"/command",{path:"speed",body:{node:"Speed"}})).status,400)
  const at=Math.floor(Date.now()/1000)
  const sample={name:"Speed",at,down:94000000,up:12000000,latency:18,problem:"",address:"192.0.2.9"}
  await a.sync([],{speed:{running:false,job:{id:"abc123",node:"Speed",at,problem:"",address:"192.0.2.9"},results:[sample]}})
  const stored=await open(env,a.id,db.prepare("SELECT report FROM servers WHERE id=?").get(a.id).report)
  assert.deepEqual(stored.speed,{job:{id:"abc123",node:"Speed",at},running:false,
    results:[{name:"Speed",at,down:94000000,up:12000000,latency:18,problem:""}]})
  await assert.rejects(a.sync([],{speed:{running:false,job:null,results:Array.from({length:9},()=>sample)}}))
  await assert.rejects(a.sync([],{speed:{running:false,job:null,results:[{...sample,down:1.5}]}}))
  await assert.rejects(a.sync([],{speed:{running:true,job:null,results:[]}}))
})

test("server health reports are bounded and validated",async()=>{
  const {server}=fixture()
  const a=await server("Health")
  const now=Math.floor(Date.now()/1000)
  const good=await a.sync([],{health:[{name:"Health",samples:[[now,1,42],[now-60,0,null]]}]})
  assert.equal(good.revision,0)
  await assert.rejects(a.sync([],{health:[{name:"Health",samples:Array.from({length:13},()=>[now,1,1])}]}))
})

function customer(db){
  db.exec(`INSERT INTO plans VALUES('p','Plan',500,30,1250,3,1);
    INSERT INTO users(id,username,role,password,created,balance) VALUES('u','Example','customer','hash',1,1000)`)
  return ()=>db.prepare("SELECT * FROM users WHERE id='u'").get()
}

test("checkout waits for a healthy assignment and starts the subscription once",async()=>{
  const {server,env,call,db}=fixture()
  const user=customer(db)
  const unavailable=()=>assert.rejects(buy(env,user(),"p",true),e=>e.status===503)
  await unavailable()
  const a=await server("A")
  await unavailable()
  await a.sync([],{healthy:false})
  await unavailable()
  const time=Math.floor(Date.now()/1000)
  await a.sync([],{health:[{name:"A",samples:[[time-60,1,10],[time,0,null]]}]})
  await unavailable()
  await a.sync([],{health:[{name:"A",samples:[[time-60,0,null],[time,1,10]]}]})
  db.exec("UPDATE servers SET seen=unixepoch()-150")
  await unavailable()
  assert.equal(db.prepare("SELECT count(*) n FROM links").get().n,0)
  await a.sync()
  assert.deepEqual(await buy(env,user(),"p",true),{pending:true})
  await assert.rejects(buy(env,user(),"p",true),e=>e.status===409)
  const [r]=(await a.sync()).settings
  assert.equal(r.enabled,false)
  const link={...r,devices:[],nodes:["A"],urls:["vless://A"],used:0}
  await a.sync([{...link,urls:[]}])
  await a.sync([link],{healthy:false})
  assert.equal((await call("/s/"+r.token)).status,404)
  assert.equal(user().balance,1000)
  assert.equal(user().expires,0)
  db.exec("UPDATE pending_purchases SET created=created-300")
  const activated=(await a.sync([link])).settings[0]
  assert.equal(activated.enabled,true)
  assert.equal(activated.bytes,1250)
  assert.equal(activated.limit,3)
  assert.equal(activated.expires,user().expires)
  assert.ok(activated.expires>=Math.floor(Date.now()/1000)+30*86400-2)
  assert.equal((await call("/s/"+r.token)).status,200)
  await a.sync([link])
  assert.equal(user().balance,500)
  assert.equal(db.prepare("SELECT count(*) n FROM pending_purchases").get().n,0)
  assert.equal(db.prepare("SELECT count(*) n FROM purchases").get().n,1)
  assert.deepEqual(await buy(env,user(),"p",false),{pending:false})
  assert.equal(user().balance,0)
  assert.equal(user().expires,activated.expires+30*86400)
})

test("abandoned or invalidated checkout cannot debit on a delayed heartbeat",async()=>{
  for(const invalidate of ["UPDATE pending_purchases SET created=created-600","UPDATE users SET suspended=1",
    "UPDATE plans SET cents=600","UPDATE users SET balance=0","UPDATE links SET enabled=0"]){
    const {server,env,db}=fixture()
    const user=customer(db)
    const a=await server("A")
    await a.sync()
    await buy(env,user(),"p",true)
    const [r]=(await a.sync()).settings
    db.exec(invalidate)
    await a.sync([{...r,devices:[],nodes:["A"],urls:["vless://A"],used:0}])
    assert.equal(user().expires,0)
    assert.equal(db.prepare("SELECT count(*) n FROM purchases").get().n,0)
  }
})

test("stale, missing or unhealthy server payloads are removed while usage remains counted",async()=>{
  const {server,call,db}=fixture()
  const a=await server("A"),b=await server("B")
  await a.sync()
  await b.sync()
  await call("/api/links",{name:"Shared"})
  const link=async (s,name)=>({...((await s.sync()).settings[0]),devices:[],nodes:[name],urls:["vless://"+name],used:15})
  const left=await link(a,"A"),right=await link(b,"B")
  const sub=()=>call("/s/"+left.token)
  await a.sync([left])
  await b.sync([right])
  db.prepare("UPDATE servers SET seen=unixepoch()-150 WHERE id=?").run(a.id)
  const result=await sub()
  assert.equal(atob(await result.text()),"REMARKS=ContiNET\nvless://B\n")
  assert.match(result.headers.get("Subscription-Userinfo"),/download=30;/)
  await b.sync([right],{healthy:false})
  assert.equal((await sub()).status,503)
  await a.sync()
  assert.equal((await sub()).status,503)
  await a.sync([left])
  assert.equal((await sub()).status,200)
  await call("/api/servers/"+a.id+"/rekey",{})
  assert.equal((await sub()).status,503)
})

test("simultaneous first checkouts create a single assignable link and one intent",async()=>{
  const {server,env,db}=fixture()
  const user=customer(db)
  const a=await server("A")
  await a.sync()
  const responses=await Promise.allSettled([buy(env,user(),"p",true),buy(env,user(),"p",false)])
  assert.equal(responses.filter(r=>r.status==="fulfilled").length,1)
  assert.equal(responses.find(r=>r.status==="rejected").reason.status,409)
  assert.equal(db.prepare("SELECT count(*) n FROM links").get().n,1)
  assert.equal(db.prepare("SELECT count(*) n FROM assignments").get().n,1)
  assert.equal(db.prepare("SELECT count(*) n FROM pending_purchases").get().n,1)
  assert.equal(user().balance,1000)
})
