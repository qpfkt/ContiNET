import {validateLocationEdit} from "./locations.mjs"
import { token, digest, open, seal } from "./crypto.mjs"
import { now, stmt, one, all, check, number, label, staff, change, audit } from "./lib.mjs"

export function usagePeriod(link,time=now()) {
  return link.term_start ?? month(link.reset_day,time)
}
export function currentUsage(link,record,time=now()) {
  return record.period===usagePeriod(link,time) || (link.carry_from!=null && record.period===link.carry_from) ? record.used : 0
}
export function month(day, time = now()) {
  const date = new Date(time * 1000)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - (date.getUTCDate() < day ? 1 : 0), day) / 1000
}
function active(row) {
  return !!row.enabled && !row.suspended && (!row.uid || row.expires > now())
}
function selection(row) {
  const saved = JSON.parse(row.selection)
  // Empty default assignments on a fresh server select every country once.
  return Array.isArray(saved) ? {nodes:saved, revision:"initial", all:!!row.auto && !saved.length} : saved
}
function validNames(nodes) {
  check(Array.isArray(nodes) && nodes.every(n => typeof n === "string" && n.length <= 64 && !/[\r\n]/.test(n)))
  return nodes
}
function validHealth(value) {
  if(value==null)return []
  check(Array.isArray(value)&&value.length<=32)
  return value.map(row=>{
    check(row&&typeof row.name==="string"&&row.name.length<=64&&!/[\r\n]/.test(row.name))
    check(Array.isArray(row.samples)&&row.samples.length<=12)
    const samples=row.samples.map(sample=>{
      check(Array.isArray(sample)&&sample.length===3)
      const [at,ok,ms]=sample
      check(Number.isSafeInteger(at)&&at>0&&at<=now()+300&&at>=now()-86400)
      check(ok===0||ok===1)
      check(ms===null||(Number.isSafeInteger(ms)&&ms>0&&ms<=32000))
      return [at,ok,ms]
    })
    return {name:row.name,samples}
  })
}
// A speed test result is aggregate numbers only: bit/s, milliseconds, when, and a short problem.
// Anything else an agent sends is dropped, and the whole block stays bounded like the health samples.
function validSpeed(value) {
  if(value==null)return null
  check(typeof value==="object"&&!Array.isArray(value))
  const job=value.job==null?null:value.job
  if(job){
    check(typeof job==="object"&&!Array.isArray(job))
    check(typeof job.id==="string"&&/^[\w-]{1,64}$/.test(job.id))
    check(typeof job.node==="string"&&job.node.length<=64&&!/[\r\n]/.test(job.node))
    check(Number.isSafeInteger(job.at)&&job.at>0&&job.at<=now()+300&&job.at>=now()-86400)
  }
  check(typeof value.running==="boolean")
  check(!value.running||job)
  check(Array.isArray(value.results)&&value.results.length<=8)
  const results=value.results.map(row=>{
    check(row&&typeof row==="object"&&!Array.isArray(row))
    check(typeof row.name==="string"&&row.name.length<=64&&!/[\r\n]/.test(row.name))
    check(Number.isSafeInteger(row.at)&&row.at>0&&row.at<=now()+300&&row.at>=now()-86400)
    check(Number.isSafeInteger(row.down)&&row.down>=0&&row.down<=1e12)
    check(Number.isSafeInteger(row.up)&&row.up>=0&&row.up<=1e12)
    check(row.latency==null||(Number.isSafeInteger(row.latency)&&row.latency>0&&row.latency<=60000))
    check(row.problem==null||(typeof row.problem==="string"&&row.problem.length<=200&&!/[\r\n]/.test(row.problem)))
    return {name:row.name,at:row.at,down:row.down,up:row.up,latency:row.latency??null,problem:row.problem||""}
  })
  return {job:job&&{id:job.id,node:job.node,at:job.at},running:value.running,results}
}
// Use the same transactional check on checkout and on the first usable heartbeat.
// The existing purchase trigger debits the ledger, starts the plan and updates
// the user, which also clears their intent. Concurrent agents cannot debit twice.
export function activateReady(env, {intent=null,server=null}) {
  return stmt(env,`INSERT INTO purchases(id,uid,plan,previous,at,renew)
    SELECT pp.id,pp.uid,pp.plan,pp.previous,unixepoch(),pp.renew
    FROM pending_purchases pp JOIN users u ON u.id=pp.uid JOIN plans p ON p.id=pp.plan
    WHERE pp.created>unixepoch()-600 AND u.expires=pp.previous
    AND u.role='customer' AND u.suspended=0 AND p.active=1 AND p.cents=pp.cents
    AND u.balance>=p.cents AND (pp.automatic=0 OR (u.renew=1 AND u.plan=pp.plan))
    AND ${intent!==null?"pp.id=?":"1"} AND EXISTS(
      SELECT 1 FROM links l JOIN assignments a ON a.link=l.id JOIN ready_servers r ON r.id=a.server
      WHERE l.uid=pp.uid AND l.enabled=1 AND a.payload IS NOT NULL
      AND ${server!==null?"a.server=?":"1"})`,...[intent,server].filter(x=>x!==null))
}

export async function provision(env, uid, name, firstOnly=false) {
  const id = token(16), secret = token(16)
  return [
    // Two first checkouts can read an empty account before either batch commits.
    stmt(env, `INSERT INTO links(id,uid,token,secret,name) SELECT ?,?,?,?,?
      WHERE ?=0 OR NOT EXISTS(SELECT 1 FROM links WHERE uid=?)`,
      id, uid, await digest(secret), await seal(env,id,secret), name, +firstOnly, uid),
    stmt(env, `INSERT INTO assignments(server,link,local_id) SELECT id,?,? FROM servers
      WHERE enabled=1 AND credential IS NOT NULL AND EXISTS(SELECT 1 FROM links WHERE id=?)
      AND (SELECT count(*) FROM assignments WHERE server=servers.id)<1000`, id, id, id)
  ]
}

export async function links(env, uid, {includeAssignments=!uid}={}) {
  const where = uid ? " WHERE l.uid=?" : uid===null ? " WHERE l.uid IS NULL" : ""
  const params = uid ? [uid] : []
  const list = await all(env, "SELECT l.* FROM quota_links l"+where, ...params)
  const rows = await all(env, "SELECT a.server,a.link,a.selection,a.auto,a.used,a.period FROM assignments a JOIN links l ON a.link=l.id"+where, ...params)
  const reports = await all(env, "SELECT id,report FROM servers WHERE enabled AND seen>? AND report IS NOT NULL", now()-150)
  const devices = new Map()
  for (const server of reports) {
    const report = await open(env, server.id, server.report)
    for (const entry of report.links) {
      if (!devices.has(entry.link)) devices.set(entry.link,new Set())
      for (const ip of entry.devices) devices.get(entry.link).add(ip)
    }
  }
  return Promise.all(list.map(async ({secret, token:unused, hidden_nodes, ...r}) => {
    const assignments = rows.filter(x => x.link === r.id)
    const used = assignments.reduce((n,a) => n + currentUsage(r,a), 0)
    const reset = usagePeriod(r)
    const d = new Date(reset*1000)
    const nextReset = r.term_end ?? Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,r.reset_day)/1000
    const link = {...r, url:env.SUB_ORIGIN+"/s/"+await open(env,r.id,secret), live:[...(devices.get(r.id)||[])], used, nextReset}
    if (includeAssignments) link.assignments = assignments.map(a => ({server:a.server, auto:!!a.auto, nodes:selection(a).nodes}))
    return link
  }))
}

function failedLocations(report) {
  const failedNodes = new Set()
  for(const {name,samples} of report.health||[]){
    const latest=samples.reduce((last,s)=>!last||s[0]>=last[0]?s:last,null)
    if(latest?.[1]===0)failedNodes.add(name)
  }
  return failedNodes
}

// vpn.py emits one VLESS URL per location followed by its optional HY2 URL.
// Scope the opaque ID to this assignment. Labels and ordering can change independently.
async function groupedNodes(a, urls) {
  const groups = []
  for (const url of urls) {
    if (url.startsWith("hysteria2://") && groups.length) groups.at(-1).urls.push(url)
    else groups.push({urls:[url]})
  }
  const names = selection(a).nodes
  return Promise.all(groups.map(async ({urls},i)=>{
    const [base,fragment] = urls[0].split("#")
    const id = (await digest(JSON.stringify([a.server,a.link,base.split("@")[0]]))).slice(0,32)
    let name = names[i] || "Node "+(i+1)
    if (fragment) {
      try { name = decodeURIComponent(fragment) } catch { /* malformed label */ }
    }
    return {id,name,urls}
  }))
}

async function editNodes(c) {
  staff(c,["customer"])
  const e=c.env, uid=c.get("user").id
  const row=await one(e,`SELECT l.*,u.suspended,u.expires FROM links l JOIN users u ON u.id=l.uid
    WHERE l.id=? AND l.uid=?`,c.req.param("id"),uid)
  check(row && active(row),404,"Unavailable")
  const records=await all(e,`SELECT a.*,s.name,s.report,r.id AS ready FROM assignments a
    JOIN servers s ON s.id=a.server LEFT JOIN ready_servers r ON r.id=s.id
    WHERE a.link=? AND s.enabled=1 AND a.payload IS NOT NULL ORDER BY s.name,s.id`,row.id)
  const hidden=new Set(JSON.parse(row.hidden_nodes))
  const nodes=[], available=new Map()
  for (const a of records) {
    const failed=a.ready ? failedLocations(await open(e,a.server,a.report)) : new Set()
    const urls=await open(e,a.server+":"+row.id,a.payload)
    for (const {id,name} of await groupedNodes(a,urls)) {
      const online=!!a.ready && !failed.has(name.replace(/^\p{Regional_Indicator}{2} /u,""))
      nodes.push({id,name,server:a.name,selected:!hidden.has(id),online})
      available.set(id,online ? a : null)
    }
  }
  if (c.req.method==="GET") return c.json({nodes})
  const {disabled}=(await c.req.json())||{}
  check(Array.isArray(disabled) && disabled.every(id=>available.has(id)) && new Set(disabled).size===disabled.length)
  const excluded=new Set(disabled)
  const remaining=nodes.find(n=>n.online && !excluded.has(n.id))
  check(remaining,409,"Keep at least one online node selected.")
  const selected=available.get(remaining.id)
  const saved=await one(e,`UPDATE links SET hidden_nodes=? WHERE id=? AND uid=? AND enabled=1
    AND token=? AND hidden_nodes=? AND EXISTS (SELECT 1 FROM assignments a JOIN ready_servers r ON r.id=a.server
      WHERE a.link=links.id AND a.server=? AND a.payload=?) RETURNING id`,
    JSON.stringify(disabled),row.id,uid,row.token,row.hidden_nodes,selected.server,selected.payload)
  check(saved,409,"Nodes changed. Refresh and try again.")
  return c.json({ok:true})
}

async function subscription(c) {
  const e = c.env
  const row = await one(e, "SELECT l.*,u.suspended,u.expires FROM quota_links l LEFT JOIN users u ON u.id=l.uid WHERE l.token=?", await digest(c.req.param("key")))
  check(row && active(row),404,"Unavailable")
  const records = await all(e, "SELECT a.*,r.id AS ready FROM assignments a JOIN servers s ON s.id=a.server LEFT JOIN ready_servers r ON r.id=s.id WHERE a.link=? ORDER BY s.name", row.id)
  const hidden = new Set(JSON.parse(row.hidden_nodes))
  const lines = []
  let total = 0
  for (const a of records) {
    total += currentUsage(row,a)
    if (!a.ready || !a.payload) continue
    const urls=await open(e,a.server+":"+row.id,a.payload)
    if (!hidden.size) lines.push(...urls)
    else for (const node of await groupedNodes(a,urls)) {
      if (!hidden.has(node.id)) lines.push(...node.urls)
    }
  }
  check(lines.length,503,"Provisioning")
  const data = new TextEncoder().encode("REMARKS=ContiNET\n"+lines.join("\n")+"\n")
  let binary = ""
  for (const byte of data) binary += String.fromCharCode(byte)
  return c.text(btoa(binary),200,{"Profile-Title":"ContiNET","Subscription-Userinfo":"upload=0; download="+total+"; total="+row.bytes+"; expire="+(row.expires||0)})
}

// Import only on first contact. Keep the original token, link filters, usage period
// and local identifier. Private sing-box keys stay on the originating machine.
async function migrate(e,s,links) {
  const batch = []
  for (const l of links) {
    check(/^[a-f0-9]{32}$/.test(l.token) && /^[\w-]{1,64}$/.test(l.id))
    check(typeof l.name === "string" && l.name.length > 0 && l.name.length <= 80 && !/[\r\n]/.test(l.name))
    const id = token(16)
    const settings = {nodes:validNames(l.nodes), revision:"import", legacy:true}
    batch.push(
      stmt(e, "INSERT INTO links(id,token,secret,name,bytes,devices,reset_day) VALUES(?,?,?,?,?,?,?)", id, await digest(l.token), await seal(e,id,l.token), l.name,number(l.bytes),number(l.limit),number(l.day,1,28)),
      stmt(e, "INSERT INTO assignments(server,link,local_id,selection,auto) VALUES(?,?,?,?,?)", s.id,id,l.id,JSON.stringify(settings),+!!l.auto)
    )
  }
  batch.push(stmt(e, "INSERT OR IGNORE INTO assignments(server,link,local_id) SELECT ?,id,id FROM links WHERE uid IS NOT NULL",s.id))
  batch.push(stmt(e, "UPDATE servers SET seen=? WHERE id=?",now(),s.id))
  await e.DB.batch(batch)
}

// Oldest active seats win simultaneous claims. Count a device on two servers
// once. Never reserve an idle seat over an active one on another server.
export function remoteSeats(reports, local, link, limit) {
  if (!limit) return []
  const seats = new Map()
  for (const report of reports) {
    const row = report.links.find(x => x.link === link)
    if (!row) continue
    for (const [index,ip] of row.devices.entries()) {
      const seat = seats.get(ip) || {ip, since:Infinity, active:false, peer:false}
      seat.since = Math.min(seat.since, row.since?.[index] ?? report.seen)
      seat.active ||= (row.idle?.[index] || 0) < 10
      seat.peer ||= report.id !== local
      seats.set(ip,seat)
    }
  }
  return [...seats.values()].sort((a,b) => Number(b.active)-Number(a.active) || a.since-b.since || a.ip.localeCompare(b.ip))
    .slice(0,limit).filter(x=>x.peer).map(x=>x.ip)
}

async function sync(c) {
  const e = c.env
  const s = await one(e, "SELECT * FROM servers WHERE credential=? AND enabled=1", await digest(c.req.header("Authorization")||""))
  check(s,403)
  const b = await c.req.json()
  check(Array.isArray(b.nodes) && Array.isArray(b.links) && b.links.length<=1000)
  const local = new Map(b.links.map(x=>[x.id,x]))
  check(local.size === b.links.length)
  const batch = [], report = {nodes:b.nodes, links:[], version:b.version, nord:b.nord, healthy:b.healthy, health:validHealth(b.health), speed:validSpeed(b.speed), done:b.done||[], failed:b.failed||[]}
  if (!s.seen) await migrate(e,s,b.links)
  const rows = await all(e,`SELECT a.*,l.name,l.secret,l.enabled,l.uid,l.bytes,l.devices,l.reset_day,l.term_start,l.term_end,l.carry_from,l.epoch,u.suspended,u.expires
      FROM assignments a JOIN quota_links l ON a.link=l.id LEFT JOIN users u ON u.id=l.uid WHERE a.server=?`,s.id)
  // No URL from an earlier heartbeat should survive a missing link or stale key.
  const failedNodes = failedLocations(report)
  const healthy = b.healthy===true && b.nodes.some(node=>node?.name && !failedNodes.has(node.name))
  for (const r of rows) {
    const l = local.get(r.local_id)
    r.config = selection(r)
    r.key = await open(e,r.link,r.secret)
    if (!l || l.token !== r.key || (l.epoch||0) !== r.epoch) {
      if (r.payload) batch.push(stmt(e,"UPDATE assignments SET payload=NULL WHERE server=? AND link=? AND payload=?",s.id,r.link,r.payload))
      continue
    }
    check(Array.isArray(l.urls) && l.urls.every(url=>/^(vless|hysteria2):\/\/[^\r\n]+$/.test(url)))
    check(Array.isArray(l.devices) && l.devices.every(ip=>typeof ip==="string" && ip.length<=64))
    if (l.devices.length) report.links.push({link:r.link,devices:l.devices,since:l.since,idle:l.idle})
    const period = usagePeriod(r)
    const used = Math.max(currentUsage(r,r), number(currentUsage(r,l)))
    const aad = s.id+":"+r.link
    // Accept local renames and auto-adds only after this assignment was applied.
    const acknowledged = l.selection === r.config.revision || (r.config.revision === "import" && !l.selection)
    if (acknowledged) {
      r.config.nodes = validNames(l.nodes)
      delete r.config.all
    }
    const settings = JSON.stringify(r.config)
    let payload = r.payload
    if (!acknowledged || !l.urls.length || !l.nodes.some(n=>!failedNodes.has(n))) payload=null
    else if (!payload || JSON.stringify(await open(e,aad,payload))!==JSON.stringify(l.urls)) {
      payload = await seal(e,aad,l.urls)
    }
    if (r.period!==period || used!==r.used || payload!==r.payload || settings!==r.selection) {
      // A concurrent rotation, assignment or reset must win over an old heartbeat.
      batch.push(stmt(e,`UPDATE assignments SET used=CASE WHEN period=? THEN max(used,?) ELSE ? END,period=?,payload=?,selection=?
        WHERE server=? AND link=? AND selection=? AND EXISTS(SELECT 1 FROM quota_links WHERE id=? AND epoch=? AND secret=? AND term_start IS ?)`,
        period,used,used,period,payload,settings,s.id,r.link,r.selection,r.link,r.epoch,r.secret,r.term_start))
    }
  }
  for (const [status,ids] of [["done",report.done],["failed",report.failed]]) {
    check(Array.isArray(ids) && ids.length <= 8)
    for (const id of ids) batch.push(stmt(e,"UPDATE commands SET status=?,body='' WHERE server=? AND id=? AND status='queued'",status,s.id,id))
  }
  const seen = now()
  batch.push(stmt(e,"UPDATE servers SET seen=?,report=?,applied=?,guard_ok=? WHERE id=? AND credential=?",seen,await seal(e,s.id,report),number(b.revision||0),+healthy,s.id,s.credential))
  if (healthy) batch.push(activateReady(e,{server:s.id}))
  const results=await e.DB.batch(batch)
  // Include newly activated plans in this same response to the provisioning agent.
  if (healthy && results.at(-1).meta.changes) {
    const current = await all(e,`SELECT l.id,l.bytes,l.devices,l.enabled,l.term_start,l.term_end,l.carry_from,u.expires,u.suspended
      FROM assignments a JOIN quota_links l ON l.id=a.link JOIN users u ON l.uid=u.id WHERE a.server=?`,s.id)
    const byId=new Map(current.map(r=>[r.id,r]))
    for (const r of rows) if (r.uid) Object.assign(r,byId.get(r.link)||{enabled:0})
  }
  const other = await all(e,"SELECT id,report,seen FROM servers WHERE enabled=1 AND id<>? AND seen>? AND report IS NOT NULL",s.id,seen-150)
  const reports = await Promise.all(other.map(async x=>({id:x.id,seen:x.seen,...await open(e,x.id,x.report)})))
  reports.push({id:s.id,seen,...report})
  const usage = await all(e,`SELECT link,period,sum(used) used FROM assignments WHERE server<>? AND link IN
    (SELECT link FROM assignments WHERE server=?) GROUP BY link,period`,s.id,s.id)
  const settings = rows.map(r=>{
    const period = usagePeriod(r)
    const peerBytes = usage.reduce((sum,x)=>sum+(x.link===r.link?currentUsage(r,x):0),0)
    const remote = remoteSeats(reports,s.id,r.link,r.devices)
    return {id:r.local_id,name:r.name,token:r.key,auto:!!r.auto,nodes:r.config.nodes,all:!!r.config.all,
      selection:r.config.revision,legacy:!!r.config.legacy,day:r.reset_day,bytes:r.bytes,limit:r.devices,
      remote,peerBytes,period,termStart:r.term_start,termEnd:r.term_end,carryFrom:r.carry_from,epoch:r.epoch,expires:r.expires,enabled:active(r)}
  })
  const queue = await all(e,"SELECT id,body FROM commands WHERE server=? AND status='queued' ORDER BY rowid LIMIT 8",s.id)
  const commands = await Promise.all(queue.map(async x=>({...await open(e,x.id,x.body),id:x.id})))
  return c.json({settings,revision:s.revision,commands,subscriptionOrigin:e.SUB_ORIGIN})
}

export function publicFleet(app) {
  app.get("/s/:key",subscription)
  app.post("/agent/register",async c=>{
    const b = await c.req.json()
    check(/^[0-9a-f]{64}$/.test(b.key) && /^[0-9a-f]{64}$/.test(b.invite))
    const row = await one(c.env,"UPDATE servers SET credential=?, enrollment=NULL WHERE enrollment=? AND deadline>? AND enabled=1 RETURNING id",await digest(b.key),await digest(b.invite),now())
    check(row,403)
    return c.json(row)
  })
  app.post("/agent/sync",sync)
}

export function adminFleet(app) {
  app.get("/api/links/:id/nodes",editNodes)
  app.post("/api/links/:id/nodes",editNodes)
  app.post("/api/servers/:id/rekey",async c=>{
    staff(c)
    const id=c.req.param("id"),invite=token()
    check(await one(c.env,"SELECT id FROM servers WHERE id=? AND enabled=1",id),404)
    await c.env.DB.batch([stmt(c.env,"UPDATE servers SET enrollment=?,deadline=?,credential=NULL,guard_ok=0,report=NULL WHERE id=?",await digest(invite),now()+900,id),audit(c,"server.rekey",id)])
    return c.json({id,invite})
  })
  app.post("/api/servers",async c=>{
    staff(c)
    const b=await c.req.json(),id=token(16),invite=token()
    const name = label(b.name)
    const existing = await one(c.env,"SELECT credential,deadline FROM servers WHERE name=?",name)
    check(!existing || (!existing.credential && existing.deadline<=now()),409,"Server name is in use")
    await c.env.DB.batch([
      stmt(c.env,"DELETE FROM servers WHERE name=? AND credential IS NULL AND deadline<=?",name,now()),
      stmt(c.env,"INSERT INTO servers(id,name,enrollment,deadline) VALUES(?,?,?,?)",id,name,await digest(invite),now()+900),
      audit(c,"server.invite",id)
    ])
    return c.json({id,invite})
  })
  app.post("/api/servers/:id/command",async c=>{
    staff(c)
    const b=await c.req.json(),server=c.req.param("id"),id=token(16)
    check(["POST","DELETE"].includes(b.method) && /^(nodes|nodes-order|nodes\/[A-Za-z0-9 -]+(\/test)?|nord|nord\/login|nord\/places\/[a-z-]+|speed)$/.test(b.path))
    if(b.path==="speed")check(b.method==="POST"&&typeof b.body?.node==="string"&&b.body.node.length>0&&b.body.node.length<=64&&!/[\r\n]/.test(b.body.node))
    validateLocationEdit(b)
    const command={method:b.method,path:b.path,body:b.body||{}}
    await c.env.DB.batch([stmt(c.env,"INSERT INTO commands(id,server,body,created) VALUES(?,?,?,?)",id,server,await seal(c.env,id,command),now()),
      stmt(c.env,"UPDATE servers SET revision=revision+1 WHERE id=?",server),audit(c,"server.command",server)])
    return c.json({ok:true,id})
  })
  app.post("/api/links",async c=>{
    staff(c)
    const b=await c.req.json()
    return change(c,"link.create",b.uid||"shared",...await provision(c.env,b.uid||null,label(b.name)))
  })
  app.post("/api/links/:id",async c=>{
    const b=await c.req.json(),id=c.req.param("id"),e=c.env
    const user=c.get("user")
    if(user.role==="customer") check(b.action==="rotate",403)
    else staff(c)
    const link=await one(e,"SELECT uid,reset_day FROM links WHERE id=?",id)
    check(link && (user.role!=="customer" || link.uid===user.id),404)
    if (b.action==="rotate") {
      const t=token(16)
      return change(c,"link.rotate",id,stmt(e,"UPDATE links SET token=?,secret=?,hidden_nodes='[]' WHERE id=? AND uid IS ?",await digest(t),await seal(e,id,t),id,link.uid),
        stmt(e,"UPDATE assignments SET payload=NULL WHERE link=?",id))
    }
    if (b.action==="reset-usage") {
      return change(c,"link.reset-usage",id,stmt(e,"UPDATE links SET epoch=epoch+1 WHERE id=?",id),
        stmt(e,"UPDATE assignments SET used=0 WHERE link=?",id))
    }
    if (b.action==="delete") return change(c,"link.delete",id,stmt(e,"DELETE FROM links WHERE id=?",id))
    if (b.action==="assign") {
      const existing=await one(e,"SELECT selection,auto FROM assignments WHERE server=? AND link=?",b.server,id)
      const settings={nodes:validNames(b.nodes),revision:token(8),legacy:existing?!!selection(existing).legacy:false}
      return change(c,"link.assign",id,stmt(e,`INSERT INTO assignments(server,link,local_id,selection,auto) VALUES(?,?,?,?,?)
        ON CONFLICT(server,link) DO UPDATE SET selection=excluded.selection,auto=excluded.auto,payload=NULL`,
        b.server,id,id,JSON.stringify(settings),+!!b.auto))
    }
    const day=link.uid?link.reset_day:number(b.day,1,28)
    return change(c,"link.edit",id,
      stmt(e,"UPDATE assignments SET period=? WHERE link=? AND period<>0 AND (SELECT reset_day FROM links WHERE id=?)<>?",month(day),id,id,day),
      stmt(e,"UPDATE links SET name=?,enabled=?,bytes=?,devices=?,reset_day=? WHERE id=?",label(b.name),+!!b.enabled,number(b.bytes),number(b.devices),day,id))
  })
}
