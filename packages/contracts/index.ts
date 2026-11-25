import { z } from "zod";

import {products} from "./products.ts";
export {products};
export const hostname = z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
export const release = z.string().regex(/^\d{1,4}(?:\.\d{1,4}){0,3}$/);
export const target = z.discriminatedUnion("kind", [
  z.strictObject({kind: z.literal("domain"), host: hostname}),
  z.strictObject({kind: z.literal("software"), product: z.enum(products), version: release}),
]);

const stamp = z.iso.datetime();
export const observation = z.union([
  z.strictObject({
    kind: z.literal("certificate"),
    issuer: z.string().max(1024), subject: z.string().max(1024),
    sans: z.array(z.string().max(253)).max(32),
    serial: z.string().max(128), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    issuedAt: stamp, expiresAt: stamp,
    validation: z.enum(["valid", "expired", "not_yet_valid", "hostname_mismatch", "invalid_chain"]),
  }),
  z.strictObject({
    kind: z.literal("release"), cycle: release,
    supportKnown: z.boolean(), supportEnded: z.boolean(), supportEndsAt: stamp.nullable(),
    activeSupportKnown: z.boolean(), activeSupportEnded: z.boolean(), activeSupportEndsAt: stamp.nullable(),
    source: z.url().max(256), fetchedAt: stamp,
  }),
]);
export const report = z.strictObject({
  version: z.literal(1),
  detector: z.enum(["tls", "lifecycle"]),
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
