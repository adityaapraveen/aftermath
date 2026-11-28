const configured = process.env.AFTERMATH_WORKER_ORIGIN;
if (!configured) {
  throw new Error("Set AFTERMATH_WORKER_ORIGIN to the deployed Cloudflare Worker HTTPS origin.");
}
const worker = new URL(configured);
if (worker.protocol !== "https:" || worker.username || worker.password || worker.href !== worker.origin + "/") {
  throw new Error("AFTERMATH_WORKER_ORIGIN must be a bare HTTPS origin.");
}

export const config = {
  framework: "vite",
  buildCommand: "npm run build",
  outputDirectory: "apps/web/dist",
  rewrites: [
    {source: "/api/:path*", destination: worker.origin + "/api/:path*"},
    {source: "/demo", destination: "/index.html"},
    {source: "/app", destination: "/index.html"},
    {source: "/app/:path*", destination: "/index.html"},
  ],
  headers: [{
    source:"/api/:path*",
    headers:[{key:"x-vercel-enable-rewrite-caching",value:"0"}],
  },{
    source: "/:path*",
    headers: [
      {key:"Content-Security-Policy", value:"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"},
      {key:"X-Content-Type-Options", value:"nosniff"},
      {key:"Referrer-Policy", value:"strict-origin-when-cross-origin"},
      {key:"Permissions-Policy", value:"camera=(), microphone=(), geolocation=()"},
    ],
  },{
    source:"/api/v1/auth/github",
    headers:[{key:"Content-Security-Policy",value:"default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'unsafe-inline'; form-action 'self' https://github.com; frame-ancestors 'none'; base-uri 'none'"}],
  }],
};
