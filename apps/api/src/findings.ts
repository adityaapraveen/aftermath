import type {Observation, Report} from "../../../packages/contracts/index.ts";
import {detectorFor, evaluateNew} from "./detector-findings.ts";
import {scoreFinding, type Criticality} from "./risk.ts";
export {detectorFor};
import {day, fail, sha256} from "./http.ts";

type Severity = "low" | "medium" | "high" | "critical";
export type Signal = {
  issue: string;
  title: string;
  category: "potential_failure" | "misconfiguration" | "scheduled_event";
  severity: Severity;
  confidence: "high" | "medium";
  event: number | null;
  impact: string;
  source: string;
  remediation: string;
};

export function evaluate(report: Report, observedAt: number, previous?: Observation): {signals: Signal[]; checked: string[]} {
  const evidence = report.observation;
  if (!evidence || report.outcome !== "ok") return {signals: [], checked: []};

  if (evidence.kind === "certificate" && report.target.kind === "domain") {
    const source = "https://" + report.target.host;
    const expiresAt = Date.parse(evidence.expiresAt);
    const remaining = (expiresAt - observedAt) / day;
    const signals: Signal[] = [];
    if (remaining <= 30) {
      signals.push({
        issue: "certificate_expiry", title: remaining <= 0 ? "TLS certificate expired" : "TLS certificate expires soon",
        category: remaining <= 0 ? "misconfiguration" : "potential_failure",
        severity: remaining <= 1 ? "critical" : remaining <= 7 ? "high" : remaining <= 14 ? "medium" : "low",
        confidence: "high", event: expiresAt, source,
        impact: "Clients may reject this certificate after expiry. An automated renewal could replace it before the deadline.",
        remediation: "Check renewal and deployment health, then verify the replacement on the live hostname.",
      });
    }
    if (evidence.validation !== "valid" && evidence.validation !== "expired") {
      const titles = {
        not_yet_valid: "TLS certificate is not yet valid",
        hostname_mismatch: "TLS certificate does not match hostname",
        invalid_chain: "TLS certificate chain is not trusted",
      } as const;
      signals.push({
        issue: "certificate_validation", title: titles[evidence.validation], category: "misconfiguration",
        severity: "critical", confidence: "high", event: null, source,
        impact: "Clients using comparable trust roots may reject the endpoint.",
        remediation: "Check the certificate names, validity interval and intermediate certificates served by the endpoint.",
      });
    }
    return {signals, checked: ["certificate_expiry", "certificate_validation"]};
  }

  if (evidence.kind === "release") {
    const signals: Signal[] = [];
    const checked: string[] = [];
    const policies = [
      {issue: "end_of_support", label: "Security support", known: evidence.supportKnown, ended: evidence.supportEnded, date: evidence.supportEndsAt},
      {issue: "active_support", label: "Active support", known: evidence.activeSupportKnown, ended: evidence.activeSupportEnded, date: evidence.activeSupportEndsAt},
    ];
    for (const policy of policies) {
      if (!policy.known) continue;
      checked.push(policy.issue);
      const event = policy.date ? Date.parse(policy.date) : null;
      const remaining = event === null ? Infinity : (event - observedAt) / day;
      if (policy.ended || remaining <= 90) {
        const ended = policy.ended || remaining <= 0;
        signals.push({
          issue: policy.issue, title: policy.label + (ended ? " ended" : " ends soon"), category: "scheduled_event",
          severity: ended ? (policy.issue === "end_of_support" ? "high" : "medium") : remaining <= 30 ? "medium" : "low",
          confidence: "high", event, source: evidence.source,
          impact: "The provider's maintenance policy changes. The software can keep running, with fewer or no upstream fixes.",
          remediation: "Confirm the vendor's published support policy and schedule an upgrade to a maintained release.",
        });
      }
    }
    return {signals, checked};
  }
  return evaluateNew(report,evidence,previous);
}

export function validateReport(value: Report, now: number) {
  const observed = Date.parse(value.observedAt);
  if (observed < now - 10 * 60_000 || observed > now + 60_000) fail(400, "observation_time", "Observation time is outside the accepted window.");
  const expected = detectorFor(value.target);
  if (value.detector !== expected || (value.outcome === "ok" && (!value.observation || value.error)) ||
      (value.outcome === "failed" && (value.observation || !value.error))) {
    fail(400, "report_inconsistent", "Report fields do not match its detector or outcome.");
  }
  const evidence = value.observation;
  if (!evidence) return;
  if (value.target.kind === "domain") {
    if (evidence.kind !== "certificate" || Date.parse(evidence.issuedAt) >= Date.parse(evidence.expiresAt)) {
      fail(400, "certificate_evidence", "The certificate observation is invalid.");
    }
  } else if (value.target.kind === "software") {
    if (evidence.kind !== "release" ||
    evidence.source !== "https://endoflife.date/" + (value.target.product === "java" ? "eclipse-temurin" : value.target.product) ||
    !(value.target.version === evidence.cycle || value.target.version.startsWith(evidence.cycle + ".")) ||
    Date.parse(evidence.fetchedAt) > observed + 60_000 || Date.parse(evidence.fetchedAt) < observed - 2 * 60 * 60_000 ||
    (!evidence.supportKnown && (evidence.supportEnded || evidence.supportEndsAt)) ||
    (!evidence.activeSupportKnown && (evidence.activeSupportEnded || evidence.activeSupportEndsAt))) {
      fail(400, "lifecycle_evidence", "The release observation is invalid.");
    }
  } else if (evidence.kind !== value.target.kind) {
    fail(400,"observations","The evidence format does not match the scanned asset.");
  } else if (value.target.kind==="credential"&&evidence.kind==="credential"&&Date.parse(evidence.expiresAt)!==Date.parse(value.target.expiresOn)) {
    fail(400,"expiry_evidence","Credential deadline differs from the registered metadata.");
  } else if (value.target.kind==="api_lifecycle"&&evidence.kind==="api_lifecycle"&&Date.parse(evidence.sunsetAt)!==Date.parse(value.target.sunsetDate)) {
    fail(400,"sunset_evidence","The observed date differs from the registered lifecycle entry.");
  } else if (value.target.kind==="cron"&&evidence.kind==="cron"&&
    (evidence.horizonDays!==(value.target.windowDays??90)||evidence.runtimeLimitAt&&!value.target.maxRuntimeMinutes||
      evidence.completionDeadlineAt&&!value.target.completionDeadlineMinutes||evidence.frequencyLimitAt&&!value.target.minIntervalMinutes)) {
    fail(400,"cron_evidence","Cron evidence must match the configured window and policies.");
  } else if (value.target.kind==="api"&&evidence.kind==="api"&&evidence.shape==="object"&&
    (evidence.fields.length!==value.target.fields.length||evidence.fields.some((entry,index)=>entry.name!==(value.target as Extract<Report["target"],{kind:"api"}>).fields[index].name))) {
    fail(400,"api_evidence","Returned field names must match the registered contract.");
  } else if (evidence.kind === "dns" && (evidence.answers.length!==16 ||
    new Set(evidence.answers.map(item=>item.resolver+":"+item.type)).size!==16 ||
    evidence.answers.some(item=>item.type==="TXT"&&item.records.length))) {
    fail(400,"dns_evidence","Expected one bounded result per resolver and record type.");
  }
}

export async function findingStatements(db: D1Database, workspace: string, job: string, asset: string, nonce: string, value: Report, evidence: Observation, now: number, criticality: Criticality, {signals,checked}:ReturnType<typeof evaluate>, impacted: number, mitigated: boolean) {
  const seenAt = Date.parse(value.observedAt);
  const statements = await Promise.all(signals.map(async signal => {
    const risk = scoreFinding(signal,seenAt,criticality,impacted,mitigated);
    return db.prepare(`
    INSERT INTO findings (id,workspace_id,asset_id,detector,issue,title,category,severity,confidence,event_at,impact,source,remediation,evidence,status,status_actor,status_updated_at,first_seen_at,last_seen_at,score,score_version,score_detail)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,'open','scanner',?,?,?,?,?,?
    WHERE EXISTS (SELECT 1 FROM scan_jobs WHERE workspace_id=? AND id=? AND commit_nonce=?)
    ON CONFLICT(workspace_id,asset_id,detector,issue) DO UPDATE SET
      title=excluded.title,category=excluded.category,severity=excluded.severity,confidence=excluded.confidence,
      event_at=excluded.event_at,impact=excluded.impact,source=excluded.source,remediation=excluded.remediation,evidence=excluded.evidence,
      status=CASE WHEN findings.status='resolved' THEN 'open' ELSE findings.status END,
      status_actor=CASE WHEN findings.status='resolved' THEN 'scanner' ELSE findings.status_actor END,
      status_updated_at=CASE WHEN findings.status='resolved' THEN excluded.status_updated_at ELSE findings.status_updated_at END,
      last_seen_at=max(findings.last_seen_at,excluded.last_seen_at), score=excluded.score, score_version=excluded.score_version, score_detail=excluded.score_detail
  `).bind(await sha256([workspace,asset,value.detector,signal.issue].join("\n")),workspace,asset,value.detector,signal.issue,
    signal.title,signal.category,signal.severity,signal.confidence,signal.event,signal.impact,signal.source,signal.remediation,
    JSON.stringify(evidence),now,seenAt,seenAt,risk.score,risk.version,JSON.stringify(risk.detail),workspace,job,nonce);
  }));
  const active = new Set(signals.map(signal=>signal.issue));
  const resolved = checked.filter(issue=>!active.has(issue));
  if (resolved.length) {
    statements.push(db.prepare(`
      UPDATE findings SET status='resolved',status_actor='scanner',status_updated_at=?
      WHERE workspace_id=? AND asset_id=? AND detector=? AND issue IN (SELECT value FROM json_each(?)) AND status<>'resolved'
      AND EXISTS (SELECT 1 FROM scan_jobs WHERE workspace_id=? AND id=? AND commit_nonce=?)
    `).bind(now,workspace,asset,value.detector,JSON.stringify(resolved),workspace,job,nonce));
  }
  return statements;
}
