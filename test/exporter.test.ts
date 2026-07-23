import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import type { AppSettings, BookManifest, ChapterRecord, ParsedChapter } from "../src/shared/types.js";
import { Exporter } from "../src/server/core/exporter.js";
import { LibraryStore } from "../src/server/core/library-store.js";

describe("Exporter", () => {
  it("writes EPUB, TXT and a visible integrity report", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "novel-export-"));
    const outputDir = path.join(root, "output");
    const library = new LibraryStore(root);
    await library.initialize();
    const settings: AppSettings = {
      outputDir,
      browserChannel: "auto",
      browserExecutablePath: "",
      concurrency: 2,
      includeImages: false,
      proxy: { mode: "system", server: "", username: "", bypass: "" }
    };
    const bookKey = "test-1";
    const success: ChapterRecord = {
      index: 0,
      remoteId: "1",
      title: "第一章",
      url: "https://example.test/1",
      canonicalUrl: "https://example.test/1",
      status: "pending"
    };
    const parsed: ParsedChapter = {
      title: "第一章",
      author: "作者",
      contentHtml: '<p>正文<img src="assets/image-test.png" alt="插图" /></p>',
      contentText: "正文",
      images: []
    };
    const imageAsset = await library.saveAsset(bookKey, "image-test.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const saved = await library.saveChapter(bookKey, success, parsed, [imageAsset], true);
    const manifest: BookManifest = {
      schemaVersion: 1,
      bookKey,
      metadata: {
        site: "test",
        bookId: "1",
        title: "导出测试",
        author: "作者",
        description: "简介",
        tags: ["测试"],
        sourceUrl: "https://example.test/book"
      },
      chapters: [
        saved,
        {
          index: 1,
          remoteId: "2",
          title: "第二章",
          url: "https://outside.test/2",
          canonicalUrl: "https://outside.test/2",
          status: "external",
          reason: "站外链接"
        }
      ],
      issues: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    await library.saveManifest(manifest);

    const result = await new Exporter(library, () => settings).exportBook(bookKey);
    expect(result.incomplete).toBe(true);
    const txt = await readFile(result.txtPath, "utf8");
    expect(txt).toContain("正文");
    expect(txt).toContain("本章缺失");
    const report = JSON.parse(await readFile(result.reportPath, "utf8"));
    expect(report.complete).toBe(false);
    expect(report.issues[0].reason).toBe("external");

    const zip = await JSZip.loadAsync(await readFile(result.epubPath));
    expect(await zip.file("mimetype")?.async("string")).toBe("application/epub+zip");
    expect(await zip.file("OEBPS/chapter-1.xhtml")?.async("string")).toContain('src="assets/image-test.png"');
    expect(zip.file("OEBPS/assets/image-test.png")).toBeTruthy();
    expect(await zip.file("OEBPS/chapter-2.xhtml")?.async("string")).toContain("本章缺失");
    expect(zip.file("OEBPS/nav.xhtml")).toBeTruthy();
  });
});
