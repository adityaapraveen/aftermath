export const detectorNames = {
  tls:"TLS",
  lifecycle:"Lifecycle",
  dns:"DNS",
  dependencies:"Dependencies",
  cron:"Cron",
  api:"API contract",
  credential:"Credential expiry",
} as const;
export type Detector = keyof typeof detectorNames;
export const dnsTypes = ["A","AAAA","CNAME","MX","TXT","NS","CAA","SOA"] as const;
