// Only fixed event names and numeric counts. Request paths can contain credentials.
export function report(event,counts={}){
 console.error({event,...counts})
}
export async function isolated(event,task){
 try{await task();return true}
 catch{report(event);return false}
}
