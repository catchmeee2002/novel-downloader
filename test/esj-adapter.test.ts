import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EsjAdapter } from "../src/server/adapters/esj.js";
import type { BinaryResponse, SiteSession, TextResponse } from "../src/server/core/adapter.js";
import { LoginRequiredError, UnsupportedUrlError } from "../src/server/core/errors.js";

const fixtures = path.join(process.cwd(), "test", "fixtures");

class FixtureSession implements SiteSession {
  constructor(private readonly pages: Record<string, TextResponse>) {}
  async fetchText(url: string): Promise<TextResponse> {
    const response = this.pages[url];
    if (!response) throw new Error(`unexpected URL ${url}`);
    return response;
  }
  async fetchBinary(): Promise<BinaryResponse> {
    throw new Error("not used");
  }
  async open(): Promise<void> {}
}

describe("EsjAdapter", () => {
  it("discovers metadata and classifies non-downloadable chapters", async () => {
    const html = await readFile(path.join(fixtures, "esj-detail.html"), "utf8");
    const detailUrl = "https://www.esjzone.cc/detail/100.html";
    const adapter = new EsjAdapter();
    const snapshot = await adapter.discover(
      new FixtureSession({ [detailUrl]: { url: detailUrl, status: 200, headers: {}, text: html } }),
      detailUrl
    );

    expect(snapshot.metadata).toMatchObject({
      bookId: "100",
      title: "测试小说",
      author: "测试作者",
      tags: ["异世界", "冒险"]
    });
    expect(snapshot.chapters.map((chapter) => chapter.status)).toEqual(["pending", "external", "missing"]);
    expect(snapshot.chapters[0].remoteId).toBe("100-1001");
  });

  it("parses and sanitizes chapter content", async () => {
    const html = await readFile(path.join(fixtures, "esj-chapter.html"), "utf8");
    const chapterUrl = "https://www.esjzone.cc/forum/100/1001.html";
    const adapter = new EsjAdapter();
    const chapter = await adapter.fetchChapter(
      new FixtureSession({ [chapterUrl]: { url: chapterUrl, status: 200, headers: {}, text: html } }),
      chapterUrl,
      "第一章"
    );

    expect(chapter.title).toBe("第一章 真正标题");
    expect(chapter.contentText).toContain("第一段\n换行");
    expect(chapter.contentHtml).not.toContain("script");
    expect(chapter.contentHtml).not.toContain("onload");
    expect(chapter.images).toHaveLength(1);
    expect(chapter.contentHtml).toContain(`assets/${chapter.images[0].assetName}`);
  });

  it("recognizes login pages and rejects home URLs", async () => {
    const adapter = new EsjAdapter();
    expect(() => adapter.normalizeBookUrl("https://www.esjzone.cc/")).toThrow(UnsupportedUrlError);
    const detailUrl = "https://www.esjzone.cc/detail/100.html";
    await expect(
      adapter.discover(
        new FixtureSession({
          [detailUrl]: {
            url: "https://www.esjzone.cc/my/login",
            status: 200,
            headers: {},
            text: '<form action="/my/login"><input type="password" /></form>'
          }
        }),
        detailUrl
      )
    ).rejects.toBeInstanceOf(LoginRequiredError);
  });
});
