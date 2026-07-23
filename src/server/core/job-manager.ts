import { randomUUID } from "node:crypto";
import path from "node:path";
import type {
  BookManifest,
  ChapterRecord,
  DownloadJob,
  DownloadJobOptions,
  IntegrityIssue
} from "../../shared/types.js";
import type { SiteAdapter, SiteSession } from "./adapter.js";
import { ForbiddenError, LoginRequiredError, RateLimitError, UnsupportedUrlError } from "./errors.js";
import { Exporter } from "./exporter.js";
import { JobStore } from "./job-store.js";
import { LibraryStore } from "./library-store.js";
import { SettingsStore } from "./settings-store.js";
import { nowIso, redactError, sleep } from "./utils.js";

interface RuntimeControl {
  running: boolean;
  pauseRequested: boolean;
  cancelRequested: boolean;
  loginRequired: boolean;
}

export class JobManager {
  private readonly runtimes = new Map<string, RuntimeControl>();

  constructor(
    private readonly adapters: SiteAdapter[],
    private readonly session: SiteSession,
    private readonly settings: SettingsStore,
    private readonly library: LibraryStore,
    private readonly jobs: JobStore,
    private readonly exporter: Exporter,
    private readonly delay: (ms: number) => Promise<void> = sleep
  ) {}

  list(): DownloadJob[] {
    return this.jobs.list();
  }

  get(id: string): DownloadJob | undefined {
    return this.jobs.get(id);
  }

  hasActiveJobs(): boolean {
    return [...this.runtimes.values()].some((runtime) => runtime.running);
  }

  async create(sourceUrl: string, options?: Partial<DownloadJobOptions>): Promise<DownloadJob> {
    const adapter = this.adapters.find((candidate) => candidate.matches(sourceUrl));
    if (!adapter) {
      throw new UnsupportedUrlError("当前仅支持 ESJ 小说详情页或书籍论坛目录页 URL");
    }
    const normalized = adapter.normalizeBookUrl(sourceUrl);
    const now = nowIso();
    const defaults = this.settings.get();
    const job: DownloadJob = {
      id: randomUUID(),
      sourceUrl: normalized,
      adapterId: adapter.id,
      state: "queued",
      options: {
        includeImages: options?.includeImages ?? defaults.includeImages,
        refreshMode: options?.refreshMode || "incremental"
      },
      totalChapters: 0,
      completedChapters: 0,
      successfulChapters: 0,
      issueCount: 0,
      message: "等待开始",
      createdAt: now,
      updatedAt: now
    };
    await this.jobs.save(job);
    void this.run(job.id);
    return job;
  }

  async action(id: string, action: "pause" | "resume" | "cancel" | "retry" | "export"): Promise<DownloadJob> {
    const job = this.jobs.get(id);
    if (!job) {
      throw new Error("任务不存在");
    }
    const runtime = this.runtimes.get(id);
    if (action === "pause") {
      if (runtime?.running) {
        runtime.pauseRequested = true;
        job.message = "将在当前请求结束后暂停";
        job.updatedAt = nowIso();
        await this.jobs.save(job);
      }
      return job;
    }
    if (action === "cancel") {
      if (runtime?.running) {
        runtime.cancelRequested = true;
        job.message = "将在当前请求结束后取消";
      } else {
        job.state = "cancelled";
        job.message = "任务已取消";
      }
      job.updatedAt = nowIso();
      await this.jobs.save(job);
      return job;
    }
    if (action === "export") {
      if (!job.bookKey) {
        throw new Error("任务尚未发现书籍，不能导出");
      }
      job.exportResult = await this.exporter.exportBook(job.bookKey);
      job.issueCount = job.exportResult.issueCount;
      job.updatedAt = nowIso();
      await this.jobs.save(job);
      return job;
    }
    if (runtime?.running) {
      return job;
    }
    if (action === "retry") {
      job.options.refreshMode = "incremental";
    }
    job.state = "queued";
    job.error = undefined;
    job.message = action === "resume" ? "准备继续" : "准备重试";
    job.updatedAt = nowIso();
    await this.jobs.save(job);
    void this.run(id);
    return job;
  }

  async openLogin(adapterId = "esjzone"): Promise<void> {
    const adapter = this.adapters.find((candidate) => candidate.id === adapterId);
    if (!adapter) {
      throw new Error("站点适配器不存在");
    }
    await this.session.open(adapter.loginUrl);
  }

  private async run(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) {
      return;
    }
    const existingRuntime = this.runtimes.get(id);
    if (existingRuntime?.running) {
      return;
    }
    const runtime: RuntimeControl = {
      running: true,
      pauseRequested: false,
      cancelRequested: false,
      loginRequired: false
    };
    this.runtimes.set(id, runtime);

    try {
      const adapter = this.adapters.find((candidate) => candidate.id === job.adapterId);
      if (!adapter) {
        throw new Error(`缺少适配器：${job.adapterId}`);
      }
      await this.updateJob(job, { state: "discovering", message: "正在读取小说目录" });
      const snapshot = await this.withRetry(() => adapter.discover(this.session, job.sourceUrl));
      const bookKey = this.library.bookKey(snapshot.metadata.site, snapshot.metadata.bookId);
      job.bookKey = bookKey;
      job.bookTitle = snapshot.metadata.title;
      const manifest = await this.mergeManifest(bookKey, snapshot, job.options);
      await this.library.saveManifest(manifest);
      await this.downloadCover(manifest);

      const active = manifest.chapters.filter((chapter) => !chapter.removed).sort((a, b) => a.index - b.index);
      job.totalChapters = active.length;
      this.syncProgress(job, manifest);
      await this.updateJob(job, { state: "running", message: "正在下载章节" });

      const queue = active.filter((chapter) => chapter.status === "pending");
      let persistChain = Promise.resolve();
      const persist = async () => {
        persistChain = persistChain.then(async () => {
          manifest.updatedAt = nowIso();
          this.rebuildIssues(manifest);
          this.syncProgress(job, manifest);
          job.updatedAt = nowIso();
          await this.library.saveManifest(manifest);
          await this.jobs.save(job);
        });
        await persistChain;
      };

      const worker = async () => {
        while (queue.length > 0 && !runtime.pauseRequested && !runtime.cancelRequested && !runtime.loginRequired) {
          const chapter = queue.shift();
          if (!chapter) {
            break;
          }
          try {
            await this.downloadChapter(adapter, manifest, chapter, job.options.includeImages);
          } catch (error) {
            if (error instanceof LoginRequiredError) {
              runtime.loginRequired = true;
              chapter.status = "pending";
              chapter.error = undefined;
            } else if (error instanceof ForbiddenError) {
              chapter.status = "forbidden";
              chapter.error = redactError(error);
            } else {
              chapter.status = "failed";
              chapter.error = redactError(error);
            }
          }
          await persist();
          if (!runtime.pauseRequested && !runtime.cancelRequested && !runtime.loginRequired) {
            await this.delay(500 + Math.floor(Math.random() * 700));
          }
        }
      };

      const concurrency = Math.max(1, Math.min(this.settings.get().concurrency, 5));
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      await persistChain;

      if (runtime.cancelRequested) {
        await this.updateJob(job, { state: "cancelled", message: "任务已取消，已下载内容仍保留" });
        return;
      }
      if (runtime.pauseRequested) {
        await this.updateJob(job, { state: "paused", message: "任务已暂停，可继续" });
        return;
      }
      if (runtime.loginRequired) {
        await this.updateJob(job, { state: "waiting_for_login", message: "登录已失效，请在专用浏览器登录后继续" });
        await this.session.open(adapter.loginUrl).catch(() => undefined);
        return;
      }

      this.rebuildIssues(manifest);
      await this.library.saveManifest(manifest);
      job.exportResult = await this.exporter.exportBook(bookKey);
      job.issueCount = job.exportResult.issueCount;
      job.successfulChapters = manifest.chapters.filter((chapter) => !chapter.removed && chapter.status === "success").length;
      job.completedChapters = manifest.chapters.filter((chapter) => !chapter.removed && chapter.status !== "pending").length;
      await this.updateJob(job, {
        state: job.exportResult.incomplete ? "completed_incomplete" : "completed",
        message: job.exportResult.incomplete
          ? `导出完成，但有 ${job.exportResult.issueCount} 个缺口`
          : "下载与导出完成"
      });
    } catch (error) {
      if (error instanceof LoginRequiredError) {
        await this.updateJob(job, { state: "waiting_for_login", message: error.message, error: undefined });
        const adapter = this.adapters.find((candidate) => candidate.id === job.adapterId);
        if (adapter) {
          await this.session.open(adapter.loginUrl).catch(() => undefined);
        }
      } else {
        await this.updateJob(job, { state: "failed", message: "任务失败", error: redactError(error) });
      }
    } finally {
      runtime.running = false;
    }
  }

  private async mergeManifest(
    bookKey: string,
    snapshot: Awaited<ReturnType<SiteAdapter["discover"]>>,
    options: DownloadJobOptions
  ): Promise<BookManifest> {
    const existing = await this.library.loadManifest(bookKey);
    const imageIssueIndices = new Set(
      (existing?.issues || [])
        .filter((issue) => issue.reason === "image_failed")
        .map((issue) => issue.chapterIndex)
    );
    const existingByKey = new Map(
      (existing?.chapters || []).map((chapter) => [chapter.canonicalUrl || chapter.remoteId, chapter])
    );
    const chapters: ChapterRecord[] = snapshot.chapters.map((ref) => {
      const old = existingByKey.get(ref.canonicalUrl || ref.remoteId);
      const reusable =
        options.refreshMode === "incremental" &&
        old?.status === "success" &&
        old.chapterFile &&
        Boolean(old.imagesIncluded) === options.includeImages &&
        (!options.includeImages || !imageIssueIndices.has(ref.index));
      return {
        ...(reusable ? old : ref),
        ...ref,
        status: reusable ? "success" : ref.status,
        chapterFile: reusable ? old.chapterFile : undefined,
        fetchedAt: reusable ? old.fetchedAt : undefined,
        contentHash: reusable ? old.contentHash : undefined,
        imageAssets: reusable ? old.imageAssets : undefined,
        imagesIncluded: reusable ? old.imagesIncluded : undefined,
        error: reusable ? undefined : old?.status === "failed" ? old.error : undefined,
        removed: false
      };
    });
    const activeKeys = new Set(chapters.map((chapter) => chapter.canonicalUrl || chapter.remoteId));
    for (const old of existing?.chapters || []) {
      const key = old.canonicalUrl || old.remoteId;
      if (!activeKeys.has(key)) {
        chapters.push({ ...old, removed: true });
      }
    }
    const now = nowIso();
    const manifest: BookManifest = {
      schemaVersion: 1,
      bookKey,
      metadata: snapshot.metadata,
      chapters,
      issues:
        options.refreshMode === "incremental" && options.includeImages
          ? (existing?.issues || []).filter((issue) => issue.reason === "image_failed")
          : [],
      coverAsset: existing?.coverAsset,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      lastExport: existing?.lastExport
    };
    this.rebuildIssues(manifest);
    return manifest;
  }

  private async downloadChapter(
    adapter: SiteAdapter,
    manifest: BookManifest,
    chapter: ChapterRecord,
    includeImages: boolean
  ): Promise<void> {
    manifest.issues = manifest.issues.filter(
      (issue) => !(issue.reason === "image_failed" && issue.chapterIndex === chapter.index)
    );
    let parsed = await this.withRetry(() => adapter.fetchChapter(this.session, chapter.url, chapter.title));
    const imageAssets: string[] = [];
    if (!includeImages) {
      parsed = { ...parsed, images: [], contentHtml: removeImages(parsed.contentHtml) };
    } else {
      for (const image of parsed.images) {
        try {
          const response = await this.withRetry(() => this.session.fetchBinary(image.sourceUrl, 30_000));
          const contentType = response.headers["content-type"]?.split(";")[0].trim().toLowerCase() || "";
          if (response.status < 200 || response.status >= 300) {
            throw new Error(`HTTP ${response.status}`);
          }
          if (!contentType.startsWith("image/")) {
            throw new Error(`响应不是图片：${contentType || "unknown"}`);
          }
          if (response.body.length > 12 * 1024 * 1024) {
            throw new Error("图片超过 12 MiB 限制");
          }
          const finalName = replaceImageExtension(image.assetName, contentType);
          const assetPath = await this.library.saveAsset(manifest.bookKey, finalName, response.body);
          imageAssets.push(assetPath);
          if (finalName !== image.assetName) {
            parsed.contentHtml = parsed.contentHtml.replaceAll(`assets/${image.assetName}`, `assets/${finalName}`);
          }
        } catch (error) {
          parsed.contentHtml = removeImageByName(parsed.contentHtml, image.assetName);
          manifest.issues.push({
            chapterIndex: chapter.index,
            chapterTitle: chapter.title,
            url: image.sourceUrl,
            reason: "image_failed",
            message: redactError(error)
          });
        }
      }
    }
    const saved = await this.library.saveChapter(manifest.bookKey, chapter, parsed, imageAssets, includeImages);
    Object.assign(chapter, saved);
  }

  private async downloadCover(manifest: BookManifest): Promise<void> {
    if (manifest.coverAsset || !manifest.metadata.coverUrl) {
      return;
    }
    try {
      const response = await this.withRetry(() => this.session.fetchBinary(manifest.metadata.coverUrl!, 30_000));
      const contentType = response.headers["content-type"]?.split(";")[0].trim().toLowerCase() || "image/jpeg";
      if (response.status < 200 || response.status >= 300 || !contentType.startsWith("image/") || response.body.length > 12 * 1024 * 1024) {
        return;
      }
      const coverName = `cover${extensionForContentType(contentType)}`;
      manifest.coverAsset = await this.library.saveAsset(manifest.bookKey, coverName, response.body);
      await this.library.saveManifest(manifest);
    } catch {
      // Cover failure does not make the text archive incomplete.
    }
  }

  private rebuildIssues(manifest: BookManifest): void {
    const imageIssues = manifest.issues.filter((issue) => issue.reason === "image_failed");
    const issues: IntegrityIssue[] = [...imageIssues];
    for (const chapter of manifest.chapters.filter((item) => !item.removed)) {
      if (chapter.status === "success" || chapter.status === "pending") {
        continue;
      }
      issues.push({
        chapterIndex: chapter.index,
        chapterTitle: chapter.title,
        url: chapter.url,
        reason:
          chapter.status === "external"
            ? "external"
            : chapter.status === "missing"
              ? "missing_link"
              : chapter.status === "forbidden"
                ? "forbidden"
                : chapter.error?.includes("解析")
                  ? "parse_failed"
                  : "fetch_failed",
        message: chapter.error || chapter.reason || "章节未成功获取"
      });
    }
    manifest.issues = dedupeIssues(issues);
  }

  private syncProgress(job: DownloadJob, manifest: BookManifest): void {
    const active = manifest.chapters.filter((chapter) => !chapter.removed);
    job.totalChapters = active.length;
    job.completedChapters = active.filter((chapter) => chapter.status !== "pending").length;
    job.successfulChapters = active.filter((chapter) => chapter.status === "success").length;
    job.issueCount = manifest.issues.length;
  }

  private async updateJob(job: DownloadJob, patch: Partial<DownloadJob>): Promise<void> {
    Object.assign(job, patch, { updatedAt: nowIso() });
    await this.jobs.save(job);
  }

  private async withRetry<T>(operation: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await operation();
      } catch (error) {
        if (error instanceof LoginRequiredError || error instanceof ForbiddenError || error instanceof UnsupportedUrlError) {
          throw error;
        }
        lastError = error;
        if (attempt === 3) {
          break;
        }
        const waitMs = error instanceof RateLimitError ? error.retryAfterMs : attempt * 1_000 + Math.floor(Math.random() * 500);
        await this.delay(waitMs);
      }
    }
    throw lastError instanceof Error ? lastError : new Error("请求失败");
  }
}

function removeImages(html: string): string {
  return html.replace(/<img\b[^>]*>/gi, "");
}

function removeImageByName(html: string, assetName: string): string {
  const escaped = assetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return html.replace(new RegExp(`<img\\b[^>]*src=["']assets/${escaped}["'][^>]*>`, "gi"), "");
}

function replaceImageExtension(assetName: string, contentType: string): string {
  return `${path.basename(assetName, path.extname(assetName))}${extensionForContentType(contentType)}`;
}

function extensionForContentType(contentType: string): string {
  if (contentType.includes("png")) return ".png";
  if (contentType.includes("gif")) return ".gif";
  if (contentType.includes("webp")) return ".webp";
  if (contentType.includes("svg")) return ".svg";
  return ".jpg";
}

function dedupeIssues(issues: IntegrityIssue[]): IntegrityIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = `${issue.chapterIndex}:${issue.reason}:${issue.url}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
