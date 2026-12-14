import {usd,gb} from "./common"

export function World(){
 return <div className="world" aria-hidden="true"><img src="/orbit.svg" width="640" height="620" alt=""/></div>
}

export function Landing({config}){
 const signup=(config.panel||"/")+"/#signup"
 const plan=config.plans[0]
 return <>
  <section className="cyber-hero" aria-labelledby="landing-title">
   <div className="cyber-copy">
    <div className="cyber-kicker"><span className="cyber-dot" aria-hidden="true"/> VPN ACCESS  /  CONTINET</div>
    <h1 id="landing-title">One link.<br/><span>Your network.</span></h1>
    <p className="cyber-lead">Choose your VPN locations and import one subscription link across your devices. Change your selection anytime from the dashboard.</p>
    <div className="cyber-actions"><a className="cta" href={signup}>{config.publicSignup?"Create an account":"Get started with an invite"}<span aria-hidden="true">↗</span></a><a className="cyber-text-link" href="#how">How it works <span aria-hidden="true">↓</span></a></div>
    {plan&&<div className="hero-offer"><span className="hero-offer__price">{usd(plan.cents)}</span><span className="hero-offer__details">{plan.days} days <i/> {plan.bytes?gb(plan.bytes):"No data cap"} <i/> {plan.devices||"Unlimited"} devices</span></div>}
   </div>
   <div className="cyber-visual" aria-label="Illustration of ContiNET's global network">
    <div className="cyber-visual-top"><span>FIG. 01  /  GLOBAL NETWORK</span><span>VPN</span></div>
    <div className="cyber-orbit"><World/><span className="cyber-crosshair cyber-crosshair-a"/><span className="cyber-crosshair cyber-crosshair-b"/></div>
    <div className="cyber-visual-caption"><span>PROTOCOLS</span> VLESS Reality &nbsp; / &nbsp; Hysteria2</div>
   </div>
  </section>
  <section id="how" className="cyber-steps" aria-labelledby="how-title"><div className="cyber-steps-heading"><span className="eyebrow">GET CONNECTED</span><h2 id="how-title">Three steps. One subscription.</h2></div><div className="cyber-steps-grid">{[
   ["01","Create your account","Choose a username and save your recovery code."],
   ["02","Choose your plan","See your data, device allowance, and renewal details before you buy."],
   ["03","Import and connect","Add your subscription link to a compatible VPN app."],
  ].map(([number,title,description])=><article key={number}><span>{number}</span><h3>{title}</h3><p>{description}</p></article>)}</div></section>
  <section className="cyber-plans" id="plans" aria-labelledby="plans-title"><div className="cyber-section-heading"><div><span className="eyebrow">STRAIGHTFORWARD PRICING</span><h2 id="plans-title">Plans &amp; limits</h2></div><p>Plan availability and terms are shown before checkout.</p></div>{plan?<article className="plan-card"><div><span className="eyebrow">{plan.title}</span><p className="plan-price">{usd(plan.cents)}<small> / {plan.days} days</small></p></div><div className="plan-includes"><span>{plan.bytes?gb(plan.bytes)+" data":"No data cap"}</span><span>{plan.devices||"Unlimited"} devices</span><span>Manage and renew from your account</span></div><a className="cta" href={signup}>{config.publicSignup?"Choose plan":"Join by invite"}<span aria-hidden="true">↗</span></a></article>:<article className="plan-card"><div><span className="eyebrow">PLANS</span><h3>Availability by invite</h3></div><p>{config.publicSignup?"Create an account to see available plans.":"Registration is invite-only. Contact support for access."}</p><a className="cta" href={signup}>{config.publicSignup?"Create an account":"Use an invite"}<span aria-hidden="true">↗</span></a></article>}</section>
  <section className="cyber-faq" id="faq" aria-labelledby="faq-title"><div className="cyber-section-heading"><div><span className="eyebrow">HELP CENTER</span><h2 id="faq-title">Common questions</h2></div><p>What to know before importing your link.</p></div><div>{[
   ["Which apps work with ContiNET?","Use a VPN client that supports VLESS Reality or Hysteria2. Import your subscription URL and refresh it to see the available locations."],
   ["How do I add funds?","Open Balance in the customer portal. Available automatic payment methods are shown there; or contact support for help."],
   ["What if I forget my password?","Choose Reset password on the sign-in screen and use your saved recovery code."],
   ["Do I need an email address?","No email is required for the account flow. Support replies remain in your account."]
  ].map(([q,a])=><details key={q}><summary>{q}</summary><p>{a}</p></details>)}</div></section>
  <footer><span>© ContiNET / PRIVATE VPN ACCESS</span><a href={config.panel}>Customer portal <span aria-hidden="true">↗</span></a></footer>
 </>
}
