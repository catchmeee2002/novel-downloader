import path from "node:path";
import { chromium, type BrowserContext } from "playwright";
import type { AppSettings } from "../../shared/types.js";
import type { BinaryResponse, SiteSession, TextResponse } from "./adapter.js";
import { RateLimitError } from "./errors.js";

function responseHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
}

export class BrowserManager implements SiteSession {
  private context?: BrowserContext;
  private launchFingerprint = "";

  constructor(
    private readonly dataDir: string,
    private readonly settingsProvider: () => AppSettings
  ) {}

  isOpen(): boolean {
    return Boolean(this.context);
  }

  async ensureOpen(): Promise<BrowserContext> {
    const settings = this.settingsProvider();
    const fingerprint = JSON.stringify({
      channel: settings.browserChannel,
      executablePath: settings.browserExecutablePath,
      proxy: settings.proxy
    });

    if (this.context && this.launchFingerprint === fingerprint) {
      return this.context;
    }
    if (this.context) {
      await this.close();
    }

    const profileDir = path.join(this.dataDir, "browser-profile");
    const baseOptions: NonNullable<Parameters<typeof chromium.launchPersistentContext>[1]> = {
      headless: false,
      acceptDownloads: false,
      viewport: null,
      locale: "zh-CN",
      executablePath: settings.browserExecutablePath || undefined,
      proxy:
        settings.proxy.mode === "custom" && settings.proxy.server
          ? {
              server: settings.proxy.server,
              username: settings.proxy.username || undefined,
              password: settings.proxy.password || undefined,
              bypass: settings.proxy.bypass || undefined
            }
          : undefined
    };

    const candidates = this.channelCandidates(settings);
    let lastError: unknown;
    for (const channel of candidates) {
      try {
        this.context = await chromium.launchPersistentContext(profileDir, {
          ...baseOptions,
          channel: channel === "chromium" ? undefined : channel
        });
        this.launchFingerprint = fingerprint;
        this.context.on("close", () => {
          this.context = undefined;
          this.launchFingerprint = "";
        });
        return this.context;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("无法启动 Chrome、Edge 或 Chromium");
  }

  async open(url: string): Promise<void> {
    const context = await this.ensureOpen();
    const page = context.pages()[0] || (await context.newPage());
    await page.bringToFront();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => undefined);
  }

  async fetchText(url: string, timeoutMs = 30_000): Promise<TextResponse> {
    const context = await this.ensureOpen();
    const response = await context.request.get(url, { timeout: timeoutMs, failOnStatusCode: false });
    const headers = responseHeaders(response.headers());
    if (response.status() === 429) {
      throw new RateLimitError("站点返回 429，已触发限流", parseRetryAfter(headers["retry-after"]));
    }
    return {
      url: response.url(),
      status: response.status(),
      headers,
      text: await response.text()
    };
  }

  async fetchBinary(url: string, timeoutMs = 30_000): Promise<BinaryResponse> {
    const context = await this.ensureOpen();
    const response = await context.request.get(url, { timeout: timeoutMs, failOnStatusCode: false });
    const headers = responseHeaders(response.headers());
    if (response.status() === 429) {
      throw new RateLimitError("资源请求触发限流", parseRetryAfter(headers["retry-after"]));
    }
    return {
      url: response.url(),
      status: response.status(),
      headers,
      body: await response.body()
    };
  }

  async close(): Promise<void> {
    const context = this.context;
    this.context = undefined;
    this.launchFingerprint = "";
    await context?.close().catch(() => undefined);
  }

  private channelCandidates(settings: AppSettings): Array<"chrome" | "msedge" | "chromium"> {
    if (settings.browserExecutablePath) {
      return ["chromium"];
    }
    if (settings.browserChannel !== "auto") {
      return [settings.browserChannel];
    }
    return process.platform === "win32"
      ? ["chrome", "msedge", "chromium"]
      : ["chrome", "msedge", "chromium"];
  }
}

function parseRetryAfter(value?: string): number {
  if (!value) {
    return 30_000;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds)) {
    return Math.min(Math.max(seconds * 1000, 1_000), 120_000);
  }
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? 30_000 : Math.min(Math.max(timestamp - Date.now(), 1_000), 120_000);
}
