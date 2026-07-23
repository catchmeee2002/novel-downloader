import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { BookSnapshot, ParsedChapter } from "../src/shared/types.js";
import type { BinaryResponse, SiteAdapter, SiteSession, TextResponse } from "../src/server/core/adapter.js";
import { Exporter } from "../src/server/core/exporter.js";
import { JobManager } from "../src/server/core/job-manager.js";
import { JobStore } from "../src/server/core/job-store.js";
import { LibraryStore } from "../src/server/core/library-store.js";
import { SettingsStore } from "../src/server/core/settings-store.js";

class NoopSession implements SiteSession {
  async fetchText(): Promise<TextResponse> { throw new Error("not used"); }
  async fetchBinary(): Promise<BinaryResponse> { throw new Error("not used"); }
  async open(): Promise<void> {}
}

class FakeAdapter implements SiteAdapter {
  readonly id = "fake";
  readonly displayName = "Fake";
  readonly loginUrl = "https://fiction.test/login";
  fetchCount = 0;
  snapshot: BookSnapshot = {
    metadata: {
      site: "fake",
      bookId: "book-1",
      title: "增量测试",
      author: "作者",
      description: "",
      tags: [],
      sourceUrl: "https://fiction.test/book/1"
    },
    chapters: [
      { index: 0, remoteId: "1", title: "第一章", url: "https://fiction.test/chapter/1", canonicalUrl: "https://fiction.test/chapter/1", status: "pending" },
      { index: 1, remoteId: "2", title: "第二章", url: "https://fiction.test/chapter/2", canonicalUrl: "https://fiction.test/chapter/2", status: "pending" }
    ]
  };
  matches(url: string): boolean { return url.startsWith("https://fiction.test/book/"); }
  normalizeBookUrl(url: string): string { return url; }
  async discover(): Promise<BookSnapshot> { return structuredClone(this.snapshot); }
  async fetchChapter(_session: SiteSession, _url: string, fallbackTitle: string): Promise<ParsedChapter> {
    this.fetchCount += 1;
    return { title: fallbackTitle, author: "作者", contentHtml: `<p>${fallbackTitle}正文</p>`, contentText: `${fallbackTitle}正文`, images: [] };
  }
}

describe("JobManager", () => {
  it("reuses successful chapters and only fetches new chapters on incremental sync", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "novel-job-"));
    const settings = new SettingsStore(root);
    const library = new LibraryStore(root);
    const jobs = new JobStore(root);
    await Promise.all([settings.initialize(), library.initialize(), jobs.initialize()]);
    await settings.update({
      ...settings.get(),
      outputDir: path.join(root, "output")
    });
    const adapter = new FakeAdapter();
    const exporter = new Exporter(library, () => settings.get());
    const manager = new JobManager([adapter], new NoopSession(), settings, library, jobs, exporter, async () => {});

    const first = await manager.create("https://fiction.test/book/1");
    await waitForTerminal(manager, first.id);
    expect(adapter.fetchCount).toBe(2);

    adapter.snapshot.chapters.push({
      index: 2,
      remoteId: "3",
      title: "第三章",
      url: "https://fiction.test/chapter/3",
      canonicalUrl: "https://fiction.test/chapter/3",
      status: "pending"
    });
    const second = await manager.create("https://fiction.test/book/1", { refreshMode: "incremental" });
    const completed = await waitForTerminal(manager, second.id);
    expect(adapter.fetchCount).toBe(3);
    expect(completed.state).toBe("completed");
    expect(completed.successfulChapters).toBe(3);
  });
});

async function waitForTerminal(manager: JobManager, id: string) {
  const terminal = new Set(["completed", "completed_incomplete", "failed", "cancelled", "waiting_for_login"]);
  for (let attempt = 0; attempt < 200; attempt++) {
    const job = manager.get(id)!;
    if (terminal.has(job.state)) return job;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("job did not finish");
}
