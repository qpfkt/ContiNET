import {report} from "./diagnostics.mjs"
import {base58} from "./addresses.mjs"
import {token} from "./crypto.mjs"
import {activateReady,provision} from "./fleet.mjs"
import {check,staff,stmt,all,one,now,run,number,label,change} from "./lib.mjs"

export const assets={
 TRON_USDT:["TRON",6,"tether"],LTC:["LTC",8,"litecoin"],SOL:["SOL",9,"solana"],
 SOL_USDT:["SOL",6,"tether"],SOL_USDC:["SOL",6,"usd-coin"]
}
export function amount(coin,units){
 const n=assets[coin][1],s=String(units).padStart(n+1,"0")
 return s.slice(0,-n)+"."+s.slice(-n)
}
function reference(){return base58(crypto.getRandomValues(new Uint8Array(32)))}
export function paymentUrl(env,r){
 const exact=amount(r.coin,r.units)
 if(r.coin==="LTC")return "litecoin:"+r.address+"?amount="+exact
 if(r.coin==="TRON_USDT")return r.address
 const mint=r.coin==="SOL"?"":"&spl-token="+env[r.coin+"_MINT"]
 return "solana:"+r.address+"?amount="+exact+"&reference="+r.reference+mint
}
export async function quote(env,uid,coin,cents){
 check(Object.hasOwn(assets,coin),400)
 const [network,decimals,priceId]=assets[coin]
 const address=env[network+"_ADDRESS"]
 check(env.PAYMENTS==="enabled"&&address&&(!coin.startsWith("SOL_")||env[coin+"_MINT"])&&(network!=="TRON"||env.TRON_CONTRACT),503,"Payments unavailable")
 number(cents,100,100000)
 const response=await fetch("https://api.coingecko.com/api/v3/simple/price?ids="+priceId+"&vs_currencies=usd&include_last_updated_at=true",{signal:AbortSignal.timeout(6000)})
 check(response.ok,503,"Price unavailable")
 const price=(await response.json())[priceId]
 check(price?.usd>0&&Math.abs(now()-price.last_updated_at)<300,503,"Price unavailable")
 const base=number(Math.ceil(cents*10**decimals/(price.usd*100)),1000)
 const created=now(),id=token(16),ref=network==="SOL"?reference():null
 const slots=Math.min(10000,Math.floor(base/1000))
 const start=crypto.getRandomValues(new Uint32Array(1))[0]%slots
 // Select and reserve in one statement. Prefer unused amounts. When the
 // entire range has history, only an exact Solana reference can auto-credit.
 const r=await one(env,`WITH RECURSIVE
   offsets(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM offsets WHERE i+1<?),
   candidates(units) AS (SELECT ?+((?+i)%?) FROM offsets),
   choice(units,review_only) AS (
     SELECT units,0 FROM candidates c WHERE NOT EXISTS (
       SELECT 1 FROM requests WHERE coin=? AND address=? AND units=c.units)
     UNION ALL
     SELECT units,? FROM candidates c WHERE NOT EXISTS (
       SELECT 1 FROM requests WHERE coin=? AND address=? AND units=c.units AND paid IS NULL AND expires>?)
     LIMIT 1
   )
   INSERT INTO requests(id,uid,coin,address,units,cents,created,expires,reference,review_only)
   SELECT ?,?,?,?,units,?,?,?,?,review_only FROM choice RETURNING *`,
   slots,base,start,slots,coin,address,ref?0:1,coin,address,created,
   id,uid,coin,address,cents,created,created+3600,ref)
 check(r,409,"All quotes for this amount are in use. Try a different amount.")
 return {...r,amount:amount(coin,r.units),qr:paymentUrl(env,r)}
}
// Only internal chain adapters can call this function. Browser claims never supply payment facts.
export async function record(env,t){
 check(Object.hasOwn(assets,t.coin)&&t.final===true&&t.address===env[assets[t.coin][0]+"_ADDRESS"]&&!!t.address)
 number(t.units,1);number(t.observed,1,now()+60)
 const id=assets[t.coin][0]+":"+t.tx+":"+t.output
 await env.DB.batch([
 stmt(env,"INSERT OR IGNORE INTO transfers(id,tx,coin,address,units,observed,reference) VALUES(?,?,?,?,?,?,?)",id,t.tx,t.coin,t.address,t.units,t.observed,t.reference||null),
 stmt(env,`UPDATE transfers SET request=(SELECT invoice FROM eligible_settlements WHERE transfer=transfers.id)
 WHERE id=? AND request IS NULL`,id)])
}
export async function buy(env,u,plan,renew,automatic=false){
 const state=await one(env,`SELECT p.cents,
   EXISTS(SELECT 1 FROM links WHERE uid=?) AS has_link,
   EXISTS(SELECT 1 FROM ready_servers r WHERE
     EXISTS(SELECT 1 FROM links l JOIN assignments a ON a.link=l.id WHERE l.uid=? AND l.enabled=1 AND a.server=r.id)
     OR (NOT EXISTS(SELECT 1 FROM links WHERE uid=?) AND (SELECT count(*) FROM assignments a WHERE a.server=r.id)<1000)
   ) AS available
   FROM plans p WHERE p.active=1 AND p.id=?`,u.id,u.id,u.id,plan)
 check(state&&state.cents<=u.balance,409,"Plan unavailable or insufficient balance")
 check(u.expires<=now()||u.plan===plan,409,"Wait until this plan expires to switch")
 check(state.available,503,"No VPN server is available. Your balance has not been charged.")
 const id=token(16)
 const q=state.has_link?[]:await provision(env,u.id,"Personal",true)
 q.push(stmt(env,"DELETE FROM pending_purchases WHERE uid=? AND created<=unixepoch()-600",u.id))
 q.push(stmt(env,`INSERT INTO pending_purchases(uid,id,plan,previous,created,renew,automatic,cents)
   SELECT u.id,?,p.id,u.expires,unixepoch(),?,?,p.cents
   FROM users u JOIN plans p ON p.id=? WHERE u.id=? AND u.role='customer'
   AND u.suspended=0 AND p.active=1 AND u.expires=? AND u.balance>=p.cents AND p.cents=?
   AND (?=0 OR (u.renew=1 AND u.plan=p.id AND u.expires<=unixepoch()))
   AND EXISTS(SELECT 1 FROM links l JOIN assignments a ON a.link=l.id JOIN ready_servers r ON r.id=a.server
     WHERE l.uid=u.id AND l.enabled=1)
   ON CONFLICT(uid) DO NOTHING`,id,+!!renew,+automatic,plan,u.id,u.expires,state.cents,+automatic))
 q.push(activateReady(env,{intent:id}))
 const results=await env.DB.batch(q)
 check(results.at(-2).meta.changes,409,"Checkout changed or is already pending. Refresh your account.")
 return {pending:!results.at(-1).meta.changes}
}
// The purchase trigger applies each debit and checks the previous expiry.
const dueRenewals=`FROM users u JOIN plans p ON u.plan=p.id
 LEFT JOIN renewal_retries r ON r.uid=u.id
 WHERE u.renew=1 AND u.role='customer' AND u.suspended=0 AND p.active=1
 AND u.balance>=p.cents AND u.expires<=? AND coalesce(r.retry_at,0)<=?
 AND NOT EXISTS(SELECT 1 FROM pending_purchases pp WHERE pp.uid=u.id AND pp.created>?)`
export async function renewals(e){
 const time=now(),pageSize=8,params=[time,time,time-600]
 let attempted=0,failed=0
 // Renew ready links in a single atomic statement. If one row aborts it,
 // retry independently below so a broken account cannot block the queue.
 try{
  const rows=await all(e,`INSERT INTO purchases(id,uid,plan,previous,at,renew)
    SELECT lower(hex(randomblob(16))),u.id,u.plan,u.expires,unixepoch(),1
    ${dueRenewals}
    AND EXISTS(SELECT 1 FROM links l JOIN assignments a ON a.link=l.id
      JOIN ready_servers s ON s.id=a.server
      WHERE l.uid=u.id AND l.enabled=1 AND a.payload IS NOT NULL)
    ORDER BY u.expires,u.id LIMIT 100 RETURNING id`,...params)
  attempted=rows.length
 }catch{report("renewals.batch_fallback")}
 // Remaining accounts may need provisioning or per-account retry tracking.
 for(let page=0;page<2;page++){
  const users=await all(e,`SELECT u.id,u.plan,u.expires,u.balance ${dueRenewals}
    ORDER BY u.expires,u.id LIMIT ?`,...params,pageSize)
  for(const u of users){
   attempted++
   try{await buy(e,u,u.plan,true,true)}
   catch{
    failed++
    // The account may have renewed elsewhere or opted out since the read.
    await run(e,`INSERT INTO renewal_retries(uid,failures,retry_at)
      SELECT id,1,?+60 FROM users WHERE id=? AND expires=? AND plan=? AND renew=1
      ON CONFLICT(uid) DO UPDATE SET failures=failures+1,
      retry_at=?+min(3600,60 << min(failures,6))
      WHERE retry_at<=?`,time,u.id,u.expires,u.plan,time,time)
   }
  }
  if(users.length<pageSize)break
 }
 if(failed)report("renewals.deferred",{attempted,failed})
 return {attempted,failed}
}
export function billing(app){
 app.post("/api/plans",async c=>{
 staff(c);const b=await c.req.json(),id=b.id||token(16)
 return change(c,"plan.save",id,stmt(c.env,`INSERT INTO plans VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,cents=excluded.cents,days=excluded.days,bytes=excluded.bytes,devices=excluded.devices,active=excluded.active`,id,label(b.title),number(b.cents,1,1000000),number(b.days,1,3660),number(b.bytes),number(b.devices),+!!b.active))
 })
 app.post("/api/buy",async c=>{
 const b=await c.req.json(),u=c.get("user");check(u.role==="customer",403)
 const result=await buy(c.env,u,b.plan,b.renew);return c.json({ok:true,...result},result.pending?202:200)
 })
 app.post("/api/renew",async c=>{
 const b=await c.req.json()
 check(typeof b.enabled==="boolean"&&c.get("user").role==="customer")
 await run(c.env,"UPDATE users SET renew=? WHERE id=?",+b.enabled,c.get("user").id)
 return c.json({ok:true})
 })
 app.post("/api/topup",async c=>{
 const b=await c.req.json(),u=c.get("user")
 check(u.role==="customer",403)
 const count=await one(c.env,"SELECT count(*) n FROM requests WHERE uid=? AND expires>? AND paid IS NULL",u.id,now())
 check(count.n<5,429,"Too many open requests")
 return c.json(await quote(c.env,u.id,b.coin,b.cents))
 })
 app.post("/api/claim",async c=>{
 const b=await c.req.json(),u=c.get("user")
 check(u.role==="customer"&&/^[a-zA-Z0-9]{60,100}$/.test(b.tx))
 await run(c.env,"UPDATE transfers SET claimed_by=? WHERE tx=? AND request IS NULL AND claimed_by IS NULL",u.id,b.tx)
 return c.json({message:"Only confirmed unmatched transactions can be reviewed. A claim alone cannot credit a balance."})
 })
 app.post("/api/assign",async c=>{
 staff(c);const b=await c.req.json(),e=c.env
 const t=await one(e,"SELECT * FROM transfers WHERE id=? AND request IS NULL",b.id)
 // Only the chain adapters insert transfers. A later wallet rotation
 // must not prevent staff resolving a confirmed deposit to the old address.
 check(t&&await one(e,"SELECT id FROM users WHERE id=? AND role='customer'",b.uid),409)
 const id=token(16)
 return change(c,"transfer.assign",b.id,stmt(e,"INSERT INTO requests(id,uid,coin,address,units,cents,created,expires,reference,reviewed_transfer) VALUES(?,?,?,?,?,?,?,?,?,?)",id,b.uid,t.coin,t.address,t.units,number(b.cents,1,1000000),t.observed,t.observed+1,t.reference,t.id),stmt(e,"UPDATE transfers SET request=? WHERE id=?",id,t.id))
 })
 app.post("/api/adjust",async c=>{
 staff(c,["owner"]);const b=await c.req.json()
 return change(c,"balance.adjust",b.uid,stmt(c.env,"INSERT INTO ledger VALUES(?,?,?,?,?)","adjust:"+token(16),b.uid,number(b.cents,-1000000,1000000),label(b.reason),now()))
 })
}
