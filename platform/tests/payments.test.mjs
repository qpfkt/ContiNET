import {DatabaseSync} from "node:sqlite"
import {readFileSync} from "node:fs"
import {test} from "node:test"
import assert from "node:assert/strict"
import {Hono} from "hono"
import {billing,quote,record} from "../billing.mjs"
import {wallets} from "../wallets.mjs"
import {watch} from "../watcher.mjs"
import {base58} from "../addresses.mjs"
import {now} from "../lib.mjs"

function fixture(beforeMigration=()=>{}){
 const db=new DatabaseSync(":memory:")
 const migrate=n=>db.exec(readFileSync(new URL("../migrations/000"+n+".sql",import.meta.url),"utf8"))
 for(let n=1;n<=5;n++)migrate(n)
 db.exec("UPDATE registration SET public=1; INSERT INTO users(id,username,role,password,created) VALUES('u','u','customer','x',1),('v','v','customer','x',1)")
 beforeMigration(db)
 migrate(6)
 const env={LTC_ADDRESS:"old-ltc",SOL_ADDRESS:"sol",PAYMENTS:"enabled",DB:{
  prepare:sql=>({bind:(...args)=>{
   const s=db.prepare(sql)
   return {first:()=>s.get(...args),all:()=>({results:s.all(...args)}),run:()=>s.run(...args)}
  }}),
  batch:queries=>{
   db.exec("BEGIN")
   try{const result=queries.map(q=>q.run());db.exec("COMMIT");return result}
   catch(err){db.exec("ROLLBACK");throw err}
  }
 }}
 const app=new Hono()
 app.use("*",async(c,next)=>{c.set("user",{role:"owner",id:"owner"});await next()})
 billing(app);wallets(app)
 const call=(path,data)=>app.request("https://test/api/"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)},env)
 const balance=uid=>db.prepare("SELECT balance FROM users WHERE id=?").get(uid).balance
 return {db,env,call,balance}
}
const transfer={coin:"LTC",address:"old-ltc",units:1000,tx:"first",output:0,observed:25,final:true}
function mockPrice(t){
 // Force one candidate for a $1 quote so reuse and exhaustion are deterministic.
 t.mock.method(globalThis,"fetch",async()=>Response.json({
  litecoin:{usd:100000,last_updated_at:now()},solana:{usd:1000000,last_updated_at:now()}
 }))
}

test("upgrade preserves settled invoices, foreign keys and the original ledger",async()=>{
 const {db,env,balance}=fixture(db=>db.exec(`
  INSERT INTO requests VALUES('old','u','LTC','old-ltc',1000,300,1,50,NULL,NULL);
  INSERT INTO transfers VALUES('LTC:first:0','first','LTC','old-ltc',1000,25,NULL,NULL,NULL);
  UPDATE transfers SET request='old';`))
 assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[])
 assert.equal(db.prepare("SELECT paid FROM requests").get().paid,"LTC:first:0")
 await record(env,transfer)
 assert.equal(balance("u"),300)
 assert.equal(db.prepare("SELECT count(*) n FROM ledger").get().n,1)
 assert.throws(()=>db.exec("UPDATE transfers SET request=NULL"),/already credited/)
})
test("expired quote cannot settle even via direct SQL, but a reviewed transfer is credited once after rotation",async()=>{
 const {db,env,call,balance}=fixture()
 db.exec("INSERT INTO requests(id,uid,coin,address,units,cents,created,expires) VALUES('r','u','LTC','old-ltc',1000,300,1,25)")
 await record(env,transfer)
 assert.throws(()=>db.exec("UPDATE transfers SET request='r'"),/invalid transfer/)
 assert.equal(balance("u"),0)
 env.LTC_ADDRESS="new-ltc"
 const assignment={id:"LTC:first:0",uid:"v",cents:200}
 assert.equal((await call("assign",assignment)).status,200)
 assert.equal((await call("assign",assignment)).status,409)
 assert.equal(balance("u"),0)
 assert.equal(balance("v"),200)
 assert.equal(db.prepare("SELECT count(*) n FROM audit WHERE action='transfer.assign'").get().n,1)
})
test("quote issuance reserves live amounts and safely reuses expired and paid amounts",async t=>{
 mockPrice(t)
 const {env,db,balance}=fixture()
 const first=await quote(env,"u","LTC",100)
 assert.equal(first.review_only,0)
 await assert.rejects(quote(env,"v","LTC",100),{status:409})
 db.exec("UPDATE requests SET created=1,expires=50")
 const next=await quote(env,"v","LTC",100)
 assert.equal(next.units,first.units)
 assert.equal(next.review_only,1)
 await record(env,{...transfer,observed:next.created})
 assert.equal(balance("v"),0)
 await record(env,{...transfer,tx:"delayed-finality"})
 assert.equal(balance("u"),100)
 db.prepare("UPDATE requests SET expires=? WHERE id=?").run(now(),next.id)
 const again=await quote(env,"v","LTC",100)
 assert.equal(again.review_only,1)
})
test("reused Solana amounts require the exact current reference and mismatches remain reviewable",async t=>{
 mockPrice(t)
 const {env,db,call,balance}=fixture()
 const old=await quote(env,"u","SOL",100)
 db.exec("UPDATE requests SET created=1,expires=50")
 const current=await quote(env,"v","SOL",100)
 const tx={...transfer,address:"sol",coin:"SOL",observed:current.created}
 await record(env,tx)
 await record(env,{...tx,tx:"wrong",reference:old.reference})
 assert.equal(balance("u"),0)
 assert.equal(balance("v"),0)
 await record(env,{...tx,tx:"right",reference:current.reference})
 assert.equal(balance("v"),100)
 assert.equal((await call("assign",{id:"SOL:wrong:0",uid:"u",cents:88})).status,200)
 assert.equal(balance("u"),88)
})
test("only active quotes on this network block rotation while checkout is paused",async()=>{
 const {db,env,call}=fixture()
 env.SOL_ADDRESS=base58(crypto.getRandomValues(new Uint8Array(32)))
 const address=base58(crypto.getRandomValues(new Uint8Array(32)))
 const rotate=()=>call("wallets",{network:"SOL",address,confirm:address})
 assert.equal((await rotate()).status,409)
 env.PAYMENTS="disabled"
 db.exec(`INSERT INTO requests(id,uid,coin,address,units,cents,created,expires) VALUES
 ('a','u','SOL_USDC','sol',1,1,1,unixepoch()+3600),
 ('b','v','LTC','old-ltc',2,1,1,unixepoch()+3600)`)
 assert.equal((await rotate()).status,409)
 db.exec("UPDATE requests SET expires=2 WHERE id='a'")
 assert.equal((await rotate()).status,200)
 assert.equal(db.prepare("SELECT address FROM wallets").get().address,address)
 assert.equal(db.prepare("SELECT address FROM retired_wallets WHERE until_at>unixepoch()").get().address,env.SOL_ADDRESS)
})
test("watcher includes a retired wallet during confirmation grace and drops it after expiry",async t=>{
 const {db,env}=fixture()
 delete env.SOL_ADDRESS
 env.LTC_ADDRESS="new-ltc"
 db.exec("INSERT INTO retired_wallets VALUES('LTC','old-ltc',unixepoch()+86400)")
 const seen=[]
 t.mock.method(globalThis,"fetch",async url=>{
  const address=new URL(url).pathname.split("/").at(-2)
  seen.push(address)
  return Response.json({address,txs:[]})
 })
 await watch(env)
 assert.deepEqual(seen.sort(),["new-ltc","old-ltc"])
 db.exec("UPDATE retired_wallets SET until_at=1")
 seen.length=0
 await watch(env)
 assert.deepEqual(seen,["new-ltc"])
})
test("a paid quote releases its live reservation without assigning repeat sends to the next customer",async t=>{
 mockPrice(t)
 const {env,balance}=fixture()
 const first=await quote(env,"u","LTC",100)
 const deposit={...transfer,observed:first.created}
 await record(env,deposit)
 assert.equal(balance("u"),100)
 const second=await quote(env,"v","LTC",100)
 assert.equal(second.units,first.units)
 assert.equal(second.review_only,1)
 await record(env,{...deposit,tx:"duplicate-payment",observed:second.created})
 assert.equal(balance("u"),100)
 assert.equal(balance("v"),0)
})
