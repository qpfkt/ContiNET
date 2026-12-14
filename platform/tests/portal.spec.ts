import {test,expect} from "@playwright/test"
import {readFileSync} from "node:fs"
for(const site of ["panel","operator","public"]){
 test(site+" navigation and support",async({page})=>{
 const staff=site==="operator"
 const me={username:"Demo",role:staff?"owner":"customer",balance:1225,links:[],ledger:[],invoices:[],users:[],servers:[],plans:[],unmatched:[],audit:[]}
 const ticket={id:"test",subject:"Alternative payment · $12.50",category:"payment",cents:1250,status:"open",username:"Demo",updated:1000,messages:[{role:"customer",body:"Can I use a different method?",at:1000}]}
 let sent=false
 await page.route("**/*",route=>{
 const path=new URL(route.request().url()).pathname
 if(path.startsWith("/_next/")||["/mark.svg","/orbit.svg","/manrope.woff2"].includes(path))return route.fulfill({path:"out"+path})
 return route.abort()
 })
 await page.route("**/api/**",async route=>{
 const req=route.request(),path=new URL(req.url()).pathname.slice(5)
 if(req.method()==="POST"){
 const data=req.postDataJSON()
 if(staff)expect(data.action).toBe("reply")
 else expect(data.cents).toBe(1250)
 sent=true
 }
 await route.fulfill({json:path==="config"?{publicSignup:true,siteKey:"fixture",panel:"https://panel.test",plans:[],coins:[]}:path==="me"?me:path==="tickets"&&req.method()==="GET"?[ticket]:ticket})
 })
 await page.route("https://fixture.test/",route=>route.fulfill({path:"out/"+site+"/index.html",headers:{"Content-Security-Policy":readFileSync("out/_headers","utf8").match(/Content-Security-Policy: (.+)/)![1]}}))
 await page.goto("/")
 if(site==="public"){
 await expect(page.getByRole("link",{name:/Create an account/}).first()).toBeVisible()
 }else if(!staff){
 await page.getByRole("button",{name:"Balance",exact:true}).click()
 await expect(page.getByText("$12.25")).toBeVisible()
 await page.getByLabel("Amount in USD").fill("12.50")
 await page.getByRole("button",{name:"Pay with another method"}).click()
 await page.getByLabel("Message").fill("Can I use a different method?")
 await page.getByRole("button",{name:"Send ticket"}).click()
 await expect(page.getByText("Can I use a different method?")).toBeVisible()
 expect(sent).toBe(true)
 }else{
 await page.getByText(/Alternative payment/).first().click()
 await page.getByLabel("Reply").fill("I can help")
 await page.getByRole("button",{name:"Send reply"}).click()
 await expect.poll(()=>sent).toBe(true)
 for(const name of ["Customers","Servers","Links","Plans","Payments","Audit"])await page.getByRole("button",{name,exact:true}).click()
 }
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
 })
}
test("signup requires a code in invite-only mode",async({page})=>{
 await page.route("**/*",route=>{
 const path=new URL(route.request().url()).pathname
 if(path==="/api/config")return route.fulfill({json:{publicSignup:false,plans:[],coins:[]}})
 if(path==="/api/me")return route.fulfill({status:401,json:{error:"Sign in"}})
 if(path==="/")return route.fulfill({path:"out/panel/index.html"})
 if(path.startsWith("/_next/")||["/mark.svg","/orbit.svg","/manrope.woff2"].includes(path))return route.fulfill({path:"out"+path})
 return route.abort()
 })
 await page.goto("/#signup")
 await expect(page.getByLabel("Invite code")).toHaveAttribute("required","")
 await page.getByRole("button",{name:"Sign in",exact:true}).click()
 await expect(page.getByLabel("Invite code")).toHaveCount(0)
})

test("checkout keeps the balance intact until provisioning confirms",async({page})=>{
 const plan={id:"standard",title:"Standard",days:30,cents:500,devices:3,bytes:400*2**30}
 let pending=false,active=false
 await page.route("**/*",route=>{
  const path=new URL(route.request().url()).pathname
  if(path==="/api/config")return route.fulfill({json:{plans:[plan],coins:[]}})
  if(path==="/api/me")return route.fulfill({json:{
   username:"Demo",role:"customer",balance:active?725:1225,links:[],ledger:[],invoices:[],
   pending:pending&&!active?{plan:plan.id,cents:500,deadline:Math.floor(Date.now()/1000)+600}:null,
   expires:active?Math.floor(Date.now()/1000)+86400:0,plan:active?plan.id:null
  }})
  if(path==="/api/buy"){
   pending=true
   return route.fulfill({status:202,json:{ok:true,pending:true}})
  }
  if(path==="/")return route.fulfill({path:"out/panel/index.html"})
  if(path.startsWith("/_next/")||["/mark.svg","/orbit.svg","/manrope.woff2"].includes(path))return route.fulfill({path:"out"+path})
  return route.abort()
 })
 await page.goto("/")
 page.once("dialog",dialog=>dialog.accept())
 const buy=page.getByRole("button",{name:"Buy from balance"})
 await buy.click()
 await expect(page.getByText("Setting up your subscription")).toBeVisible()
 await expect(page.getByText("$12.25",{exact:true})).toBeVisible()
 await expect(buy).toHaveCount(0)
 active=true
 await page.getByRole("button",{name:"Refresh",exact:true}).click()
 await expect(page.getByText("$7.25",{exact:true})).toBeVisible()
 await expect(page.getByText("Setting up your subscription")).toHaveCount(0)
})

test("server list keeps queued order and names until the next report",async({page})=>{
 let names=["Japan","Turkey","USA"],pending=0,confirmed=false
 await page.route("**/*",route=>{
  const path=new URL(route.request().url()).pathname
  if(path==="/api/config")return route.fulfill({json:{plans:[],coins:[]}})
  if(path==="/api/tickets")return route.fulfill({json:[]})
  if(path==="/api/me")return route.fulfill({json:{role:"owner",username:"Admin",servers:[
   {id:"t",name:"Tokyo",online:true,pendingCommands:confirmed?0:pending,lastCommand:confirmed?"done":"queued",
    report:{nodes:names.map(name=>({name}))}}
  ]}})
  if(path==="/api/servers/t/command"){
   const command=route.request().postDataJSON()
   if(command.path==="nodes-order")names=command.body.names
   else if(command.path==="nodes/USA")names=names.map(x=>x==="USA"?command.body.name:x)
   pending++
   return route.fulfill({json:{ok:true,id:"example"}})
  }
  if(path==="/")return route.fulfill({path:"out/operator/index.html"})
  if(path.startsWith("/_next/")||["/mark.svg","/orbit.svg","/manrope.woff2"].includes(path))return route.fulfill({path:"out"+path})
  return route.abort()
 })
 await page.goto("/")
 await page.getByRole("button",{name:"Servers",exact:true}).click()
 const usa=page.locator("details").filter({has:page.locator("summary",{hasText:"USA"})})
 await usa.locator("summary").click()
 await usa.getByText("Move up").click()
 await expect(page.getByText(/1 pending/)).toBeVisible()
 await usa.getByText("Move up").click()
 await expect(usa.getByText("Move up")).toBeDisabled()
 await usa.getByLabel("Name",{exact:true}).fill("Boston")
 await usa.getByText("Save location").click()
 await expect(page.locator("summary").first()).toContainText("Boston")
 expect(names).toEqual(["Boston","Japan","Turkey"])
 confirmed=true
 await expect(page.getByText("Last change confirmed by the server.")).toBeVisible({timeout:12000})
})

test("add a server, submit an automatic proxy and drag locations without waiting for the network",async({page})=>{
 let names=["Japan","Turkey","USA"]
 const actions:string[]=[]
 let unblock!:()=>void
 const delay=new Promise<void>(resolve=>{unblock=resolve})
 await page.route("**/*",async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname
  if(path==="/api/config")return route.fulfill({json:{plans:[],coins:[]}})
  if(path==="/api/tickets")return route.fulfill({json:[]})
  if(path==="/api/me"){
   const servers=[{id:"t",name:"Tokyo",online:true,report:{nodes:names.map(name=>({name,auto:true,base:name}))}}]
   return route.fulfill({json:{role:"owner",username:"Admin",...(url.searchParams.get("view")==="Servers"?{servers}:{})}})
  }
  if(path==="/api/servers")return route.fulfill({json:{id:"e",invite:"example-code"}})
  if(path==="/api/servers/t/command"){
   const {path:action,body}=req.postDataJSON()
   actions.push(action)
   if(action==="nodes")expect(body.name).toBe("")
   if(action==="nodes-order"){await delay;names=body.names}
   return route.fulfill({json:{ok:true}})
  }
  if(path==="/")return route.fulfill({path:"out/operator/index.html"})
  if(path.startsWith("/_next/")||["/mark.svg","/orbit.svg","/manrope.woff2"].includes(path))return route.fulfill({path:"out"+path})
  return route.abort()
 })
 await page.goto("/")
 await page.getByRole("button",{name:"Servers",exact:true}).click()
 await page.getByText("+ Add server").click()
 await page.getByLabel("Server name").fill("Paris")
 await page.getByText("Create one-time code").click()
 await expect(page.getByText("example-code",{exact:true})).toBeVisible()
 await page.getByText("Dismiss code").click()
 const password=page.getByLabel("SOCKS5 proxy",{exact:true})
 await password.fill("example.org:1080:user:fixture")
 await page.getByRole("button",{name:"Add country"}).click()
 await expect(password).toHaveValue("")
 const grip=page.locator(".fleet-grip").last()
 const desktop=await grip.isVisible()
 if(desktop)await grip.dragTo(page.locator(".fleet-location").first())
 else{
  const row=page.locator(".fleet-location").nth(1)
  await row.locator("summary").click()
  await row.getByText("Move up").click()
 }
 try{
  await expect(page.locator(".fleet-title").first()).toContainText(desktop?"USA":"Turkey")
  await expect.poll(()=>actions).toEqual(["nodes","nodes-order"])
  await expect(page.getByText("+ Add server")).toBeEnabled()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
 }finally{unblock()}
})

test("NordVPN switches show pending changes and confirm bulk removal",async({page})=>{
 const nord={active:true,credentials:true,places:[
  {id:"us",label:"USA",flag:"🇺🇸",node:"USA-1"},{id:"se",label:"Sweden",flag:"🇸🇪",node:""}
 ]}
 const commands:any[]=[]
 let release!:()=>void
 const delay=new Promise<void>(resolve=>{release=resolve})
 await page.route("**/*",async route=>{
  const path=new URL(route.request().url()).pathname
  if(path==="/api/config")return route.fulfill({json:{plans:[],coins:[]}})
  if(path==="/api/tickets")return route.fulfill({json:[]})
  if(path==="/api/me")return route.fulfill({json:{role:"owner",username:"Admin",servers:[
   {id:"t",name:"Tokyo",online:true,report:{nodes:[],nord}}
  ]}})
  if(path==="/api/servers/t/command"){
   const cmd=route.request().postDataJSON()
   commands.push(cmd)
   if(cmd.path==="nord/places/se"){await delay;nord.places[1].node="Sweden"}
   if(cmd.path==="nord/places/us")nord.places[0].node=""
   if(cmd.path==="nord")nord.active=cmd.body.active
   return route.fulfill({json:{ok:true}})
  }
  if(path==="/")return route.fulfill({path:"out/operator/index.html"})
  if(path.startsWith("/_next/")||["/mark.svg","/orbit.svg","/manrope.woff2"].includes(path))return route.fulfill({path:"out"+path})
  return route.abort()
 })
 await page.goto("/")
 await page.getByRole("button",{name:"Servers",exact:true}).click()
 const master=page.getByRole("switch",{name:"Activate NordVPN proxies"})
 const usa=page.getByRole("switch",{name:"USA"})
 const sweden=page.getByRole("switch",{name:"Sweden"})
 await expect(usa).toBeChecked()
 await expect(sweden).not.toBeChecked()
 await sweden.click()
 try{
  await expect(sweden).toBeChecked()
  await expect(sweden).toBeDisabled()
  await expect(page.getByText("Adding…")).toBeVisible()
  await expect(usa).toBeEnabled()
 }finally{release()}
 await expect(sweden).toBeEnabled()
 await usa.click()
 await expect(usa).not.toBeChecked()
 await expect(master).toBeEnabled()
 page.once("dialog",d=>d.dismiss())
 await master.click()
 await expect(master).toBeChecked()
 page.once("dialog",d=>d.accept())
 await master.click()
 await expect(sweden).toHaveCount(0)
 await expect.poll(()=>commands.map(c=>[c.path,c.body])).toEqual([
  ["nord/places/se",{on:true}],["nord/places/us",{on:false}],["nord",{active:false}]
 ])
})

test("customer subscriptions stay in profiles and quota edits use GB",async({page})=>{
 const writes:any[]=[]
 await page.route("**/*",route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname
  if(path==="/api/config")return route.fulfill({json:{plans:[],coins:[]}})
  if(path==="/api/tickets")return route.fulfill({json:[]})
  if(path==="/api/me"){
   const uid=url.searchParams.get("customer")
   const plan={id:"standard",title:"Standard",cents:500,devices:3,days:30,bytes:400*2**30,active:1}
   return route.fulfill({json:{role:"owner",username:"Admin",servers:[],plans:[plan],
    users:[{id:"one",username:"Alice",balance:0,role:"customer"}],
    links:[{id:"link",uid,name:uid?"Alice personal":"Shared access",enabled:1,devices:3,bytes:400*2**30,used:0,live:[],reset_day:1,assignments:[]}]
   }})
  }
  if(path==="/api/links/link"||path==="/api/plans"){
   writes.push(req.postDataJSON())
   return route.fulfill({json:{ok:true}})
  }
  if(path==="/")return route.fulfill({path:"out/operator/index.html"})
  if(path.startsWith("/_next/")||["/mark.svg","/orbit.svg","/manrope.woff2"].includes(path))return route.fulfill({path:"out"+path})
  return route.abort()
 })
 await page.goto("/")
 const button=(name:string)=>page.getByRole("button",{name,exact:true})
 await button("Links").click()
 await expect(page.getByText("Shared access")).toBeVisible()
 await expect(page.getByText("Alice personal")).toHaveCount(0)
 await button("Customers").click()
 await page.getByText("Subscription links",{exact:true}).click()
 await expect(page.getByText("Alice personal")).toBeVisible()
 await expect(page.getByText("Shared access")).toHaveCount(0)
 const quota=page.getByLabel(/Data per term/)
 await expect(quota).toHaveValue("400")
 await quota.fill("12.5")
 await button("Save limits").click()
 await button("Plans").click()
 await expect(quota.last()).toHaveValue("400")
 await quota.last().fill("500")
 await button("Save").click()
 await expect.poll(()=>writes.map(b=>b.bytes)).toEqual([12.5*2**30,500*2**30])
 expect(writes.every(b=>!("gb" in b))).toBe(true)
})

test("customer setup and node preferences",async({page})=>{
 const link={id:"abc",name:"Personal",url:"https://sub.test/s/demo",live:[],used:100*2**30,bytes:400*2**30,devices:3,nextReset:Math.floor(Date.now()/1000)+3600,enabled:1}
 const me={username:"Demo",role:"customer",plan:"standard",expires:Date.now()/1000+86400,balance:1225,links:[link]}
 const nodes=["Tokyo","Amsterdam"].map(id=>({id,name:id,server:"Locations",selected:true,online:true}))
 let saved: {disabled:string[]} | undefined
 await page.route("**/*",route=>{
  const req=route.request(),path=new URL(req.url()).pathname
  if(path==="/")return route.fulfill({path:"out/panel/index.html"})
  if(path==="/api/config")return route.fulfill({json:{plans:[{id:"standard",title:"Standard",cents:500,days:30,devices:3,bytes:link.bytes}],coins:[]}})
  if(path==="/api/me")return route.fulfill({json:me})
  if(path==="/api/links/abc"){
   expect(req.postDataJSON()).toEqual({action:"rotate"})
   link.url="https://sub.test/s/replaced"
   return route.fulfill({json:{ok:true}})
  }
  if(path==="/api/links/abc/nodes"){
   if(req.method()==="POST")saved=req.postDataJSON()
   return route.fulfill({json:saved?{ok:true}:{nodes}})
  }
  if(path.startsWith("/_next/")||["/mark.svg","/manrope.woff2"].includes(path))return route.fulfill({path:"out"+path})
  return route.abort()
 })
 await page.goto("/")
 await expect(page.getByText("100 GB used")).toBeInViewport()
 await expect(page.getByText("400 GB limit")).toBeInViewport()
 await expect(page.getByRole("progressbar",{name:"Current term data used"})).toHaveJSProperty("position",0.25)
 await expect(page.getByText(/^Resets /)).toBeInViewport()
 await page.getByRole("button",{name:"iOS",exact:true}).click()
 await expect(page.getByRole("link",{name:/Shadowrocket/})).toHaveAttribute("href",/id932747118/)
 await expect(page.getByLabel("Subscription URL")).toHaveValue(link.url)
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
 await page.getByRole("button",{name:"Copy to clipboard"}).click()
 await expect(page.getByText(/Copied|Select and copy manually/)).toBeVisible()
 await page.getByRole("button",{name:"Android"}).click()
 await expect(page.getByRole("link",{name:/Hiddify for Android/})).toHaveAttribute("href",/play.google.com/)
 await page.getByText("Show QR code").click()
 await expect(page.locator(".qr svg")).toBeVisible()
 await page.getByRole("button",{name:"Edit Nodes"}).click()
 await page.getByLabel("Tokyo").uncheck()
 await page.getByLabel("Amsterdam").uncheck()
 const save=page.getByRole("button",{name:"Save nodes"})
 await expect(save).toBeDisabled()
 await page.getByLabel("Amsterdam").check()
 await save.click()
 await expect(page.getByText(/Nodes saved/)).toBeVisible()
 expect(saved).toEqual({disabled:["Tokyo"]})
 await expect(page.getByLabel("Subscription URL")).toHaveValue(link.url)
 const reset=page.getByRole("button",{name:"Reset subscription link"})
 page.once("dialog",d=>d.dismiss())
 await reset.click()
 await expect(page.getByLabel("Subscription URL")).toHaveValue("https://sub.test/s/demo")
 page.once("dialog",d=>d.accept())
 await reset.click()
 await expect(page.getByLabel("Subscription URL")).toHaveValue("https://sub.test/s/replaced")
 await expect(page.getByText(/Old link revoked/)).toBeVisible()
})
