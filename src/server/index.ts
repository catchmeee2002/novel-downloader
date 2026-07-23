import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import Fastify, { LogController } from "fastify";
import fastifyStatic from "@fastify/static";
import open from "open";
import { EsjAdapter } from "./adapters/esj.js";
import { registerApi } from "./api.js";
import { BrowserManager } from "./core/browser-manager.js";
import { Exporter } from "./core/exporter.js";
import { JobManager } from "./core/job-manager.js";
import { JobStore } from "./core/job-store.js";
import { LibraryStore } from "./core/library-store.js";
import { getDataDir } from "./core/paths.js";
import { SettingsStore } from "./core/settings-store.js";

const dataDir = getDataDir();
await mkdir(dataDir, { recursive: true });

const app = Fastify({
  logController: new LogController({ disableRequestLogging: true }),
  logger: {
    level: process.env.NOVEL_DOWNLOADER_LOG_LEVEL || "info",
    redact: [
      "req.headers.cookie",
      "req.headers.authorization",
      "req.headers.proxy-authorization",
      "req.headers.x-app-token",
      "res.headers.set-cookie"
    ]
  }
});

const settings = new SettingsStore(dataDir);
const library = new LibraryStore(dataDir);
const jobStore = new JobStore(dataDir);
await Promise.all([settings.initialize(), library.initialize(), jobStore.initialize()]);

const browser = new BrowserManager(dataDir, () => settings.get(true));
const exporter = new Exporter(library, () => settings.get());
const jobs = new JobManager([new EsjAdapter()], browser, settings, library, jobStore, exporter);
const token = process.env.NOVEL_DOWNLOADER_TOKEN || randomBytes(24).toString("base64url");
let appOrigin = "";

await registerApi(app, {
  token,
  allowedOrigins: () => [appOrigin, "http://127.0.0.1:5173", "http://localhost:5173"].filter(Boolean),
  settings,
  browser,
  jobs,
  library,
  exporter
});

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(currentDir, "../web");
if (existsSync(webRoot)) {
  await app.register(fastifyStatic, { root: webRoot, prefix: "/" });
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api/")) {
      return reply.code(404).send({ error: "接口不存在" });
    }
    return reply.sendFile("index.html");
  });
} else {
  app.get("/", async () => ({
    message: "Web 控制台尚未构建；开发模式请访问 http://127.0.0.1:5173"
  }));
}

const requestedPort = Number(process.env.NOVEL_DOWNLOADER_PORT || 43821);
let address: string;
try {
  address = await app.listen({ host: "127.0.0.1", port: requestedPort });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") {
    throw error;
  }
  address = await app.listen({ host: "127.0.0.1", port: 0 });
}
appOrigin = address.replace("0.0.0.0", "127.0.0.1");
const controlUrl = `${appOrigin}/?token=${encodeURIComponent(token)}`;
app.log.info({ dataDir, address: appOrigin }, "Novel Downloader 已启动");
process.stdout.write(`控制台地址（本次启动有效）：${controlUrl}\n`);

if (process.env.NOVEL_DOWNLOADER_NO_OPEN !== "1") {
  await open(controlUrl).catch((error) => app.log.warn({ error }, "无法自动打开控制台"));
}

const shutdown = async () => {
  await browser.close();
  await app.close();
};
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
