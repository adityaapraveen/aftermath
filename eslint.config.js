import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {ignores:["**/dist/**","**/.wrangler/**","playwright-report/**","test-results/**"]},
  {files:["**/*.{ts,tsx}"], extends:[js.configs.recommended,...tseslint.configs.recommended]},
);
