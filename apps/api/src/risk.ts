import {day} from "./http.ts";
import type {Signal} from "./findings.ts";

export type Criticality = "low" | "standard" | "critical";

export function scoreFinding(signal: Signal, observedAt: number, asset: Criticality, dependencies = 0, mitigated = false) {
  const proximity = signal.event === null ? 0 :
    Math.round(25*Math.max(0,1-Math.max(0,signal.event-observedAt)/(90*day)));
  const impact = {low:5,medium:10,high:16,critical:20}[signal.severity];
  const confidence = signal.confidence==="high"?15:10;
  const criticality = {low:4,standard:10,critical:15}[asset];
  const reach = Math.min(15,dependencies*3);
  const occurrence = signal.category==="misconfiguration" || signal.event!==null&&signal.event<=observedAt ? 10 : 0;
  const totaled = proximity+impact+confidence+criticality+reach+occurrence;
  const mitigation = mitigated ? Math.round(totaled*.3) : 0;
  return {version:1,score:totaled-mitigation,detail:{proximity,impact,confidence,criticality,reach,occurrence,mitigation}};
}
