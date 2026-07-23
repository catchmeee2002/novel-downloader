import { mkdir, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { DownloadJob } from "../../shared/types.js";
import { atomicWriteFile, nowIso } from "./utils.js";

const TERMINAL_STATES = new Set(["completed", "completed_incomplete", "failed", "cancelled"]);

export class JobStore {
  private readonly jobs = new Map<string, DownloadJob>();
  private readonly jobsDir: string;

  constructor(dataDir: string) {
    this.jobsDir = path.join(dataDir, "jobs");
  }

  async initialize(): Promise<void> {
    await mkdir(this.jobsDir, { recursive: true });
    const entries = await readdir(this.jobsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      try {
        const raw = await readFile(path.join(this.jobsDir, entry.name), "utf8");
        const job = JSON.parse(raw) as DownloadJob;
        if (!TERMINAL_STATES.has(job.state)) {
          job.state = "paused";
          job.message = "应用重启后已暂停，可继续任务";
          job.updatedAt = nowIso();
        }
        this.jobs.set(job.id, job);
        await this.save(job);
      } catch {
        // Ignore corrupt job snapshots; book manifests remain the source of downloaded content.
      }
    }
  }

  list(): DownloadJob[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): DownloadJob | undefined {
    return this.jobs.get(id);
  }

  async save(job: DownloadJob): Promise<void> {
    this.jobs.set(job.id, job);
    await atomicWriteFile(path.join(this.jobsDir, `${job.id}.json`), JSON.stringify(job, null, 2));
  }
}
