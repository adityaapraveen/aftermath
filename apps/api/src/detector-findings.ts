import type {Observation, Report} from "../../../packages/contracts/index.ts";
import {dnsTypes, type Detector} from "../../../packages/contracts/detectors.ts";
import type {Signal} from "./findings.ts";

export function detectorFor(target: Report["target"]): Detector {
  switch (target.kind) {
    case "domain": return "tls";
    case "software": return "lifecycle";
    case "dependency": return "dependencies";
    case "api_lifecycle": return "api";
    default: return target.kind;
  }
}

export function evaluateNew(report: Report, evidence: Observation, previous?: Observation) {
  const signals: Signal[] = [];
  const checked: string[] = [];
  function issue(key: string, visit: boolean, condition: boolean, signal: Omit<Signal,"issue">) {
    if (visit) checked.push(key);
    if (condition) signals.push({issue:key,...signal});
  }
  if (evidence.kind === "dns" && report.target.kind === "dns") {
    const {answers} = evidence;
    const paired = (type: string) => answers.filter(item=>item.type===type && item.status>=0);
    const complete = (type: string) => paired(type).length===2;
    const name = report.target.host;
    const source = "https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/";
    function signal(title:string, severity:Signal["severity"], confidence:Signal["confidence"], impact:string, remediation:string) {
      return {title,severity,confidence,event:null,category:"misconfiguration" as const,impact,source,remediation};
    }
    const main = paired("A");
    const bothFailed = main.length===2 && main.every(item=>item.status!==0);
    const anyFailed = main.some(item=>item.status!==0);
    issue("dns_resolution",main.length===2,bothFailed,signal(`DNS resolution fails for ${name}`,"high","high","Clients using either resolver may fail to resolve this hostname.","Check the zone, delegation and any recent DNSSEC or alias changes."));
    issue("dns_resolver_disagreement",main.length===2,anyFailed&&!bothFailed,signal("DNS resolvers disagree on availability","medium","medium","Some clients may see intermittent resolution errors.","Check authoritative servers, propagation and DNSSEC diagnostics."));
    const alias = [...paired("A"),...paired("AAAA")];
    for (const kind of ["cycle","dangling"] as const) {
      issue("dns_alias_"+kind,complete("A")&&complete("AAAA"),alias.some(item=>item.aliasIssue===kind),signal(
        kind==="cycle"?"DNS alias cycle detected":"DNS alias may point to a missing record",
        "high","medium","The alias may fail to resolve for clients.","Check each CNAME destination and correct the chain in your DNS zone."));
    }
    for (const type of dnsTypes) {
      const pair = paired(type);
      const reliable = pair.length===2 && pair.every(item=>item.status===0);
      if (report.target.expected?.includes(type)) {
        issue("dns_expected_"+type,reliable,reliable&&pair.every(item=>item.count===0),signal(
          `Expected ${type} record is missing`,"medium","high",`An integration configured to use this ${type} record may fail.`,"Restore the expected record or review the registered DNS expectations."));
      }
      const oldPair = previous?.kind==="dns"?previous.answers.filter(answer=>answer.type===type&&answer.status===0):[];
      const comparable = reliable && oldPair.length===2;
      const stableChange = comparable && pair[0].digest===pair[1].digest && oldPair[0].digest===oldPair[1].digest && pair[0].digest!==oldPair[0].digest;
      issue("dns_change_"+type,comparable,stableChange,signal(
        `${type} records changed`,"low","high","The published DNS responses changed across both resolvers.","Review the old and new records in scan history and confirm the change."));
    }
    const ns = paired("NS");
    issue("dns_ns_disagreement",complete("NS"),ns.length===2&&ns.every(item=>item.status===0&&item.count>0)&&ns[0].digest!==ns[1].digest,
      signal("Resolvers return different name servers","medium","medium","Delegation may be changing or inconsistent across networks.","Compare the registrar delegation and the authoritative zone."));
  }
  if (evidence.kind === "dependency" && report.target.kind === "dependency") {
    const {package: name, version, relationship} = report.target;
    const advisory = evidence.advisories[0];
    issue("dependency_advisory",!evidence.truncated,!!advisory,{
      title:`Published advisory for ${name} ${version}`,category:"misconfiguration",severity:"high",confidence:"high",event:null,
      impact:relationship?`This ${relationship} dependency matches a published advisory. Exposure depends on how it is used.`:
        "The registered version matches a published advisory. Exposure depends on how the dependency is used.",
      source:"https://osv.dev/vulnerability/"+encodeURIComponent(advisory??""),
      remediation:evidence.upstream?.upgradeVersion?"Consult the advisory for fixed versions. The registry defaults to "+evidence.upstream.upgradeVersion+". Confirm it includes a fix and retest before upgrading.":"Consult the advisory for fixed versions, update the pin and retest the affected service.",
    });
    issue("dependency_deprecated",evidence.metadataAvailable,!!evidence.deprecation,{
      title:`${name} ${version} is deprecated`,category:"misconfiguration",severity:"medium",confidence:"high",event:null,
      impact:"The upstream maintainer has deprecated this release.",
      source:"https://www.npmjs.com/package/"+encodeURIComponent(name),
      remediation:"Follow the deprecation notice and migrate to a maintained version.",
    });
    const upstream=evidence.upstream;
    const repository=upstream?.githubRepo;
    if(repository&&upstream.archived!==undefined){
      issue("dependency_archived",true,upstream.archived,{
        title:"Dependency source repository is archived",category:"potential_failure",severity:"medium",confidence:"medium",event:null,
        impact:"The mapped upstream repository is read-only. Continued maintenance may depend on a successor project.",
        source:"https://github.com/"+repository,
        remediation:"Confirm the repository is the source of this release and look for a supported successor before migrating.",
      });
    }
  }
  if (evidence.kind === "cron" && report.target.kind === "cron") {
    const source = "https://www.iana.org/time-zones";
    function timing(title:string, at:string | undefined, impact:string, remediation:string): Omit<Signal,"issue"> {
      return {title,event:at?Date.parse(at):null,category:"potential_failure",severity:"medium",confidence:"medium",impact,source,remediation};
    }
    issue("cron_skipped",true,evidence.gaps.length>0,timing("Scheduled local time is skipped",evidence.gaps[0],"A clock transition removes the configured wall time.","Use UTC or move the schedule outside the transition window."));
    issue("cron_repeated",true,evidence.repeats.length>0,timing("Scheduled local time occurs twice",evidence.repeats[0],"A scheduler may execute twice depending on its timezone policy.","Verify scheduler behavior and make the job idempotent."));
    issue("cron_overlap",true,!!evidence.overlapAt,timing("Schedule can overlap another run",evidence.overlapAt,"The configured job duration exceeds the interval between runs.","Configure a concurrency guard or increase time between executions."));
    issue("cron_runtime_limit",report.target.maxRuntimeMinutes!==undefined,!!evidence.runtimeLimitAt,timing("Job may exceed its runtime limit",evidence.runtimeLimitAt,"The expected duration exceeds the configured maximum runtime.","Confirm the measured duration and split the work or adjust the runtime limit."));
    issue("cron_completion_deadline",report.target.completionDeadlineMinutes!==undefined,!!evidence.completionDeadlineAt,timing("Job may miss its completion deadline",evidence.completionDeadlineAt,"The expected duration extends beyond the configured window after the run starts.","Schedule the job earlier or reduce the expected duration."));
    issue("cron_frequency_limit",report.target.minIntervalMinutes!==undefined,!!evidence.frequencyLimitAt,timing("Job runs closer together than allowed",evidence.frequencyLimitAt,"Two simulated starts are closer together than the configured minimum interval.","Increase the time between scheduled runs or revise the limit."));
  }
  if(evidence.kind==="api"&&report.target.kind==="api"){
    const target=report.target;
    const endpoint="https://"+target.host+target.path;
    const jsonContent=evidence.contentType==="application/json"||evidence.contentType.endsWith("+json");
    const drift=evidence.status!==target.expectedStatus||!jsonContent||
      (target.fields.length>0&&(evidence.shape!=="object"||target.fields.some(field=>!evidence.fields.some(item=>item.name===field.name&&item.type===field.type))));
    issue("api_contract",true,drift,{
      title:"API response differs from its registered contract",category:"misconfiguration",severity:"high",confidence:"high",event:null,
      impact:"Consumers relying on the expected status or JSON fields may fail.",
      source:endpoint,remediation:"Compare the observed status, media type, and field types with the contract and restore compatibility.",
    });
    const date=evidence.sunsetAt??target.sunsetDate;
    const sunset=date?Date.parse(date):null;
    const now=Date.parse(report.observedAt);
    issue("api_sunset",true,sunset!==null&&sunset-now<=90*86_400_000,{
      title:sunset!==null&&sunset<=now?"API sunset date has passed":"API sunset is scheduled",
      category:"scheduled_event",severity:sunset!==null&&sunset<=now?"high":"medium",confidence:evidence.sunsetAt?"high":"medium",event:sunset,
      impact:"The provider may stop serving this version at its announced sunset.",
      source:evidence.sunsetAt?endpoint:target.source??endpoint,remediation:"Verify the provider's migration guidance and move consumers to a supported endpoint.",
    });
    const deprecated=evidence.deprecatedAt?Date.parse(evidence.deprecatedAt):null;
    issue("api_deprecation",true,deprecated!==null&&deprecated-now<=90*86_400_000,{
      title:"API signals deprecation",category:"scheduled_event",severity:"low",confidence:"high",event:deprecated,
      impact:"The provider recommends moving consumers away from this endpoint.",
      source:endpoint,remediation:"Check the provider's replacement API and migration timeline.",
    });
  }
  if(evidence.kind==="credential"&&report.target.kind==="credential"){
    const expiry=Date.parse(evidence.expiresAt);
    const remaining=(expiry-Date.parse(report.observedAt))/86_400_000;
    issue("credential_rotation",true,remaining<=30,{
      title:remaining<=0?"Credential rotation is overdue":"Credential rotation is due soon",
      category:remaining<=0?"misconfiguration":"potential_failure",severity:remaining<=1?"critical":remaining<=7?"high":"medium",
      confidence:"medium",event:expiry,impact:"Clients may lose access if this credential remains active past its registered rotation date.",
      source:"https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html",
      remediation:"Rotate the credential securely and update the recorded expiry after verifying consumer access.",
    });
  }
  if(evidence.kind==="api_lifecycle"&&report.target.kind==="api_lifecycle"){
    const {provider,version,source,verifiedOn}=report.target;
    const sunset=Date.parse(evidence.sunsetAt);
    const remaining=(sunset-Date.parse(report.observedAt))/86_400_000;
    issue("api_registered_sunset",true,remaining<=90,{
      title:provider+" "+version+(remaining<=0?" sunset has passed":" sunsets soon"),
      category:"scheduled_event",severity:remaining<=0?"high":"medium",confidence:"medium",event:sunset,source,
      impact:"The published schedule was verified on "+verifiedOn+". Consumers can lose access when the provider retires this version.",
      remediation:"Reconfirm the provider's current schedule and migrate consumers to a supported version.",
    });
  }
  return {signals,checked};
}
