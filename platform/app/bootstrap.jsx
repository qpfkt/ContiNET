"use client"
import {useState} from "react"
import {api,QR,formData} from "./common"
import {Button} from "../components/button"
export function Bootstrap({access,run,finish}){
 const [secret]=useState(()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[x%32]).join(""))
 return <section className="mx-auto mt-10 max-w-md"><h1>Create the owner account</h1>
 <p>Scan with your authenticator app. Keep the authenticator entry and password safe. This setup can only be used once.</p>
 <QR value={"otpauth://totp/ContiNET:Owner?secret="+secret+"&issuer=ContiNET"}/>
 <form className="stack" onSubmit={e=>{e.preventDefault();const d=formData(e.currentTarget);run(async()=>{await api("bootstrap",{...d,secret,key:access});finish();return {message:"Owner created. Wait for the next authenticator code to sign in."}})}}>
 <label>Username<input name="username" required minLength={3} maxLength={32} autoComplete="username"/></label>
 <label>Password<input name="password" type="password" required minLength={12} maxLength={256} autoComplete="new-password"/></label>
 <label>Current authenticator code<input name="otp" required inputMode="numeric" pattern="[0-9]{6}"/></label>
 <Button type="submit" variant="default">Create owner account</Button></form></section>
}
