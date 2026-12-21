// Browser smoke test of the actual staged UI. Intercept all networking, including Supabase.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch(
  process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {},
);
const root = "http://localhost:4777/Codi/";
const url = root + "don-hang-staging/auth.html";
const script = `
export function createClient(url,key,{auth:opts}){
 const login=email=>{const session={user:{email}};sessionStorage.test=email;return {data:{session}}};
 return {auth:{
   getSession:async()=>({data:{session:sessionStorage.test?{user:{email:sessionStorage.test}}:null}}),
   signInWithPassword:async({email,password})=>password==='bad'?{error:{code:'invalid_credentials'}}:login(email),
   signInWithOAuth:async({provider,options})=>{
     if(provider!=='google'||opts.flowType!=='pkce')throw Error();
     location.href=options.redirectTo+'?code=abc';return {};
   },
   exchangeCodeForSession:async code=>code==='abc'?login('owner@example.test'):{error:{}},
   resetPasswordForEmail:async email=>({data:{}}),
   updateUser:async()=>({data:{}}),
   signUp:async()=>({data:{user:{}}}),
   verifyOtp:async({type,token})=>token!=='123456'?{error:{}}:login(type==='signup'?'staff@example.test':'owner@example.test')
 },rpc:async(name,args)=>{
   if(name==='preview_codi_invite')return {data:{shop:'<svg onload=alert(1)>',email:'staff@example.test',role:'editor'}};
   if(name==='accept_codi_invite'){if(sessionStorage.accepted)throw Error('replayed');sessionStorage.accepted='yes';return {data:'B'}}
   if(name==='my_studio_workspaces'&&sessionStorage.retry){
      if(sessionStorage.retry==='1'){sessionStorage.retry='2';return {error:{status:503}}}
      return {data:[{workspace_id:'A',role:'owner'},{workspace_id:'B',role:'editor'}]};
   }
   if(name==='my_studio_workspaces')return {data:[{workspace_id:'B',role:sessionStorage.accepted?'editor':'owner'}]};
   throw Error(name)
 }}
}`;
const errors = [];
async function open(suffix = "") {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(4500);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", async (d) => {
    errors.push("unexpected dialog");
    await d.dismiss();
  });
  await page.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === "esm.sh")
      return route.fulfill({
        body: script,
        contentType: "text/javascript",
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    if (!u.href.startsWith(root)) return route.abort();
    const f = u.pathname.slice(6);
    if (["studio-staging/", "don-hang-staging/"].includes(f))
      return route.fulfill({ contentType: "text/html", body: "shop" });
    if (f === "don-hang-staging/cloud-config.js")
      return route.fulfill({
        body: 'window.CODI_CLOUD={url:location.origin,publishableKey:""}',
        contentType: "text/javascript",
      });
    if (
      ![
        "don-hang-staging/auth.html",
        "don-hang-staging/auth-icons.mjs",
        "don-hang-staging/auth.mjs",
        "shared/auth.mjs",
        "brand/icon-192.png",
        "brand/codi-icon.svg",
      ].includes(f)
    )
      return route.abort();
    return route.fulfill({
      body: readFileSync(new URL("../" + f, import.meta.url)),
      contentType: f.endsWith(".html")
        ? "text/html"
        : f.endsWith(".mjs")
          ? "text/javascript"
          : f.endsWith("png")
            ? "image/png"
            : "image/svg+xml",
    });
  });
  await page.goto(url + suffix);
  await page.waitForSelector("#email");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  return page;
}
const act = (p, a) => p.click('[data-do="' + a + '"]');
const send = (p) => p.click("form .primary");
async function invited() {
  const p = await open();
  await act(p, "invite");
  await p.fill("#ticket", "a".repeat(32));
  await send(p);
  await p.waitForSelector("#name");
  assert.equal(await p.locator(".notice svg").count(), 0);
  assert.ok((await p.isEditable("#email")) === false);
  return p;
}
try {
  let p = await open();
  if (process.env.AUTH_SCREEN)
    await p.screenshot({ path: process.env.AUTH_SCREEN });
  await p.fill("#email", "owner@example.test");
  await p.fill("#pw", "bad");
  await send(p);
  await p.waitForSelector("#error:not(:empty)");
  await p.uncheck("#keep");
  await p.fill("#pw", "password");
  await send(p);
  await p.waitForURL(root + "don-hang-staging/");
  assert.equal(
    await p.evaluate(() => sessionStorage.getItem("codi-session")),
    "tab",
  );
  console.log("PASS password, invalid credentials, tab-only session");
  p = await open();
  await act(p, "google");
  await p.waitForURL(root + "don-hang-staging/");
  assert.equal(
    await p.evaluate(() => sessionStorage.getItem("codi-pending-google")),
    null,
  );
  console.log("PASS Google callback");
  p = await open("?error=access_denied");
  assert.match(await p.innerText("#error"), /Google/);
  p = await invited();
  await act(p, "google");
  await p.waitForSelector("#error:not(:empty)");
  assert.match(await p.innerText("#error"), /không khớp/);
  assert.equal(await p.evaluate(() => sessionStorage.accepted), undefined);
  console.log("PASS cancelled Google and mismatched invitation");
  p = await invited();
  await p.evaluate(() => {
    sessionStorage.retry = "1";
    sessionStorage.codi_active_workspace = "A";
  });
  await p.fill("#name", "Mai");
  await p.fill("#pw", "password");
  await p.fill("#again", "password");
  await send(p);
  await p.fill("#otp", "123456");
  await send(p);
  await p.waitForSelector("#error:not(:empty)");
  await act(p, "continue");
  await p.waitForURL(root + "studio-staging/");
  assert.equal(
    await p.evaluate(() => sessionStorage.getItem("codi_active_workspace")),
    "B",
  );
  console.log(
    "PASS invite, shop name escaping, email confirmation, staff routing",
  );
  for (const a of ["recover", "first"]) {
    p = await open();
    await act(p, a);
    await p.fill("#email", "owner@example.test");
    await send(p);
    await p.fill("#otp", "111111");
    await send(p);
    await p.waitForSelector("#error:not(:empty)");
    await p.fill("#otp", "123456");
    await send(p);
    await p.waitForSelector("#again");
    assert.equal(
      await p.evaluate(() => sessionStorage.getItem("codi-session")),
      "tab",
    );
    await p.reload();
    await p.waitForSelector("#again");
    await p.fill("#pw", "password");
    await p.fill("#again", "password");
    await send(p);
    await act(p, "continue");
    await p.waitForURL(root + "don-hang-staging/");
    console.log("PASS " + a);
  }
  p = await open("?from=studio");
  await act(p, "google");
  await p.waitForURL(root + "studio-staging/");
  p = await open("?from=studio");
  await p.evaluate(() =>
    sessionStorage.setItem(
      "codi-pending-google",
      JSON.stringify({ preferStudio: true, time: Date.now() }),
    ),
  );
  await p.goto(url + "?error=access_denied");
  await p.fill("#email", "owner@example.test");
  await p.fill("#pw", "password");
  await send(p);
  await p.waitForURL(root + "studio-staging/");
  console.log("PASS Studio destination survives Google cancellation");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
