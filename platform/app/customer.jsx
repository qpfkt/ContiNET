"use client"
import {useState,useEffect} from "react"
import {Button} from "../components/button"
import {Setup} from "./setup"
import {usd,date,gb,QR,Copy,Plans,formData,api} from "./common"
const labels={TRON_USDT:"USDT · TRON",LTC:"Litecoin",SOL:"SOL · Solana",SOL_USDT:"USDT · Solana",SOL_USDC:"USDC · Solana"}
export function Wallet({me,config,run,refresh,contact}){
 const [value,set]=useState("10.00"),[selected,select]=useState(),[time,tick]=useState(0)
 const cents=Math.round(Number(value)*100)
 const valid=Number.isSafeInteger(cents)&&cents>=100&&cents<=100000&&/^\d+(\.\d{1,2})?$/.test(value)
 const invoice=me.invoices.find(x=>x.id===selected)
 useEffect(()=>{tick(Date.now()/1000);const timer=setInterval(()=>tick(Date.now()/1000),1000);return()=>clearInterval(timer)},[])
 useEffect(()=>{if(!invoice||invoice.paid)return;const t=setInterval(()=>{if(!document.hidden)refresh().catch(()=>{})},20000);return()=>clearInterval(t)},[selected,invoice?.paid])
 const seconds=invoice?Math.max(0,Math.floor(invoice.expires-time)):0
 return <>
 <section><p>Available balance</p><strong className="figure">{usd(me.balance)}</strong>
 <form onSubmit={e=>{e.preventDefault();const {coin}=formData(e.currentTarget);run(async()=>{const r=await api("topup",{coin,cents});await refresh();select(r.id)})}}>
 <label>Amount in USD<input type="number" step=".01" min="1" max="1000" required value={value} onChange={e=>set(e.target.value)}/></label>
 {config.coins.length>0&&<><label>Payment method<select name="coin">{config.coins.map(k=><option key={k} value={k}>{labels[k]}</option>)}</select></label><Button type="submit" variant="default" disabled={!valid}>Add balance</Button></>}
 <Button disabled={!valid} onClick={()=>contact(cents)}>Pay with another method</Button></form>
 {!config.coins.length&&<p>Automatic deposits are currently unavailable. You can contact support for another method.</p>}</section>
 {invoice&&<section className="invoice"><div className="row"><h2 className="grow">ContiNET · Balance top-up</h2><Button onClick={()=>window.print()}>Print invoice</Button></div>
 <p>Invoice #{invoice.id} · {date(invoice.created)}</p>
 <h2>{usd(invoice.cents)} · {labels[invoice.coin]}</h2>
 <p>{invoice.paid?"Paid":seconds?"Awaiting payment · "+Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0"):"Expired · Request a new quote"}</p>
 <strong>{invoice.amount} {labels[invoice.coin]}</strong><p>{invoice.address}</p>
 {invoice.tx?<p>Transaction {invoice.tx}</p>:seconds>0&&<><QR value={invoice.qr}/><div className="row"><span>Address</span><Copy value={invoice.address}/><span>Exact amount</span><Copy value={invoice.amount}/></div><p>Send the exact amount before expiry. Allow for withdrawal fees. Late deposits require review.</p>
 {invoice.review_only?<p>This amount was quoted before. Submit your transaction ID below for manual review after confirmation.</p>:invoice.reference?<p>Use the QR code with a Solana Pay wallet to include the reference. Transfers without the reference require review.</p>:<p>Credit appears after confirmation.</p>}</>}</section>}
 <section><h2>Invoices</h2>{me.invoices.map(r=><button key={r.id} className="ticket" onClick={()=>select(r.id)}>{usd(r.cents)} · {labels[r.coin]} · {r.paid?"Paid":r.expires>time?"Pending":"Expired"}<p>{date(r.created)}</p></button>)}
 <form onSubmit={e=>{e.preventDefault();const d=formData(e.currentTarget);run(()=>api("claim",d))}}><label>Missing deposit<input name="tx" required placeholder="Transaction ID"/></label><Button type="submit">Request review</Button></form></section>
 <section><h2>Balance history</h2>{me.ledger.map(l=><article key={l.id}>{l.description} · {usd(l.cents)}<p>{date(l.at)}</p></article>)}</section>
 </>
}
export function Overview({me,config,update,refresh}){
 useEffect(()=>{
   if(!me.pending)return
   const timer=setInterval(()=>{if(!document.hidden)refresh().catch(()=>{})},10000)
   return ()=>clearInterval(timer)
 },[me.pending?.deadline])
 const [choice,pick]=useState("")
 const link=me.links.find(l=>l.id===choice)||me.links[0]
 const exp=me.expires-Date.now()/1000
 return <>
 <section className="plan-summary">
 {exp>0&&link&&<header className="monthly-data">
 {me.links.length>1&&<label>Subscription link<select value={link.id} onChange={e=>pick(e.target.value)}>{me.links.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
 <div><p>Current term usage</p><span>{link.nextReset<me.expires?"Resets":"Term ends"} · {date(link.nextReset)}</span></div>
 <div><strong>{gb(link.used)} used</strong><span>{link.bytes?gb(link.bytes)+" limit":"Unlimited data"}</span></div>
 {link.bytes>0&&<progress aria-label="Current term data used" value={link.used} max={link.bytes}/>}
 </header>}
 <div>
 <div><p>Available balance</p><strong>{usd(me.balance)}</strong></div>
 <div><p>Subscription</p><strong>{config.plans.find(p=>p.id===me.plan)?.title||(exp>0?"Active":"No active plan")}</strong></div>
 {me.expires>0&&<><div><p>{exp<=0?"Expired":"Expires"}</p><strong>{date(me.expires)}</strong></div>
 <label><input type="checkbox" disabled={!!me.pending} checked={!!me.renew} onChange={e=>update("renew",{enabled:e.target.checked})}/> Renew from balance</label></>}
 </div>
 {exp>0&&exp<259200&&<p>Your plan ends within three days. Check your balance before renewal.</p>}</section>
 {me.pending&&<section role="status"><h2>Setting up your subscription</h2>
 <p>We’ll charge {usd(me.pending.cents)} when a server confirms your subscription. If setup takes more than 10 minutes, the request expires without a charge.</p></section>}
 {exp>0&&link&&<>

 {link.enabled===0||link.enabled===false?<section>This subscription link is disabled. Contact support for help.</section>:<Setup key={link.id} link={link} rotate={()=>update("links/"+link.id,{action:"rotate"})}/>}
 </>}
 <h2 className="mb-3">Plans</h2><Plans plans={config.plans} buy={!me.pending&& (p=>{if(confirm("Spend "+usd(p.cents)+" on "+p.title+"?"))update("buy",{plan:p.id,renew:!!me.renew})})}/>
 </>
}
