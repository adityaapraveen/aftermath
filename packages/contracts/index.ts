import { z } from "zod";

import {products} from "./products.ts";
import {detectorNames, dnsTypes} from "./detectors.ts";
export {products};
export const detector = z.enum(["tls","lifecycle","dns","dependencies","cron","api","credential"] satisfies (keyof typeof detectorNames)[]);
export const hostname = z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
export const release = z.string().regex(/^\d{1,4}(?:\.\d{1,4}){0,3}$/);
export const dependency = z.strictObject({
  kind:z.literal("dependency"), ecosystem:z.enum(["npm","Go"]),
  package:z.string().min(1).max(214).regex(/^[A-Za-z0-9@._~+/-]+$/).refine(value=>!value.includes("..")&&!value.startsWith("/")&&!value.endsWith("/")),
  version:z.string().max(96).regex(/^v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9+.-]+)?$/),
  relationship:z.enum(["direct","transitive"]).optional(),
});
export const schedule = z.strictObject({
  kind:z.literal("cron"), expression:z.string().trim().min(9).max(120).regex(/^[0-9a-zA-Z *?,/-]+$/),
  timezone:z.string().min(1).max(64).regex(/^[A-Za-z0-9_+/-]+$/),
  durationMinutes:z.int().min(0).max(1440),
  allowOverlap:z.boolean(),
  maxRuntimeMinutes:z.int().min(1).max(1440).optional(),
  completionDeadlineMinutes:z.int().min(1).max(1440).optional(),
  minIntervalMinutes:z.int().min(1).max(1440).optional(),
  windowDays:z.int().min(1).max(90).optional(),
});
export const jsonTypes=["string","number","boolean","object","array","null"] as const;
const fieldName=z.string().max(80).regex(/^[A-Za-z_][A-Za-z0-9_-]*$/);
export const apiContract = z.strictObject({
  kind:z.literal("api"),host:hostname,path:z.string().max(200).regex(/^\/[A-Za-z0-9/_~.-]*$/).refine(value=>!value.startsWith("//")&&!value.split("/").includes("..")),
  expectedStatus:z.int().min(200).max(499),
  fields:z.array(z.strictObject({name:fieldName,type:z.enum(jsonTypes)})).max(10),
  sunsetDate:z.iso.date().optional(),
  source:z.url({protocol:/^https$/}).max(240).optional(),
});
export const credential = z.strictObject({kind:z.literal("credential"),label:z.string().min(1).max(80),expiresOn:z.iso.date()});
export const apiLifecycle = z.strictObject({kind:z.literal("api_lifecycle"),provider:z.string().trim().min(1).max(80),
  version:z.string().trim().min(1).max(48),sunsetDate:z.iso.date(),verifiedOn:z.iso.date(),source:z.url({protocol:/^https$/}).max(240)});
export const target = z.discriminatedUnion("kind", [
  z.strictObject({kind: z.literal("domain"), host: hostname}),
  z.strictObject({kind: z.literal("software"), product: z.enum(products), version: release}),
  z.strictObject({kind:z.literal("dns"), host:hostname, expected:z.array(z.enum(dnsTypes)).max(8).optional()}),
  dependency,
  schedule,
  apiContract,
  apiLifecycle,
  credential,
]);

const stamp = z.iso.datetime();
export const observation = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("certificate"),
    issuer: z.string().max(1024), subject: z.string().max(1024),
    sans: z.array(z.string().max(253)).max(32),
    serial: z.string().max(128), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    issuedAt: stamp, expiresAt: stamp,
    validation: z.enum(["valid", "expired", "not_yet_valid", "hostname_mismatch", "invalid_chain"]),
  }),
  z.strictObject({
    kind:z.literal("dns"),
    answers:z.array(z.strictObject({
      resolver:z.enum(["cloudflare","google"]), type:z.enum(dnsTypes), status:z.int().min(-1).max(65535), authenticated:z.boolean(),
      count:z.int().min(0).max(2048), digest:z.string().regex(/^[a-f0-9]{64}$/), minTTL:z.int().min(0).max(2147483647).nullable(),
      records:z.array(z.string().max(220)).max(4), aliasIssue:z.enum(["cycle","dangling"]).optional(),
    })).max(16),
  }),
  z.strictObject({
    kind:z.literal("dependency"), advisories:z.array(z.string().regex(/^[A-Za-z0-9._-]{1,100}$/)).max(30),
    truncated:z.boolean(), metadataAvailable:z.boolean(), deprecation:z.string().max(240).optional(),
    upstream:z.strictObject({
      publishedAt:stamp.optional(),upgradeVersion:z.string().max(96).regex(/^v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9+.-]+)?$/).optional(),
      githubRepo:z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/).optional(),
      archived:z.boolean().optional(),lastPushAt:stamp.optional(),
    }).optional(),
  }),
  z.strictObject({
    kind:z.literal("cron"), next:z.array(stamp).max(8), horizonDays:z.int().min(1).max(90),
    overlapAt:stamp.optional(), runtimeLimitAt:stamp.optional(),completionDeadlineAt:stamp.optional(),frequencyLimitAt:stamp.optional(),
    tightestGapMinutes:z.number().min(0).nullable(),
    gaps:z.array(stamp).max(8), repeats:z.array(stamp).max(8),
  }),
  z.strictObject({
    kind:z.literal("api"),status:z.int().min(100).max(599),
    contentType:z.string().max(140),shape:z.enum(["object","array","primitive","unavailable"]),
    fields:z.array(z.strictObject({name:fieldName,type:z.enum([...jsonTypes,"missing"])})).max(10),
    sunsetAt:stamp.optional(),deprecatedAt:stamp.optional(),
  }),
  z.strictObject({kind:z.literal("credential"),expiresAt:stamp}),
  z.strictObject({kind:z.literal("api_lifecycle"),sunsetAt:stamp}),
  z.strictObject({
    kind: z.literal("release"), cycle: release,
    supportKnown: z.boolean(), supportEnded: z.boolean(), supportEndsAt: stamp.nullable(),
    activeSupportKnown: z.boolean(), activeSupportEnded: z.boolean(), activeSupportEndsAt: stamp.nullable(),
    source: z.url().max(256), fetchedAt: stamp,
  }),
]);
export const report = z.strictObject({
  version: z.literal(1),
  detector,
  target,
  observedAt: stamp,
  durationMs: z.int().min(0).max(120_000),
  outcome: z.enum(["ok", "failed"]),
  observation: observation.optional(),
  error: z.string().min(1).max(512).optional(),
});
export const claim = z.strictObject({
  version: z.literal(1), id: z.uuid(), leaseToken: z.string().regex(/^[a-f0-9]{64}$/),
  leaseSeconds: z.literal(90), target,
});
export type Target = z.infer<typeof target>;
export type Report = z.infer<typeof report>;
export type Observation = z.infer<typeof observation>;
