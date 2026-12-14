import {projectLocations} from "./location-order.mjs"
import {open} from "./crypto.mjs"
import {check} from "./lib.mjs"

const valid=name=>typeof name==="string"&&/^[A-Za-z0-9][A-Za-z0-9 -]{0,23}$/.test(name)
export function validateLocationEdit({method,path,body}){
 if(method!=="POST")return
 if(path==="nodes-order"){
  const names=body?.names
  check(Array.isArray(names)&&names.length>0&&names.every(valid)&&new Set(names).size===names.length,400,"Refresh the server list and try again.")
 }else if(/^nodes\/[^/]+$/.test(path)&&body?.name!=null){
  check(typeof body.name==="string"&&(!body.name.trim()||valid(body.name.trim())),400,"Use up to 24 letters, numbers, spaces or hyphens. Start with a letter or number.")
 }
}

// Apply queued display changes in agent order. Never return command bodies:
// they may contain replacement proxy or NordVPN credentials.
export async function previewLocations(env,server){
 const queue=JSON.parse(server.queue)
 delete server.queue
 server.pendingCommands=queue.length
 if(!queue.length||!server.report)return
 for(const row of queue)server.report=projectLocations(server.report,await open(env,row.id,row.body))
}
