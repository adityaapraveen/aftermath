export type Workspace = {id: string; name: string; role: "owner" | "member"};
export type Asset = {
  id: string; name: string; kind: "domain" | "software" | "dependency" | "cron" | "api" | "api_lifecycle" | "credential"; product: string; target: string;
  proof: string | null; proof_expires_at: number | null; verified_at: number | null; criticality: "low"|"standard"|"critical"; mitigated:number; expires_on:string|null;
  resource_group:string|null;
};
export type Scan = {
  id: string; asset_id: string; asset_name: string; status: string; attempts: number;
  created_at: number; finished_at: number | null; error: string | null;
};
export type ScanDetail = Scan & {detector: string | null; observed_at: number | null; observation: object | null};
export type Severity = "critical" | "high" | "medium" | "low";
export type Finding = {
  id: string; title: string; detector: string; severity: Severity; status: "open" | "acknowledged" | "resolved";
  disposition?: "accepted"|"false_positive"|"snoozed"|null; snoozed_until?:number|null;
  confidence: string; category: string; asset_id: string; asset_name: string; event_at: number | null;
  first_seen_at: number; last_seen_at: number; score?: number | null; score_version?: number | null; impact: string; source: string; remediation: string;
};
export type FindingDetail = Finding & {evidence: object; assignee?:string|null; affected:{id:string;hops:number;path:string[]}[]; risk_history:{score:number;score_version:number;created_at:number}[]; score_detail?: Record<string,number> | null; history: {status: string; actor: string; created_at: number}[]};
export type Summary = {
  assets: number; active_findings: number; critical_upcoming: number; pending: number; scans_today: number;
  last_verified: number | null; verified_domains: number; software_assets: number; daily_limit: number; pending_limit: number;
  severity: {severity: Severity; count: number}[];
};
export type Runner = {id: string; name: string; created_at: number; expires_at: number; last_seen_at: number | null};
export type List<T> = {items: T[]; nextCursor?: string | null};
export const day = 86_400_000;

export function stamp(value: number | null, short = false): string {
  if (value === null) return "—";
  const options: Intl.DateTimeFormatOptions = short ? {month:"short",day:"numeric"} : {dateStyle:"medium",timeStyle:"short"};
  return new Intl.DateTimeFormat(undefined,options).format(value);
}

export function deadline(finding: Pick<Finding, "detector" | "event_at">, short = false): string {
  if (finding.detector !== "lifecycle" || finding.event_at === null) return stamp(finding.event_at, short);
  const options: Intl.DateTimeFormatOptions = short
    ? {month:"short",day:"numeric",timeZone:"UTC"}
    : {dateStyle:"medium",timeZone:"UTC"};
  return new Intl.DateTimeFormat(undefined,options).format(finding.event_at);
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set("Content-Type","application/json");
  const response = await fetch("/api/v1/" + path,{...init,headers});
  if (response.status === 204) return undefined as T;
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = payload as {error?: {message?: string}} | null;
    throw new Error(error?.error?.message ?? `Request failed (HTTP ${response.status}).`);
  }
  return payload as T;
}
