import {fileURLToPath} from "node:url";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import {defineConfig} from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react(), tailwind()],
  resolve: {alias: {"@": fileURLToPath(new URL("./src", import.meta.url))}},
});
