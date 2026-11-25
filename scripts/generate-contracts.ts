import {readFileSync, writeFileSync} from "node:fs";
import {z} from "zod";
import {claim, report} from "../packages/contracts/index.ts";

const openapiPath = new URL("../docs/api/openapi.v1.json", import.meta.url);
const openapi = JSON.parse(readFileSync(openapiPath, "utf8"));
const check = process.argv.includes("--check");

for (const [kind, schema] of Object.entries({claim, report})) {
  const path = new URL(`../packages/contracts/${kind}.v1.schema.json`, import.meta.url);
  const json = JSON.stringify(z.toJSONSchema(schema), null, 2) + "\n";
  const title = kind[0].toUpperCase() + kind.slice(1);
  const embedded = {...z.toJSONSchema(schema)};
  delete embedded.$schema;
  if (check) {
    if (readFileSync(path, "utf8") !== json || JSON.stringify(openapi.components.schemas[title]) !== JSON.stringify(embedded)) {
      throw new Error(`Contract drift in ${path.pathname}`);
    }
  } else {
    writeFileSync(path, json);
    openapi.components.schemas[title] = embedded;
  }
}

if (!check) writeFileSync(openapiPath, JSON.stringify(openapi, null, 2) + "\n");
