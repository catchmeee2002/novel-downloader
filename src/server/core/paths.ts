import os from "node:os";
import path from "node:path";

export function getDataDir(): string {
  if (process.env.NOVEL_DOWNLOADER_DATA_DIR) {
    return path.resolve(process.env.NOVEL_DOWNLOADER_DATA_DIR);
  }

  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA || os.homedir(), "NovelDownloader");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "NovelDownloader");
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "novel-downloader");
}

export function getDefaultOutputDir(): string {
  return path.join(os.homedir(), "Downloads", "NovelDownloader");
}
