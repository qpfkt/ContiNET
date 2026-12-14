"use client"
import {useState} from "react"
import {QRCodeSVG} from "qrcode.react"
import {Button} from "../components/button"
export const usd=n=>new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(n/100)
export const date=t=>t?new Date(t*1000).toLocaleString():"—"
export const gb=n=>new Intl.NumberFormat("en",{maximumFractionDigits:2}).format(n/2**30)+" GB"
export const formData=f=>Object.fromEntries(new FormData(f))
export async function api(path,body){
 const res=await fetch("/api/"+path,{method:body?"POST":"GET",headers:{"X-VPN":"1","Content-Type":"application/json"},cache:"no-store",body:body?JSON.stringify(body):undefined})
 const result=await res.json().catch(()=>({error:"Service unavailable"}))
 if(!res.ok||result.error)throw Object.assign(new Error(result.error||"Request failed"),{status:res.status})
 return result
}
export function Copy({value}){
 const [text,set]=useState("Copy")
 return <Button onClick={async()=>{try{await navigator.clipboard.writeText(value);set("Copied")}catch{set("Select and copy manually")}setTimeout(()=>set("Copy"),2000)}}>{text}</Button>
}
export function QR({value}){return <div className="qr"><QRCodeSVG size={176} value={value} marginSize={4}/></div>}
export function Plans({plans,buy}){
 return <div className="grid gap-4 md:grid-cols-3">{plans.map(p=><section key={p.id}><h2>{p.title}</h2><strong className="figure">{usd(p.cents)}</strong><p>{p.days} days · {p.devices||"Unlimited"} devices</p><p>{p.bytes?gb(p.bytes):"Unlimited data"} per term</p>{buy&&<Button variant="default" onClick={()=>buy(p)}>Buy from balance</Button>}</section>)}{!plans.length&&<p>No plans are available yet.</p>}</div>
}
