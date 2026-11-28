import {z} from "zod";
import {fail,origin,rawBody,type AppContext,type Fetcher} from "./http.ts";
const action="github_signin";
const provider="https://challenges.cloudflare.com";
const result=z.object({success:z.boolean(),action:z.string().optional(),hostname:z.string().optional()});

export function turnstileKey(c:AppContext){
  const {TURNSTILE_SITE_KEY:key,TURNSTILE_SECRET_KEY:secret}=c.env;
  if(!key&&!secret)return null;
  if(!key||!secret||!/^[A-Za-z0-9_-]{10,100}$/.test(key))
    fail(503,"challenge_configuration","Sign-in verification has not been configured correctly.");
  return key;
}

export function turnstilePage(c:AppContext,key:string,status:200|400=200){
  c.header("Content-Security-Policy",`default-src 'none'; script-src ${provider}; frame-src ${provider}; style-src 'unsafe-inline'; form-action 'self' https://github.com; frame-ancestors 'none'; base-uri 'none'`);
  const message=status===400?"Complete a fresh verification challenge and try again.":"Complete the verification to continue to GitHub.";
  return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Sign in · Aftermath</title><script src="${provider}/turnstile/v0/api.js" async defer></script>
    <style>html{color-scheme:dark light;font:16px system-ui}body{max-width:28rem;margin:12vh auto;padding:1rem}
    form{display:grid;gap:1rem}button{justify-self:start;padding:.65rem 1rem;font:inherit}a{color:inherit}</style></head>
    <body><main><a href="/">Aftermath</a><h1>Sign in</h1><p>${message}</p>
    <form method="post" action="/api/v1/auth/github"><div class="cf-turnstile" data-sitekey="${key}" data-action="${action}" data-size="flexible"></div>
    <button type="submit">Continue with GitHub</button></form></main></body></html>`,status);
}

export async function verifyTurnstile(c:AppContext,fetcher:Fetcher){
  const fields=new URLSearchParams(await rawBody(c,4096,"application/x-www-form-urlencoded"));
  const tokens=fields.getAll("cf-turnstile-response");
  if(tokens.length!==1||!tokens[0]||tokens[0].length>2048)return false;
  const response=await fetcher(provider+"/turnstile/v0/siteverify",{
    method:"POST",redirect:"manual",signal:AbortSignal.timeout(5000),
    body:new URLSearchParams({secret:c.env.TURNSTILE_SECRET_KEY??"",response:tokens[0]}),
  }).catch(()=>fail(502,"challenge_unavailable","Sign-in verification is unavailable. Try again."));
  if(!response.ok)fail(502,"challenge_unavailable","Sign-in verification is unavailable. Try again.");
  const decoded=result.safeParse(await response.json().catch(()=>null));
  return decoded.success&&decoded.data.success&&decoded.data.action===action&&decoded.data.hostname===new URL(origin(c)).hostname;
}
