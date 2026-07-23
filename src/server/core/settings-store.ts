import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { AppSettings } from "../../shared/types.js";
import { atomicWriteFile } from "./utils.js";
import { getDefaultOutputDir } from "./paths.js";

const settingsSchema = z.object({
  outputDir: z.string().min(1),
  browserChannel: z.enum(["auto", "chrome", "msedge", "chromium"]),
  browserExecutablePath: z.string(),
  concurrency: z.number().int().min(1).max(5),
  includeImages: z.boolean(),
  proxy: z.object({
    mode: z.enum(["system", "custom"]),
    server: z.string(),
    username: z.string(),
    password: z.string().optional(),
    bypass: z.string()
  })
});

const defaultSettings: AppSettings = {
  outputDir: getDefaultOutputDir(),
  browserChannel: "auto",
  browserExecutablePath: "",
  concurrency: 2,
  includeImages: false,
  proxy: {
    mode: "system",
    server: "",
    username: "",
    bypass: ""
  }
};

export class SettingsStore {
  private settings: AppSettings = structuredClone(defaultSettings);
  private sessionProxyPassword = "";

  constructor(private readonly dataDir: string) {}

  async initialize(): Promise<void> {
    try {
      const raw = await readFile(path.join(this.dataDir, "settings.json"), "utf8");
      const parsed = settingsSchema.parse(JSON.parse(raw));
      this.settings = { ...parsed, proxy: { ...parsed.proxy, password: undefined } };
    } catch {
      this.settings = structuredClone(defaultSettings);
    }
  }

  get(includeSessionSecret = false): AppSettings {
    return {
      ...this.settings,
      proxy: {
        ...this.settings.proxy,
        password: includeSessionSecret ? this.sessionProxyPassword || undefined : undefined
      }
    };
  }

  async update(input: unknown): Promise<AppSettings> {
    const parsed = settingsSchema.parse(input);
    this.sessionProxyPassword = parsed.proxy.password || "";
    this.settings = {
      ...parsed,
      proxy: { ...parsed.proxy, password: undefined }
    };
    await this.persist();
    return this.get();
  }

  private async persist(): Promise<void> {
    await atomicWriteFile(
      path.join(this.dataDir, "settings.json"),
      JSON.stringify(this.get(false), null, 2)
    );
  }
}
