import {z} from "zod";
import {hostname, products, release, type Target} from "../../../packages/contracts/index.ts";
import {type AppContext, type Fetcher, body, changed, day, fail, parse, randomToken, rate} from "./http.ts";

export const proofAge = 30 * day;
const draftAge = day;
const localSuffix = /\.(?:localhost|local|internal|invalid|onion|test|home\.arpa)$/;
export const name = z.string().trim().min(1).max(80);
const assetInput = z.discriminatedUnion("kind", [
  z.strictObject({kind: z.literal("domain"), name, host: z.string().max(254)}),
  z.strictObject({kind: z.literal("software"), name, product: z.enum(products), version: release}),
]);

type AssetRow = {id: string; kind: Target["kind"]; target: string; product: string; proof: string | null; proof_expires_at: number | null; verified_at: number | null};
const dnsResponse = z.object({
  Status: z.number(),
  Answer: z.array(z.object({name: z.string(), type: z.number(), data: z.string()})).optional(),
});

export function asTarget(row: {kind: string; target: string; product: string}): Target {
  if (row.kind === "domain") return {kind: "domain", host: row.target};
  return {kind: "software", product: parse(z.enum(products), row.product), version: row.target};
}

export async function registerAsset(c: AppContext) {
  const input = await body(c, assetInput);
  const workspace = c.get("workspaceId");
  const now = Date.now();
  const id = crypto.randomUUID();
  const value = input.kind === "domain" ? parse(hostname, input.host.trim().toLowerCase().replace(/\.$/, "")) : input.version;
  if (input.kind === "domain" && (localSuffix.test(value) || value.length > 242)) {
    fail(400, "domain_target", "Use a public hostname with room for the DNS challenge label.");
  }
  const proof = input.kind === "domain" ? "aftermath=" + randomToken() : null;
  const product = input.kind === "software" ? input.product : "";
  const inserted = await c.env.DB.prepare(`
    INSERT INTO assets (id,workspace_id,name,kind,target,product,proof,proof_expires_at,verified_at,created_at)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM assets WHERE workspace_id=?) < 50
    ON CONFLICT(workspace_id,kind,product,target) DO NOTHING
  `).bind(id,workspace,input.name,input.kind,value,product,proof,proof ? now + draftAge : null,proof ? null : now,now,workspace).run();
  if (!changed(inserted)) {
    const existing = await c.env.DB.prepare("SELECT id FROM assets WHERE workspace_id=? AND kind=? AND product=? AND target=?")
      .bind(workspace,input.kind,product,value).first();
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
    headers: {Accept: "application/dns-json"}, signal: AbortSignal.timeout(5000), redirect: "error",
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
