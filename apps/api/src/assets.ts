import {z} from "zod";
import {apiContract, apiLifecycle, credential, dependency, hostname, products, release, schedule, target, type Target} from "../../../packages/contracts/index.ts";
import {apiLifecycleRegistry} from "./api-lifecycle.ts";
import {dnsTypes, type Detector} from "../../../packages/contracts/detectors.ts";
import {type AppContext, type Fetcher, body, changed, day, fail, parse, randomToken, rate} from "./http.ts";

export const proofAge = 30 * day;
const draftAge = day;
const localSuffix = /\.(?:localhost|local|internal|invalid|onion|test|home\.arpa)$/;
export const name = z.string().trim().min(1).max(80);
export const resourceGroup=z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_. -]{0,79}$/);
const assetInput = z.union([
  z.strictObject({kind: z.literal("domain"), name, host: z.string().max(254), expected:z.array(z.enum(dnsTypes)).max(8).optional()}),
  z.strictObject({kind: z.literal("software"), name, product: z.enum(products), version: release}),
  dependency.extend({name}),
  schedule.extend({name,resourceGroup:resourceGroup.optional()}),
  apiContract.extend({name}),
  apiLifecycle.extend({name}),
  z.strictObject({kind:z.literal("api_lifecycle"),name,registryId:z.string().min(1).max(80)}),
  credential.extend({name}),
]);

type AssetRow = {id: string; kind: "domain" | "software"; target: string; product: string; proof: string | null; proof_expires_at: number | null; verified_at: number | null};
const dnsResponse = z.object({
  Status: z.number(),
  Answer: z.array(z.object({name: z.string(), type: z.number(), data: z.string()})).optional(),
});

export const eligibleAsset = `CASE WHEN a.kind='domain' THEN a.verified_at
  WHEN a.product='@api' THEN (SELECT v.verified_at FROM assets v WHERE v.workspace_id=a.workspace_id AND v.id=a.authorization_asset_id AND v.kind='domain')
  ELSE 253402300799999 END>?`;

export type StoredAsset = {kind: string; target: string; product: string; scanner_config?: string | null};

export function defaultDetector(asset: StoredAsset): Detector {
  if (asset.kind === "domain") return "tls";
  switch (asset.product) {
    case "@cron": return "cron";
    case "@api": return "api";
    case "@api-lifecycle": return "api";
    case "@credential": return "credential";
    case "@npm":
    case "@Go": return "dependencies";
    default: return "lifecycle";
  }
}

export function asTarget(row: StoredAsset, selected: Detector): Target {
  if (row.kind === "domain") {
    if (selected === "tls") return {kind: "domain", host: row.target};
    if (!row.scanner_config) return {kind: "dns", host: row.target};
  }
  if (row.scanner_config) return parse(target, JSON.parse(row.scanner_config));
  return {kind: "software", product: parse(z.enum(products), row.product), version: row.target};
}

export async function registerAsset(c: AppContext) {
  const input = await body(c, assetInput);
  const workspace = c.get("workspaceId");
  const now = Date.now();
  const id = crypto.randomUUID();
  const {name: label, ...profile} = input;
  let value: string;
  let product: string;
  let configuration: string | null = null;
  let authorization: string | null = null;
  let group:string|null=null;
  let legacyCronTarget:string|null=null;
  const storageKind = profile.kind === "domain" ? "domain" : "software";
  switch (profile.kind) {
    case "domain":
      value = parse(hostname, profile.host.trim().toLowerCase().replace(/\.$/, ""));
      if (localSuffix.test(value) || value.length > 242) fail(400, "domain_target", "Use a public hostname with room for the DNS challenge label.");
      product = "";
      if (profile.expected?.length) configuration = JSON.stringify({kind:"dns",host:value,expected:[...new Set(profile.expected)]});
      break;
    case "software":
      value = profile.version;
      product = profile.product;
      break;
    case "dependency":
      value = profile.package + "@" + profile.version;
      product = "@" + profile.ecosystem;
      configuration = JSON.stringify(profile);
      break;
    case "api": {
      if (profile.sunsetDate&&!profile.source) fail(400,"api_source","Include documentation for a manual sunset date.");
      if (new Set(profile.fields.map(field=>field.name)).size!==profile.fields.length) fail(400,"api_fields","List each expected JSON key only once.");
      const domain=await c.env.DB.prepare("SELECT id FROM assets WHERE workspace_id=? AND kind='domain' AND target=? AND verified_at>?")
        .bind(workspace,profile.host,now-proofAge).first<string>("id");
      if(!domain) fail(409,"api_authorization","Verify the API hostname as a domain in this workspace first.");
      value=profile.host+profile.path;
      product="@api";
      authorization=domain;
      configuration=JSON.stringify(profile);
      break;
    }
    case "api_lifecycle": {
      const entry="registryId" in profile?apiLifecycleRegistry.find(item=>item.key===profile.registryId):profile;
      if(!entry) fail(404,"lifecycle_source","The selected registry entry is unavailable.");
      if(Date.parse(entry.verifiedOn)>now) fail(400,"lifecycle_verified","Use a verification date on or before today.");
      const {provider,version,sunsetDate,verifiedOn,source}=entry;
      value=provider+" / "+version;
      product="@api-lifecycle";
      configuration=JSON.stringify({kind:"api_lifecycle",provider,version,sunsetDate,verifiedOn,source});
      break;
    }
    case "credential":
      value=profile.label;
      product="@credential";
      configuration=JSON.stringify(profile);
      break;
    case "cron": {
      if (profile.timezone === "Local" || profile.expression.split(/\s+/).length !== 5) {
        fail(400,"schedule_input","Use five cron fields and an explicit IANA timezone.");
      }
      if (profile.durationMinutes===0&&(profile.maxRuntimeMinutes!==undefined||profile.completionDeadlineMinutes!==undefined)) {
        fail(400,"schedule_duration","Enter an expected duration to evaluate time limits or deadlines.");
      }
      try { new Intl.DateTimeFormat("en", {timeZone: profile.timezone}); }
      catch { fail(400,"timezone","Choose a recognized IANA timezone."); }
      legacyCronTarget=profile.timezone+" "+profile.expression;
      value=legacyCronTarget+" / "+label;
      product = "@cron";
      const {resourceGroup:assignedGroup,...config}=profile;
      group=assignedGroup??null;
      configuration=JSON.stringify(config);
      break;
    }
  }
  const proof = storageKind === "domain" ? "aftermath=" + randomToken() : null;
  const inserted = await c.env.DB.prepare(`
    INSERT INTO assets (id,workspace_id,name,kind,target,product,proof,proof_expires_at,verified_at,created_at,scanner_config,authorization_asset_id,resource_group)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13 WHERE (SELECT count(*) FROM assets WHERE workspace_id=?2) < 50
      AND (?14 IS NULL OR NOT EXISTS (SELECT 1 FROM assets WHERE workspace_id=?2 AND kind='software' AND product='@cron' AND target=?14 AND name=?3))
    ON CONFLICT(workspace_id,kind,product,target) DO NOTHING
  `).bind(id,workspace,label,storageKind,value,product,proof,proof ? now + draftAge : null,proof ? null : now,now,configuration,authorization,group,legacyCronTarget).run();
  if (!changed(inserted)) {
    const existing = await c.env.DB.prepare(`SELECT id FROM assets WHERE workspace_id=?1 AND kind=?2 AND product=?3 AND
      (target=?4 OR (target=?5 AND name=?6))`)
      .bind(workspace,storageKind,product,value,legacyCronTarget,label).first();
    if (existing) fail(409, "asset_exists", "This target already exists in the workspace.");
    fail(429, "asset_budget", "The workspace asset limit has been reached.");
  }
  return c.json({id}, 201);
}

async function getDomain(c: AppContext): Promise<AssetRow> {
  const row = await c.env.DB.prepare("SELECT id,kind,target,product,proof,proof_expires_at,verified_at FROM assets WHERE workspace_id=? AND id=? AND kind='domain'")
    .bind(c.get("workspaceId"), c.req.param("assetId")).first<AssetRow>();
  if (!row) fail(404, "asset_missing", "Domain asset was not found.");
  return row;
}

export async function rotateProof(c: AppContext) {
  const row = await getDomain(c);
  const proof = "aftermath=" + randomToken();
  const expiresAt = Date.now() + draftAge;
  await c.env.DB.prepare("UPDATE assets SET proof=?,proof_expires_at=? WHERE workspace_id=? AND id=?")
    .bind(proof, expiresAt, c.get("workspaceId"), row.id).run();
  return c.json({proof, expiresAt});
}

export async function verifyDomain(c: AppContext, fetcher: Fetcher) {
  const row = await getDomain(c);
  await rate(c, "verify:" + c.get("workspaceId"));
  if (!row.proof || !row.proof_expires_at || row.proof_expires_at <= Date.now()) {
    fail(409, "proof_expired", "Generate a new DNS challenge before verifying.");
  }
  const record = "_aftermath." + row.target;
  const url = new URL("https://cloudflare-dns.com/dns-query");
  url.search = new URLSearchParams({name: record + ".", type: "TXT"}).toString();
  const response = await fetcher(url, {
    headers: {Accept: "application/dns-json"}, signal: AbortSignal.timeout(5000), redirect: "manual",
  }).catch(() => fail(502, "dns_unavailable", "The DNS resolver did not respond. Try again."));
  if (!response.ok) fail(502, "dns_unavailable", "The DNS resolver did not respond. Try again.");
  const dns = dnsResponse.safeParse(await response.json().catch(() => null));
  if (!dns.success || ![0, 3].includes(dns.data.Status)) fail(502, "dns_unavailable", "DNS lookup was inconclusive.");
  const found = dns.data.Status === 0 && dns.data.Answer?.some(answer => answer.type === 16 &&
    answer.name.toLowerCase() === record + "." && answer.data.replace(/^"|"$/g, "") === row.proof);
  if (!found) fail(409, "proof_missing", "The TXT value is missing. Confirm the record and wait for DNS propagation.");
  const now = Date.now();
  const update = await c.env.DB.prepare("UPDATE assets SET verified_at=? WHERE workspace_id=? AND id=? AND proof=? AND proof_expires_at>?")
    .bind(now,c.get("workspaceId"),row.id,row.proof,now).run();
  if (!changed(update)) fail(409, "proof_expired", "The DNS challenge changed or expired. Check the current challenge.");
  return c.json({verifiedAt: now, expiresAt: now + proofAge});
}
