"use client"
import {useEffect,useRef,useState} from "react"
import {api,QR} from "./common"

const releases="https://github.com/hiddify/hiddify-app/releases/latest"
const devices=[
 ["ios","iOS","https://apps.apple.com/us/app/hiddify-proxy-vpn/id6596777532"],
 ["android","Android","https://play.google.com/store/apps/details?id=app.hiddify.com"],
 ["mac","macOS (Apple Silicon)",releases+"/download/Hiddify-MacOS.dmg"],
 ["intel","macOS (Intel)",releases+"/download/Hiddify-MacOS.dmg"],
 ["windows","Windows",releases+"/download/Hiddify-Windows-Setup-x64.exe"],
 ["linux","Linux / Ubuntu",releases]
]
function Icon({type}){
 const paths={
  help:"M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 2.83c-1 .45-1 1.17-1 2.17m0 3h.01",
  sliders:"M3 6h4m4 0h10M3 12h11m4 0h3M3 18h4m4 0h10M7 4h4v4H7zM14 10h4v4h-4zM7 16h4v4H7z",
  copy:"M8 8h12v13H8zM4 16H3V3h12v1",
  arrow:"M4 12h16m-6-6 6 6-6 6",
  close:"M6 6l12 12M6 18 18 6",
  mac:"M2 4h20v13H2zM7 21h10M12 17v4",
  intel:"M4 5h16v12H4zM1 20h22",
  linux:"M8 9c0-3-1-7 4-7s4 5 4 7c4 6 4 9 2 11l-4-1h-4l-4 1c-2-2-2-5 2-11M10 8l2 1 2-1M11 6h.1M13 6h.1M8 18c-1-3 1-5 1-6m7 6c1-3-1-5-1-6"
 }
 const filled={
  ios:"M17.2 1c.1 2.7-2.3 5.3-5 5.2C12.1 3.8 14.5 1.2 17.2 1ZM21 16.9c-.6 2.1-3 6.1-5 6.1-1.4 0-2.2-1-4-1s-2.8 1-4 1C5 23 1.1 15.5 2.8 10.7 4 7.2 7 6 9.3 6.9l2.8.9c1.3 0 3-1.5 5.1-1.2a6 6 0 0 1 4 2.3c-4.1 2.5-3.2 6.8-.2 8Z",
  windows:"M2 5l8-1v7H2zm9.5-1.2L22 2v9H11.5zM2 12.5h8V20l-8-1zm9.5 0H22V22l-10.5-1.8z",
  android:"M1 17c.2-3.6 2.1-6.7 5.1-8.4L4.2 5.3l.9-.5 2 3.4a12 12 0 0 1 9.8 0l2-3.4.9.5-1.9 3.3A10.4 10.4 0 0 1 23 17zM7 12a1 1 0 1 0 0 2 1 1 0 0 0 0-2m10 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2"
 }
 return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24"><path d={filled[type]||paths[type]} fillRule="evenodd" fill={filled[type]?"currentColor":"none"} stroke={filled[type]?"none":"currentColor"} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
}

function NodeEditor({link,close}){
 const [nodes,setNodes]=useState(null),[error,fail]=useState(""),[busy,saving]=useState(false)
 const endpoint="links/"+link.id+"/nodes"
 useEffect(()=>{
  let active=true
  api(endpoint).then(r=>{if(active)setNodes(r.nodes)}).catch(e=>{if(active)fail(e.message)})
  return ()=>{active=false}
 },[endpoint])
 const selected=nodes?.filter(n=>n.selected).length||0
 async function save(){
  saving(true);fail("")
  try{
   await api(endpoint,{disabled:nodes.filter(n=>!n.selected).map(n=>n.id)})
   close(true)
  }catch(e){fail(e.message);saving(false)}
 }
 return <>
 <p>Choose which locations appear in {link.name}. Each location includes its available VPN protocols.</p>
 {error&&<p role="alert">{error}</p>}
 {!nodes&&!error&&<p role="status">Loading locations…</p>}
 {nodes?.length===0&&<p>No locations available yet. Try again after your server connects.</p>}
 {!!nodes?.length&&<>
 <div className="node-count"><strong>{selected} of {nodes.length} selected</strong><button disabled={busy} onClick={()=>setNodes(nodes.map(n=>({...n,selected:true})))}>Select all</button></div>
 <fieldset disabled={busy}>
 {[...new Set(nodes.map(n=>n.server))].map(server=><div className="node-group" key={server}>
 <h3>{server}</h3>
 {nodes.filter(n=>n.server===server).map(n=><label key={n.id}>
 <input type="checkbox" checked={n.selected} onChange={()=>setNodes(nodes.map(x=>x.id===n.id?{...x,selected:!x.selected}:x))}/>
 {n.name}{!n.online&&<small>Offline</small>}
 </label>)}</div>)}
 </fieldset>
 {!nodes.some(n=>n.online&&n.selected)&&<p>Keep at least one online location selected.</p>}
 <button className="setup-download" disabled={busy||!nodes.some(n=>n.online&&n.selected)} onClick={save}>{busy?"Saving…":"Save nodes"}</button>
 </>}
 </>
}
function Popup({title,close,children}){
 const dialog=useRef(null)
 useEffect(()=>{const el=dialog.current;el.showModal();return()=>el.close()},[])
 return <dialog className="setup-popup" aria-label={title} ref={dialog} onCancel={close}>
 <div className="node-count"><h2>{title}</h2><button aria-label="Close" onClick={close}><Icon type="close"/></button></div>
 {children}</dialog>
}
function Step({n,children}){
 return <h2 className="setup-step"><span data-step={n}>{n}</span>{children}</h2>
}
export function Setup({link,rotate}){
 const [replaced,remember]=useState("")
 async function resetLink(){
  if(!confirm("Reset this subscription link? The old URL will stop working immediately. VPN credentials will change as servers sync. All locations will be selected again. Import the new link on every device."))return
  const previous=link.url
  if(await rotate()){
   copy("");notice(false);remember(previous)
  }
 }
 const [device,choose]=useState(0),[popup,show]=useState(""),[copied,copy]=useState(""),[saved,notice]=useState(false)
 const [id,name,url]=devices[device]
 useEffect(()=>{
  const ua=navigator.userAgent
  choose(/Android/i.test(ua)?1:/iPhone|iPad|iPod/i.test(ua)?0:/Macintosh/.test(ua)?navigator.maxTouchPoints>1?0:2:/Windows/.test(ua)?4:/Linux/.test(ua)?5:0)
 },[])
 useEffect(()=>{if(copied){const t=setTimeout(()=>copy(""),3000);return()=>clearTimeout(t)}},[copied])
 const input=useRef(null)
 async function clipboard(){
  try{await navigator.clipboard.writeText(link.url);copy("Copied")}
  catch{input.current.select();copy("Select and copy manually")}
 }
 return <div className="vpn-setup">
 <div className="setup-actions">
 <button onClick={()=>show("Troubleshooting")}>Troubleshooting <Icon type="help"/></button>
 <button onClick={()=>show("Edit Nodes")}>Edit Nodes <Icon type="sliders"/></button>
 <span>{link.name} · {link.live.length} connected · {link.devices||"Unlimited"} allowed</span>
 </div>
 {saved&&<p role="status" className="setup-saved">Nodes saved. Refresh your subscription in your VPN app to apply the changes.</p>}
 <div className="setup-grid">
 <section>
 <Step n="1">Select Your Device</Step>
 <div className="device-options">
 {devices.map(([key,title],i)=><button key={key} aria-pressed={device===i} onClick={()=>choose(i)}><Icon type={key}/>{title}</button>)}
 </div>
 <Step n="2">Download &amp; Install</Step>
 <a className="setup-download" target="_blank" rel="noopener noreferrer" href={url}>Hiddify for {name} <Icon type="arrow"/></a>
 {(id==="ios"||id==="mac")&&<a className="setup-alt" href="https://apps.apple.com/us/app/shadowrocket/id932747118" target="_blank" rel="noopener noreferrer">Download Shadowrocket ↗</a>}
 <a className="setup-alt" target="_blank" rel="noopener noreferrer" href="https://hiddify.com/app/How-to-install-Hiddify-app/">Installation guide ↗</a>
 </section>
 <section>
 <Step n="3">Configure Your VPN</Step>
 <div className="setup-url"><label>Subscription URL<textarea ref={input} rows={3} readOnly spellCheck={false} value={link.url} onFocus={e=>e.target.select()}/></label></div>
 <button className="setup-copy" onClick={clipboard}><Icon type="copy"/><span aria-live="polite">{copied||"Copy to clipboard"}</span></button>
 <p>Keep this link private. Anyone with it can use your subscription.</p>
 <button className="setup-alt" onClick={resetLink}>Reset subscription link</button>
 {replaced&&<p role="status" className="setup-saved">{link.url===replaced?"Refresh the dashboard to get your new link.":"Old link revoked. Allow servers to sync, then import the new URL on each device."}</p>}
 <div className="setup-import">
 <h3>Import your subscription</h3>
 <ol><li>Open Hiddify and select <b>+</b>.</li><li>Choose <b>Add from clipboard</b> and allow the import.</li><li>Select a location and connect.</li></ol>
 {(id==="ios"||id==="mac")&&<details><summary>Using Shadowrocket?</summary><p>Tap +, set Type to Subscribe, paste the URL and save. Choose a server and connect.</p></details>}
 <details><summary>Show QR code</summary><QR value={link.url}/></details>
 </div>
 </section>
 </div>
 {!!link.live.length&&<details className="devices-live"><summary>Connected devices</summary>{link.live.map(ip=><div key={ip}>{ip}</div>)}</details>}
 {popup&&<Popup title={popup} close={()=>show("")}>
 {popup==="Edit Nodes"?<NodeEditor link={link} close={ok=>{show("");notice(ok)}}/>:<>
 <h3>Missing locations?</h3><p>Refresh the subscription in your VPN app after saving nodes. Offline locations return when their server is available.</p>
 <h3>Can’t connect?</h3><p>Check your expiry date, data usage and device limit. Try another location or switch between VLESS and Hysteria2.</p>
 <p>Open Support if the problem continues. Include the app and location, and keep the subscription URL private.</p>
 </>}
 </Popup>}
 </div>
}
