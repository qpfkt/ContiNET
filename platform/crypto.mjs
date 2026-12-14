const enc=new TextEncoder()
const hex=bytes=>Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("")
const raw=value=>Uint8Array.from(value.match(/../g)||[],s=>parseInt(s,16))
export const token=(n=32)=>hex(crypto.getRandomValues(new Uint8Array(n)))
export const digest=async value=>hex(await crypto.subtle.digest("SHA-256",enc.encode(value)))
export function equal(a,b){
 if(typeof a!=="string"||typeof b!=="string"||a.length!==b.length)return false
 let diff=0
 for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i)
 return diff===0
}
async function key(secret){
 if(!/^[a-f0-9]{64}$/.test(secret))throw Error("Invalid encryption key")
 return crypto.subtle.importKey("raw",raw(secret),"AES-GCM",false,["encrypt","decrypt"])
}
export async function seal(env,id,value){
 const iv=crypto.getRandomValues(new Uint8Array(12))
 return hex(iv)+hex(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(id)},await key(env.MASTER_KEY),enc.encode(JSON.stringify(value))))
}
export async function open(env,id,value){
 const bytes=await crypto.subtle.decrypt({name:"AES-GCM",iv:raw(value.slice(0,24)),additionalData:enc.encode(id)},await key(env.MASTER_KEY),raw(value.slice(24)))
 return JSON.parse(new TextDecoder().decode(bytes))
}
export async function hash(env,pass,salt=token(16)){
 if(!env.PEPPER||env.PEPPER.length<32)throw Error("Missing pepper")
 let bytes=enc.encode(JSON.stringify([env.PEPPER,pass]))
 // Bound each Web Crypto call to the Workers iteration ceiling.
 for(let i=0;i<6;i++){
 const material=await crypto.subtle.importKey("raw",bytes,"PBKDF2",false,["deriveBits"])
 bytes=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",iterations:100000,salt:enc.encode(salt+":"+i)},material,256)
 }
 return salt+"."+hex(bytes)
}
export async function verify(env,value,stored){
 const result=await hash(env,value,stored?.split(".")[0])
 return equal(result,stored)
}
export async function otp(secret,step){
 const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
 if(!/^[A-Z2-7]{32}$/.test(secret))throw Error("Invalid authenticator secret")
 const bits=[...secret].map(ch=>alphabet.indexOf(ch).toString(2).padStart(5,"0")).join("")
 const k=await crypto.subtle.importKey("raw",Uint8Array.from(bits.match(/.{8}/g),b=>parseInt(b,2)),{name:"HMAC",hash:"SHA-1"},false,["sign"])
 const data=new DataView(new ArrayBuffer(8));data.setBigUint64(0,BigInt(step))
 const mac=new DataView(await crypto.subtle.sign("HMAC",k,data))
 return String((mac.getUint32(mac.getUint8(19)&15)&0x7fffffff)%1000000).padStart(6,"0")
}
