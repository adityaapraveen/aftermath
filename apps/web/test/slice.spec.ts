import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {expect,test,type Page} from "@playwright/test";

const execute=promisify(execFile);
const session = "e".repeat(64);

async function authenticate(page:Page, origin:string) {
  await page.context().addCookies([{name:"aftermath_session",value:session,url:origin,httpOnly:true,sameSite:"Lax"}]);
}

async function registerSoftware(page:Page, product:string, release:string) {
  await page.getByRole("navigation",{name:"Workspace navigation"}).getByRole("link",{name:"Assets"}).click();
  await page.getByRole("button",{name:"Add asset"}).click();
  await page.getByLabel("Asset type").selectOption("software");
  await page.getByLabel("Asset name").fill("Production runtime");
  await page.getByLabel("Product").selectOption(product);
  await page.getByLabel("Release version").fill(release);
  await page.getByRole("button",{name:"Register asset"}).click();
  await expect(page.getByRole("status")).toContainText("Asset registered");
  await page.locator(".asset").filter({hasText:"Production runtime"}).getByRole("button",{name:"Queue scan"}).click();
  await expect(page.getByRole("status")).toContainText("Scan queued");
}

async function getRunnerToken(page:Page) {
  await page.getByRole("link",{name:"Settings"}).click();
  await page.getByLabel("Runner name").fill("Verification runner");
  await page.getByRole("button",{name:"Create runner token"}).click();
  return await page.locator(".secret-box > code").innerText();
}

async function workspace(page:Page,name:string) {
  await page.goto("/app");
  const createButton = page.getByRole("button",{name:"Create workspace"});
  await createButton.first().waitFor();
  if (await page.locator(".workspace-control button").isVisible()) {
    if (!(await page.getByLabel("Workspace name").isVisible())) {
      await page.locator(".workspace-control button").click();
    }
  }
  await page.getByLabel("Workspace name").fill(name);
  await page.locator("form").getByRole("button",{name:"Create workspace"}).click();
  await expect(page.getByRole("heading",{name:"Infrastructure overview"})).toBeVisible();
  await expect(page.locator("#workspace-select option:checked")).toHaveText(name);
}

test("landing demo, keyboard filter and sign-in are visible at 320 px",async({page})=>{
  await page.setViewportSize({width:320,height:820});
  await page.goto("/");
  await expect(page.getByRole("heading",{name:"Know what breaks next."})).toBeVisible();
  await expect(page.getByText("Synthetic data")).toBeVisible();
  const filter = page.getByRole("button",{name:"7d",exact:true});
  await filter.focus();
  await page.keyboard.press("Enter");
  await expect(filter).toHaveAttribute("aria-pressed","true");
  await expect(page.locator(".demo-list li")).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button",{name:"30d",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect(page.locator(".demo-list li")).toHaveCount(3);
  await page.emulateMedia({reducedMotion:"reduce"});
  await expect(page.locator(".segment-pill")).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  if (process.env.AFTERMATH_SCREENSHOTS) await page.screenshot({path:process.env.AFTERMATH_SCREENSHOTS+"/landing-mobile.png",fullPage:true});
  await page.getByRole("link",{name:"Open the sample dashboard"}).click();
  await expect(page.getByText("Synthetic workspace")).toBeVisible();
  await expect(page.getByText("Scheduled local time occurs twice")).toHaveCount(0);
  await page.getByRole("button",{name:"90d",exact:true}).click();
  await page.locator(".demo-workspace-findings").getByRole("button",{name:/Scheduled local time occurs twice/}).click();
  await expect(page.getByRole("heading",{name:"Scheduled local time occurs twice"})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  if (process.env.AFTERMATH_SCREENSHOTS) await page.screenshot({path:process.env.AFTERMATH_SCREENSHOTS+"/demo-mobile.png",fullPage:true});
  await page.getByRole("link",{name:"Use my workspace"}).click();
  await expect(page.getByRole("link",{name:"Continue with GitHub"})).toBeVisible();
});

test("authenticated dashboard registers and queues a scan, then shows evidence from D1",async({page,request,baseURL})=>{
  const origin=baseURL ?? "";
  await authenticate(page,origin);
  await workspace(page,"Browser fixture workspace");
  await registerSoftware(page,"nodejs","22");
  const token=await getRunnerToken(page);
  await page.context().grantPermissions(["clipboard-read","clipboard-write"],{origin});
  await page.getByRole("button",{name:"Copy token"}).click();
  await expect(page.getByRole("button",{name:"Copied"})).toBeVisible();
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(token);
  const auth={Authorization:"Bearer "+token};
  const response=await request.post("/api/v1/runner/jobs/claim",{headers:auth});
  expect(response.status()).toBe(200);
  const job=await response.json() as {id:string;leaseToken:string};
  const now=Date.now();
  const policyDate=new Date(now+5*86400000);
  policyDate.setUTCHours(0,0,0,0);
  const report={
    version:1,detector:"lifecycle",target:{kind:"software",product:"nodejs",version:"22"},observedAt:new Date(now).toISOString(),
    durationMs:85,outcome:"ok",observation:{kind:"release",cycle:"22",supportKnown:true,supportEnded:false,supportEndsAt:policyDate.toISOString(),
      activeSupportKnown:true,activeSupportEnded:false,activeSupportEndsAt:null,source:"https://endoflife.date/nodejs",fetchedAt:new Date(now).toISOString()},
  };
  const submitted=await request.post("/api/v1/runner/jobs/"+job.id+"/results",{headers:{...auth,"X-Lease-Token":job.leaseToken},data:report});
  expect(submitted.ok()).toBeTruthy();
  await page.getByRole("link",{name:"Timeline",exact:true}).click();
  const link=page.getByRole("link",{name:/Security support ends soon/});
  await expect(link).toBeVisible();
  const timelineRequests:string[]=[];
  page.on("request",request=>{
    if (new URL(request.url()).pathname.endsWith("/timeline")) timelineRequests.push(request.url());
  });
  await page.getByRole("button",{name:"7d",exact:true}).click();
  await expect(link).toBeVisible();
  await page.getByRole("button",{name:"90d",exact:true}).click();
  await expect(link).toBeVisible();
  expect(timelineRequests).toHaveLength(0);
  await page.getByLabel("Severity").selectOption("critical");
  await expect(link).toHaveCount(0);
  await page.getByLabel("Severity").selectOption("medium");
  await link.click();
  await expect(page.getByRole("heading",{name:"Supporting evidence"})).toBeVisible();
  const expectedDate=new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeZone:"UTC"}).format(policyDate);
  await expect(page.locator(".detail-grid dd").first()).toHaveText(expectedDate);
  await page.getByRole("button",{name:"Acknowledge"}).click();
  await expect(page.locator(".audit-list li").filter({hasText:"acknowledged"})).toBeVisible();
  await page.getByText("Disposition and assignment",{exact:true}).click();
  await page.getByRole("button",{name:"Assign to me"}).click();
  await expect(page.getByText(/Assigned to/)).toBeVisible();
  await page.getByRole("button",{name:"Snooze for 24 hours"}).click();
  await expect(page.getByText(/Snoozed until/)).toBeVisible();
  await page.getByRole("button",{name:"Clear disposition"}).click();
  await expect(page.getByText(/Snoozed until/)).toHaveCount(0);
  await page.getByRole("link",{name:"Overview",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Infrastructure overview"})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Scanner coverage"})).toBeVisible();
  await expect(page.locator(".overview-metrics .metric-link")).toHaveCount(4);
  await expect(page.locator(".recent")).toContainText("completed");
  await page.getByRole("link",{name:/Active findings/}).click();
  await expect(page.getByRole("heading",{name:"Finding history"})).toBeVisible();
  await expect(page.getByLabel("Status")).toHaveValue("active");
  await expect(link).toBeVisible();
  await page.getByLabel("Status").selectOption("resolved");
  await expect(link).toHaveCount(0);
  await page.getByRole("link",{name:"Overview",exact:true}).click();
  await expect(page.locator(".recent")).toContainText("completed");
  if (process.env.AFTERMATH_SCREENSHOTS) await page.screenshot({path:process.env.AFTERMATH_SCREENSHOTS+"/overview.png",fullPage:true,animations:"disabled"});
  await page.getByRole("button",{name:"Switch to light theme"}).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme","light");
  for (const width of [768,320]) {
    await page.setViewportSize({width,height:840});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("live lifecycle provider → native Go runner → Worker → D1 → timeline",async({page,baseURL})=>{
  const runner=process.env.AFTERMATH_LIVE_RUNNER;
  test.skip(!runner,"Enable an optional live provider smoke test with AFTERMATH_LIVE_RUNNER.");
  await authenticate(page,baseURL ?? "");
  await workspace(page,"Live lifecycle workspace");
  const product=process.env.AFTERMATH_LIVE_PRODUCT ?? "redis";
  const release=process.env.AFTERMATH_LIVE_VERSION ?? "8.0";
  await registerSoftware(page,product,release);
  const token=await getRunnerToken(page);
  const runnerEnv={...process.env,AFTERMATH_RUNNER_TOKEN:token,AFTERMATH_API_URL:baseURL ?? ""};
  const login=await execute(runner!,["login"],{env:runnerEnv,timeout:10_000});
  expect(login.stdout).toContain("Authenticated runner");
  await execute(runner!,["sync"],{
    env:runnerEnv,
    timeout:50_000,
  });
  await page.getByRole("link",{name:"Scans",exact:true}).click();
  await expect(page.getByRole("link",{name:/Production runtime.*completed/})).toBeVisible();
  await page.getByRole("link",{name:"Timeline",exact:true}).click();
  await page.getByRole("button",{name:"90d",exact:true}).click();
  await expect(page.getByRole("link",{name:/support ends soon/i}).first()).toBeVisible();
  await page.getByRole("link",{name:/support ends soon/i}).first().click();
  await expect(page.getByRole("link",{name:"Open evidence source"})).toHaveAttribute("href","https://endoflife.date/"+product);
});

test("owners can import metadata, compare resource groups and change retention",async({page,baseURL})=>{
  await authenticate(page,baseURL ?? "");
  await workspace(page,"Policy workspace");
  await page.getByRole("link",{name:"Assets",exact:true}).click();
  await page.getByRole("button",{name:"Import metadata",exact:true}).click();
  await page.getByLabel("Credential metadata file").setInputFiles({name:"metadata.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify([
    {name:"Signing credential",label:"Signing certificate metadata",expiresOn:"2030-01-01"},
  ]))});
  await page.getByRole("button",{name:"Import deadlines",exact:true}).click();
  await expect(page.getByText("Saved 1 credential metadata records.")).toBeVisible();
  await expect(page.getByText("Signing credential",{exact:true})).toBeVisible();
  for(const label of ["Report export","Index refresh"]){
    await page.getByRole("button",{name:"Add asset",exact:true}).click();
    await page.getByLabel("Asset type").selectOption("cron");
    await page.getByLabel("Asset name").fill(label);
    await page.getByLabel("Cron expression").fill("0 * * * *");
    await page.getByLabel("Expected duration (minutes)").fill("15");
    await page.getByLabel("Resource group",{exact:true}).fill("Reporting store");
    await page.getByRole("button",{name:"Register asset",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Register an asset"})).toBeHidden();
  }
  await page.getByRole("button",{name:"Add asset",exact:true}).click();
  await page.getByLabel("Asset type").selectOption("api_lifecycle");
  await page.getByLabel("Asset name").fill("External REST version");
  await page.getByLabel("Published lifecycle").selectOption("github-rest-2022-11-28");
  await expect(page.getByRole("link",{name:/Sunset 2028-03-10/})).toBeVisible();
  await page.getByRole("button",{name:"Register asset",exact:true}).click();
  await expect(page.getByText("External REST version",{exact:true})).toBeVisible();

  await page.getByRole("link",{name:"Settings",exact:true}).click();
  await page.getByRole("combobox",{name:"Resource group",exact:true}).selectOption("Reporting store");
  await page.getByRole("spinbutton",{name:"Simulation window (days)",exact:true}).fill("2");
  await page.getByRole("button",{name:"Compare schedules",exact:true}).click();
  await expect(page.getByText("Index refresh and Report export",{exact:true})).toBeVisible();
  await page.getByRole("combobox",{name:"Keep completed history"}).selectOption("14");
  page.once("dialog",dialog=>dialog.accept());
  await page.getByRole("button",{name:"Save retention",exact:true}).click();
  await expect(page.getByText("Retention saved.",{exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByRole("combobox",{name:"Keep completed history"})).toHaveValue("14");
  await page.setViewportSize({width:320,height:850});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
