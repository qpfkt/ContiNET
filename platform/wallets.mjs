import {validAddress} from "./addresses.mjs"
import {all,one,staff,change,stmt,check,now} from "./lib.mjs"
export async function configured(env){
 const result={...env}
 for(const {network,address} of await all(env,"SELECT network,address FROM wallets"))if(await validAddress(network,address))result[network+"_ADDRESS"]=address
 return result
}
export function wallets(app){
 app.post("/api/wallets",async c=>{
 staff(c,["owner"])
 const {network,address,confirm}=await c.req.json()
 check(address===confirm&&await validAddress(network,address),400,"Check the network, address checksum and confirmation.")
 const e=c.env,time=now()
 check(e.PAYMENTS!=="enabled",409,"Pause checkout before changing addresses.")
 const current=(await one(e,"SELECT address FROM wallets WHERE network=?",network))?.address||e[network+"_ADDRESS"]
 if(current!==address){
   const coins={TRON:["TRON_USDT"],LTC:["LTC"],SOL:["SOL","SOL_USDT","SOL_USDC"]}[network]
   const pending=await one(e,`SELECT 1 FROM requests WHERE coin IN (SELECT value FROM json_each(?))
     AND paid IS NULL AND expires>? LIMIT 1`,JSON.stringify(coins),time)
   check(!pending,409,"Wait for open quotes on this network to expire or settle.")
 }
 const changes=[stmt(e,"DELETE FROM retired_wallets WHERE until_at<=? OR (network=? AND address=?)",time,network,address)]
 if(current&&current!==address&&await validAddress(network,current)){
   changes.push(stmt(e,"INSERT OR REPLACE INTO retired_wallets VALUES(?,?,?)",network,current,time+86400))
 }
 changes.push(stmt(e,"INSERT INTO wallets VALUES(?,?,?) ON CONFLICT(network) DO UPDATE SET address=excluded.address,updated=excluded.updated",network,address,time))
 return change(c,"wallet.update",network,...changes)
 })
}
