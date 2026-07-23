import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { BrowserManager } from "./core/browser-manager.js";
import type { Exporter } from "./core/exporter.js";
import type { JobManager } from "./core/job-manager.js";
import type { LibraryStore } from "./core/library-store.js";
import type { SettingsStore } from "./core/settings-store.js";
import { redactError } from "./core/utils.js";

interface ApiDependencies {
  token: string;
  allowedOrigins: () => string[];
  settings: SettingsStore;
  browser: BrowserManager;
  jobs: JobManager;
  library: LibraryStore;
  exporter: Exporter;
}

const jobSchema = z.object({
  sourceUrl: z.string().url(),
  options: z
    .object({
      includeImages: z.boolean().optional(),
      refreshMode: z.enum(["incremental", "full"]).optional()
    })
    .optional()
});

const actionSchema = z.object({
  action: z.enum(["pause", "resume", "cancel", "retry", "export"])
});

export async function registerApi(app: FastifyInstance, deps: ApiDependencies): Promise<void> {
  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith("/api/")) {
      return;
    }
    if (request.headers["x-app-token"] !== deps.token) {
      await reply.code(401).send({ error: "本地控制台令牌无效，请从启动日志重新打开控制台" });
      return reply;
    }
    const origin = request.headers.origin;
    if (origin && !deps.allowedOrigins().includes(origin)) {
      await reply.code(403).send({ error: "请求来源不受信任" });
      return reply;
    }
  });

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/bootstrap", async () => ({
    settings: deps.settings.get(),
    jobs: deps.jobs.list(),
    library: await deps.library.list(),
    browserOpen: deps.browser.isOpen(),
    adapters: [{ id: "esjzone", name: "ESJ Zone", bookUrlHint: "https://www.esjzone.cc/detail/123.html" }]
  }));

  app.put("/api/settings", async (request, reply) => {
    if (deps.jobs.hasActiveJobs()) {
      return reply.code(409).send({ error: "有任务正在运行，暂停或等待任务结束后再修改浏览器与代理设置" });
    }
    try {
      const settings = await deps.settings.update(request.body);
      await deps.browser.close();
      return { settings };
    } catch (error) {
      return reply.code(400).send({ error: redactError(error) });
    }
  });

  app.post("/api/browser/login", async (request, reply) => {
    try {
      const body = z.object({ adapterId: z.string().default("esjzone") }).parse(request.body || {});
      await deps.jobs.openLogin(body.adapterId);
      return { ok: true };
    } catch (error) {
      return reply.code(400).send({ error: redactError(error) });
    }
  });

  app.get("/api/jobs", async () => ({ jobs: deps.jobs.list() }));

  app.post("/api/jobs", async (request, reply) => {
    try {
      const body = jobSchema.parse(request.body);
      const job = await deps.jobs.create(body.sourceUrl, body.options);
      return reply.code(202).send({ job });
    } catch (error) {
      return reply.code(400).send({ error: redactError(error) });
    }
  });

  app.post("/api/jobs/:id/action", async (request, reply) => {
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
      const { action } = actionSchema.parse(request.body);
      return { job: await deps.jobs.action(id, action) };
    } catch (error) {
      return reply.code(400).send({ error: redactError(error) });
    }
  });

  app.get("/api/library", async () => ({ library: await deps.library.list() }));

  app.post("/api/library/:bookKey/export", async (request, reply) => {
    try {
      const { bookKey } = z.object({ bookKey: z.string().min(1).max(180) }).parse(request.params);
      return { result: await deps.exporter.exportBook(bookKey) };
    } catch (error) {
      return reply.code(400).send({ error: redactError(error) });
    }
  });
}
