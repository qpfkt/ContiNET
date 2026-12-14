import {record} from "./billing.mjs"
import {one,run,check,now} from "./lib.mjs"

async function json(url,data){
  const r=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(8000),
    ...(data?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)}:{})})
  check(r.ok,503)
  return r.json()
}

// Process one bounded page per source on each tick. A cursor is advanced only
// after every transfer on that page has committed. Replays use the same IDs.
async function checkpoint(env,key){
  const row=await one(env,"SELECT value FROM cursors WHERE network=?",key)
  const value=row?.value
  // Early versions stored just the latest finalized Solana signature.
  const state=value?.startsWith("{")?JSON.parse(value):{head:value}
  return [state,async next=>{
    const serialized=JSON.stringify(next)
    if(value===serialized)return
    if(value==null)await run(env,"INSERT OR IGNORE INTO cursors VALUES (?,?)",key,serialized)
    else await run(env,"UPDATE cursors SET value=? WHERE network=? AND value=?",serialized,key,value)
  }]
}
const positive=n=>Number.isSafeInteger(n)&&n>0
const hash64=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v)
const atomic=s=>typeof s==="string"&&/^[0-9]{1,20}$/.test(s)
export function litecoin(env,tx){
  const observed=Math.floor(Date.parse(tx.confirmed)/1000)
  if(!positive(observed)||tx.double_spend!==false||!Number.isInteger(tx.confirmations)
    ||tx.confirmations<6||!tx.block_hash||!Array.isArray(tx.outputs))return []
  return tx.outputs.flatMap((o,i)=>o.addresses?.length===1&&o.addresses[0]===env.LTC_ADDRESS&&positive(o.value)?
    [{tx:tx.hash,output:i,coin:"LTC",address:env.LTC_ADDRESS,observed,units:o.value,final:true}]:[])
}
async function scanLtc(env){
  const address=env.LTC_ADDRESS
  const [cursor,save]=await checkpoint(env,"ltc:"+address)
  // BlockCypher returns the complete last block even when it exceeds limit.
  const q=new URLSearchParams({limit:"4",txlimit:"2000"})
  if(cursor.head)q.set("after",cursor.head)
  if(cursor.before)q.set("before",cursor.before)
  const page=await json("https://api.blockcypher.com/v1/ltc/main/addrs/"+encodeURIComponent(address)+"/full?"+q)
  check(page.address===address&&Array.isArray(page.txs),503)
  let newest=cursor.newest||cursor.head||0,lowest=Infinity
  for(const tx of page.txs){
    if(tx.block_height===-1||tx.confirmations===0)continue
    check(positive(tx.block_height)&&positive(tx.confirmations)&&hash64(tx.hash),503)
    lowest=Math.min(lowest,tx.block_height)
    if(tx.confirmations<6)continue
    check(hash64(tx.block_hash)&&typeof tx.double_spend==="boolean"&&positive(Date.parse(tx.confirmed))
      &&Array.isArray(tx.outputs)&&!tx.next_outputs&&tx.outputs.length===tx.vout_sz,503)
    for(const transfer of litecoin(env,tx))await record(env,transfer)
    newest=Math.max(newest,tx.block_height)
  }
  if(page.hasMore){
    check(Number.isFinite(lowest)&&lowest<(cursor.before||Infinity),503)
    await save({head:cursor.head,before:lowest,newest})
  }else if(newest||cursor.before)await save({head:newest})
}

const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
async function tronHex(address){
  check(/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address),503)
  let x=0n
  for(const digit of address)x=x*58n+BigInt(alphabet.indexOf(digit))
  const full=x.toString(16)
  check(full.length===50&&full.startsWith("41"),503)
  const body=Uint8Array.from(full.slice(0,42).match(/../g),v=>parseInt(v,16))
  const sha=bytes=>crypto.subtle.digest("SHA-256",bytes)
  const sum=new Uint8Array(await sha(await sha(body)))
  check([...sum.slice(0,4)].map(n=>n.toString(16).padStart(2,"0")).join("")===full.slice(42),503)
  return full.slice(2,42)
}
const transferTopic="ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
async function scanTron(env){
  const address=env.TRON_ADDRESS,base="https://api.trongrid.io"
  const recipient=await tronHex(address),contract=await tronHex(env.TRON_CONTRACT)
  const [cursor,save]=await checkpoint(env,"tron:"+address+":"+contract)
  // Freeze both time bounds: TronGrid requires identical filters for each fingerprint.
  const end=cursor.end||now()*1000
  const start=cursor.start||0
  const q=new URLSearchParams({only_confirmed:"true",only_to:"true",limit:"3",contract_address:env.TRON_CONTRACT,
    min_timestamp:String(start),max_timestamp:String(end),order_by:"block_timestamp,desc"})
  if(cursor.fingerprint)q.set("fingerprint",cursor.fingerprint)
  const page=await json(base+"/v1/accounts/"+address+"/transactions/trc20?"+q)
  check(page.success===true&&Array.isArray(page.data)&&page.meta,503)
  const seen=new Set()
  for(const row of page.data){
    if(row.type!=="Transfer"||row.to!==address||row.token_info?.address!==env.TRON_CONTRACT||row.token_info.decimals!==6)continue
    const tx=row.transaction_id
    check(hash64(tx),503)
    if(seen.has(tx))continue
    seen.add(tx)
    // The account index discovers transactions. Only the confirmed receipt
    // proves contract, recipient, log position and raw amount.
    const receipt=await json(base+"/walletsolidity/gettransactioninfobyid",{value:tx})
    check(receipt.id===tx&&positive(receipt.blockNumber)&&positive(receipt.blockTimeStamp)&&receipt.receipt?.result,503)
    if(receipt.receipt.result!=="SUCCESS"||receipt.result==="FAILED")continue
    check(Array.isArray(receipt.log),503)
    for(const [index,log] of receipt.log.entries()){
      if(log.address?.toLowerCase()!==contract||log.topics?.length!==3||log.topics[0]!==transferTopic
        ||log.topics[2]?.toLowerCase()!==recipient.padStart(64,"0"))continue
      check(hash64(log.data),503)
      const units=Number(BigInt("0x"+log.data))
      if(positive(units))await record(env,{tx,coin:"TRON_USDT",output:index,address,units,observed:Math.floor(receipt.blockTimeStamp/1000),final:true})
    }
  }
  const fingerprint=page.meta.fingerprint
  if(fingerprint){
    check(typeof fingerprint==="string"&&fingerprint!==cursor.fingerprint,503)
    await save({start,end,fingerprint})
  }else{
    check(!page.meta.links?.next,503)
    // Overlap for the lag between block creation and solidity-node finalization.
    await save({start:Math.max(0,end-600000)})
  }
}

async function rpc(env,method,params){
  const r=await json(env.SOL_RPC||"https://api.mainnet-beta.solana.com",{jsonrpc:"2.0",id:1,method,params})
  check(!r.error&&r.id===1&&r.result!=null,503)
  return r.result
}
export function solana(env,tx,signature){
  if(!tx?.meta||tx.meta.err!==null||!positive(tx.blockTime)||tx.transaction?.signatures?.[0]!==signature)return []
  const m=tx.meta,keys=tx.transaction.message.accountKeys.map(x=>x.pubkey)
  const output=[]
  const add=(coin,i,units)=>{
    if(positive(units))output.push({tx:signature,output:i,coin,address:env.SOL_ADDRESS,observed:tx.blockTime,units,final:true})
  }
  const i=keys.indexOf(env.SOL_ADDRESS)
  if(i>=0&&Number.isSafeInteger(m.postBalances[i])&&Number.isSafeInteger(m.preBalances[i])&&m.preBalances[i]>=0)
    add("SOL",i,m.postBalances[i]-m.preBalances[i])
  for(const b of m.postTokenBalances||[]){
    if(b.owner!==env.SOL_ADDRESS||b.uiTokenAmount?.decimals!==6||!atomic(b.uiTokenAmount.amount))continue
    const coin=["SOL_USDC","SOL_USDT"].find(k=>env[k+"_MINT"]===b.mint&&!!b.mint)
    if(!coin)continue
    const before=m.preTokenBalances?.find(x=>x.accountIndex===b.accountIndex)
    if(before&&(before.mint!==b.mint||before.owner!==b.owner||before.uiTokenAmount?.decimals!==6||!atomic(before.uiTokenAmount.amount)))continue
    if(!before&&m.preBalances[b.accountIndex]!==0)continue
    add(coin,b.accountIndex,Number(BigInt(b.uiTokenAmount.amount)-BigInt(before?.uiTokenAmount.amount||0)))
  }
  return output
}
async function scanSolAddress(env,address){
  const [cursor,save]=await checkpoint(env,"sol:"+address)
  const limit=3
  const items=await rpc(env,"getSignaturesForAddress",[address,{commitment:"finalized",limit,
    ...(cursor.head?{until:cursor.head}:{}),...(cursor.before?{before:cursor.before}:{})}])
  check(Array.isArray(items),503)
  for(const item of items){
    check(item.confirmationStatus==="finalized"&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(item.signature),503)
    if(item.err)continue
    const tx=await rpc(env,"getTransaction",[item.signature,{encoding:"jsonParsed",commitment:"finalized",maxSupportedTransactionVersion:0}])
    check(tx.transaction?.signatures?.[0]===item.signature&&tx.meta&&positive(tx.blockTime)&&tx.slot===item.slot,503)
    for(const t of solana(env,tx,item.signature)){
      // Compare the reference against outstanding invoices independently of
      // the amount, so a wrong amount cannot pay a different customer's invoice.
      const refs=tx.transaction.message.accountKeys.filter(k=>k.signer===false&&k.writable===false).map(k=>k.pubkey)
      if(refs.length){
        const matches=await env.DB.prepare("SELECT reference FROM requests WHERE reviewed_transfer IS NULL AND reference IN (SELECT value FROM json_each(?))").bind(JSON.stringify(refs)).all()
        if(matches.results.length)t.reference=matches.results.length===1?matches.results[0].reference:"ambiguous"
      }
      await record(env,t)
    }
  }
  const newest=cursor.newest||items[0]?.signature
  if(items.length===limit){
    const before=items.at(-1).signature
    check(before!==cursor.before,503)
    await save({head:cursor.head,newest,before})
  }else if(newest)await save({head:newest})
}
async function scanSol(env){
  const addresses=new Set([env.SOL_ADDRESS])
  for(const key of ["SOL_USDT_MINT","SOL_USDC_MINT"]){
    if(!env[key])continue
    const accounts=await rpc(env,"getTokenAccountsByOwner",[env.SOL_ADDRESS,{mint:env[key]},{encoding:"jsonParsed",commitment:"finalized"}])
    for(const account of accounts.value)addresses.add(account.pubkey)
  }
  for(const address of addresses)await scanSolAddress(env,address)
}
export async function watch(env){
  if(env.PAYMENTS!=="enabled")return
  // Drain delayed confirmations from one retired address per tick. Rotation
  // keeps the additional RPC budget bounded even after multiple edits.
  const time=now()
  const retired=await one(env,`SELECT network,address FROM retired_wallets WHERE until_at>?
    ORDER BY network,address LIMIT 1 OFFSET (? % max(1,(SELECT count(*) FROM retired_wallets WHERE until_at>?)))`,
    time,Math.floor(time/60),time)
  const scans=[]
  if(env.SOL_ADDRESS)scans.push(scanSol(env))
  if(env.TRON_ADDRESS&&env.TRON_CONTRACT)scans.push(scanTron(env))
  if(env.LTC_ADDRESS)scans.push(scanLtc(env))
  if(retired){
    const old={...env,[retired.network+"_ADDRESS"]:retired.address}
    if(retired.network==="LTC")scans.push(scanLtc(old))
    if(retired.network==="TRON"&&old.TRON_CONTRACT)scans.push(scanTron(old))
    if(retired.network==="SOL")scans.push(scanSol(old))
  }
  const results=await Promise.allSettled(scans)
  if(results.some(r=>r.status==="rejected"))throw Error("Payment scan incomplete")
}
