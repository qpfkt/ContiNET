import {HTTPException} from "hono/http-exception"
export const now=()=>Math.floor(Date.now()/1000)
export const stmt=(env,sql,...params)=>env.DB.prepare(sql).bind(...params)
export const one=async(env,...args)=>stmt(env,...args).first()
export const all=async(env,...args)=>(await stmt(env,...args).all()).results
export const run=(env,...args)=>stmt(env,...args).run()
export function check(condition,status=400,message="Invalid request"){
 if(!condition)throw new HTTPException(status,{message})
}
export function number(value,min=0,max=Number.MAX_SAFE_INTEGER){
 check(Number.isSafeInteger(value)&&value>=min&&value<=max);return value
}
export function label(value){
 check(typeof value==="string"&&/^[\p{L}\p{N} ._-]{1,48}$/u.test(value)&&value.trim());return value.trim()
}
export function audit(c,action,target){
 return stmt(c.env,"INSERT INTO audit(actor,action,target,at) VALUES (?,?,?,?)",c.get("user").id,action,target,now())
}
export async function change(c,action,target,...statements){
 await c.env.DB.batch([...statements,audit(c,action,target)])
 return c.json({ok:true})
}
export function staff(c,roles=["admin","owner"]){
 check(roles.includes(c.get("user").role),403,"Permission denied")
}
