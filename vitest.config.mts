import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
  test: {
    include: ["tests/**/*.test.ts"],
    env: loadEnv("development", process.cwd(), "NEXT_PUBLIC_"),
    testTimeout: 30000,
  },
});
