import os from "os";
import path from "path";
import { mkdtempSync } from "fs";
import { defineConfig } from "vitest/config";

// Never let tests write accounts, sessions or history into a real data directory.
const dataDir = mkdtempSync(path.join(os.tmpdir(), "trace-test-data-"));

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    env: { TRACE_AUTH: "off", TRACE_DATA_DIR: dataDir },
    include: ["src/__tests__/**/*.test.ts"]
  }
});
