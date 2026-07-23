import os from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "test/e2e",
  timeout: 30_000,
  use: {
    baseURL: "http://127.0.0.1:43829",
    trace: "retain-on-failure"
  },
  webServer: {
    command: "node dist/server/index.js",
    url: "http://127.0.0.1:43829/?token=test-token",
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      NOVEL_DOWNLOADER_PORT: "43829",
      NOVEL_DOWNLOADER_TOKEN: "test-token",
      NOVEL_DOWNLOADER_NO_OPEN: "1",
      NOVEL_DOWNLOADER_DATA_DIR: path.join(os.tmpdir(), "novel-downloader-e2e")
    }
  }
});
