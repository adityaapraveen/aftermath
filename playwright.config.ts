import {defineConfig} from "@playwright/test";

const port = process.env.AFTERMATH_FIXTURE_PORT ?? "8795";
const origin = "http://127.0.0.1:"+port;

export default defineConfig({
  testDir:"apps/web/test",
  workers:1,
  use:{
    baseURL:origin,
    browserName:"chromium",
    locale:"en-US",
    timezoneId:"America/Los_Angeles",
    launchOptions:{executablePath:process.env.CHROME_BIN},
    trace:"retain-on-failure",
  },
  webServer:{
    command:"npm run build && node --experimental-strip-types scripts/browser-fixture.ts",
    url:origin+"/api/v1/ready",
    timeout:60_000,
    reuseExistingServer:false,
  },
});
