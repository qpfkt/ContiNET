const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
export function base58(bytes){
 let n=0n, value=""
 for(const byte of bytes)n=n*256n+BigInt(byte)
 while(n){value=alphabet[Number(n%58n)]+value;n/=58n}
 for(const byte of bytes){if(byte)break;value="1"+value}
 return value
}
export function decode(value){
 if(typeof value!=="string"||value.length>64)return null
 let n=0n
 for(const c of value){
 const digit=alphabet.indexOf(c)
 if(digit<0)return null
 n=n*58n+BigInt(digit)
 }
 const bytes=[]
 while(n){bytes.unshift(Number(n%256n));n/=256n}
 for(const c of value){if(c!=="1")break;bytes.unshift(0)}
 return Uint8Array.from(bytes)
}
function segwit(value){
 if(!value.startsWith("ltc1")||value.length>90)return false
 const data=[...value.slice(4)].map(c=>"qpzry9x8gf2tvdw0s3jn54khce6mua7l".indexOf(c))
 if(data.length<11||data.some(x=>x<0)||data[0]>16)return false
 const gens=[0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3]
 let chk=1
 for(const d of [3,3,3,0,12,20,3,...data]){
 const top=chk>>>25
 chk=((chk&0x1ffffff)<<5)^d
 for(let i=0;i<5;i++)if((top>>>i)&1)chk^=gens[i]
 }
 const bits=(data.length-7)*5,bytes=Math.floor(bits/8)
 if(bits%8>=5||data.at(-7)&((1<<(bits%8))-1))return false
 return data[0]===0?chk===1&&[20,32].includes(bytes):chk===0x2bc830a3&&bytes>=2&&bytes<=40
}
export async function validAddress(network,value){
 if(typeof value!=="string")return false
 if(network==="LTC"&&value.startsWith("ltc1"))return segwit(value)
 const bytes=decode(value)
 if(network==="SOL")return bytes?.length===32&&bytes.some(x=>x!==0)
 if(bytes?.length!==25||!({TRON:[65],LTC:[48,50]})[network]?.includes(bytes[0]))return false
 const sha=data=>crypto.subtle.digest("SHA-256",data)
 const sum=new Uint8Array(await sha(await sha(bytes.slice(0,21))))
 return bytes.slice(21).every((v,i)=>v===sum[i])
}
