import { useCallback, useEffect, useState } from "react";
import type { AppSettings, DownloadJob, LibraryItem, RefreshMode } from "../shared/types";
import { api, hasToken } from "./api";

interface Bootstrap {
  settings: AppSettings;
  jobs: DownloadJob[];
  library: LibraryItem[];
  browserOpen: boolean;
}

const stateLabels: Record<DownloadJob["state"], string> = {
  queued: "排队中",
  discovering: "读取目录",
  waiting_for_login: "等待登录",
  running: "下载中",
  paused: "已暂停",
  completed: "已完成",
  completed_incomplete: "完成但有缺口",
  failed: "失败",
  cancelled: "已取消"
};

export function App() {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [error, setError] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [includeImages, setIncludeImages] = useState(false);
  const [refreshMode, setRefreshMode] = useState<RefreshMode>("incremental");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!hasToken()) return;
    try {
      setData(await api<Bootstrap>("/api/bootstrap"));
      setError("");
    } catch (fetchError) {
      setError(fetchError instanceof Error ? fetchError.message : String(fetchError));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(timer);
  }, [refresh]);

  if (!hasToken()) {
    return <main className="shell"><section className="panel danger"><h1>缺少控制台令牌</h1><p>请使用启动日志中带 token 的本地地址重新打开页面。</p></section></main>;
  }

  const createJob = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api("/api/jobs", {
        method: "POST",
        body: JSON.stringify({ sourceUrl, options: { includeImages, refreshMode } })
      });
      setSourceUrl("");
      await refresh();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : String(submitError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="shell">
      <header className="hero">
        <div>
          <span className="eyebrow">LOCAL · WINDOWS + MACOS</span>
          <h1>Novel Downloader</h1>
          <p>登录、代理、断点续传与完整性报告都留在你的电脑上。</p>
        </div>
        <button className="secondary" onClick={() => void run(() => api("/api/browser/login", { method: "POST", body: JSON.stringify({ adapterId: "esjzone" }) }), setError)}>
          打开 ESJ 登录窗口
        </button>
      </header>

      {error && <section className="alert">{error}</section>}

      <section className="grid two">
        <form className="panel" onSubmit={createJob}>
          <div className="section-title"><h2>新建任务</h2><span>ESJ Zone</span></div>
          <label>
            小说详情页或书籍论坛页 URL
            <input value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="https://www.esjzone.cc/detail/123.html" required />
          </label>
          <div className="row">
            <label className="check"><input type="checkbox" checked={includeImages} onChange={(event) => setIncludeImages(event.target.checked)} />下载正文插图</label>
            <label>
              更新方式
              <select value={refreshMode} onChange={(event) => setRefreshMode(event.target.value as RefreshMode)}>
                <option value="incremental">增量更新</option>
                <option value="full">全量重抓</option>
              </select>
            </label>
          </div>
          <button disabled={busy}>{busy ? "正在创建…" : "开始下载"}</button>
          <p className="hint">首页和单章页不能创建全本任务；无权限、站外和失败章节会保留占位并进入报告。</p>
        </form>

        {data?.settings && <SettingsPanel settings={data.settings} onSaved={refresh} onError={setError} />}
      </section>

      <section className="panel">
        <div className="section-title"><h2>下载任务</h2><span>{data?.jobs.length || 0}</span></div>
        <div className="stack">
          {data?.jobs.length ? data.jobs.map((job) => <JobCard key={job.id} job={job} onChanged={refresh} onError={setError} />) : <Empty text="还没有任务" />}
        </div>
      </section>

      <section className="panel">
        <div className="section-title"><h2>本地书库</h2><span>{data?.library.length || 0}</span></div>
        <div className="library-grid">
          {data?.library.length ? data.library.map((item) => (
            <article className="book" key={item.bookKey}>
              <h3>{item.title}</h3>
              <p>{item.author}</p>
              <div className="metrics"><span>{item.successfulCount}/{item.chapterCount} 章</span><span className={item.issueCount ? "warn" : "ok"}>{item.issueCount ? `${item.issueCount} 个缺口` : "完整"}</span></div>
              <button className="secondary" onClick={() => void run(() => api(`/api/library/${encodeURIComponent(item.bookKey)}/export`, { method: "POST" }), setError)}>重新导出</button>
            </article>
          )) : <Empty text="完成首个任务后会出现在这里" />}
        </div>
      </section>
    </main>
  );
}

function SettingsPanel({ settings, onSaved, onError }: { settings: AppSettings; onSaved: () => Promise<void>; onError: (message: string) => void }) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  useEffect(() => setDraft(settings), [settings]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      await api("/api/settings", { method: "PUT", body: JSON.stringify(draft) });
      await onSaved();
    } catch (saveError) {
      onError(saveError instanceof Error ? saveError.message : String(saveError));
    }
  };

  return (
    <form className="panel" onSubmit={save}>
      <div className="section-title"><h2>网络与运行设置</h2><span>任务空闲时可改</span></div>
      <div className="row">
        <label>并发数<input type="number" min={1} max={5} value={draft.concurrency} onChange={(event) => setDraft({ ...draft, concurrency: Number(event.target.value) })} /></label>
        <label>浏览器<select value={draft.browserChannel} onChange={(event) => setDraft({ ...draft, browserChannel: event.target.value as AppSettings["browserChannel"] })}><option value="auto">自动</option><option value="chrome">Chrome</option><option value="msedge">Edge</option><option value="chromium">Chromium</option></select></label>
      </div>
      <label>输出目录<input value={draft.outputDir} onChange={(event) => setDraft({ ...draft, outputDir: event.target.value })} /></label>
      <label>浏览器可执行文件（可留空）<input value={draft.browserExecutablePath} onChange={(event) => setDraft({ ...draft, browserExecutablePath: event.target.value })} /></label>
      <label>代理模式<select value={draft.proxy.mode} onChange={(event) => setDraft({ ...draft, proxy: { ...draft.proxy, mode: event.target.value as "system" | "custom" } })}><option value="system">系统网络 / VPN / TUN</option><option value="custom">手动 HTTP / SOCKS5</option></select></label>
      {draft.proxy.mode === "custom" && <>
        <label>代理地址<input value={draft.proxy.server} onChange={(event) => setDraft({ ...draft, proxy: { ...draft.proxy, server: event.target.value } })} placeholder="socks5://127.0.0.1:7890" /></label>
        <div className="row"><label>用户名<input value={draft.proxy.username} onChange={(event) => setDraft({ ...draft, proxy: { ...draft.proxy, username: event.target.value } })} /></label><label>密码（不落盘）<input type="password" value={draft.proxy.password || ""} onChange={(event) => setDraft({ ...draft, proxy: { ...draft.proxy, password: event.target.value } })} /></label></div>
        <label>绕过列表<input value={draft.proxy.bypass} onChange={(event) => setDraft({ ...draft, proxy: { ...draft.proxy, bypass: event.target.value } })} placeholder="localhost,127.0.0.1" /></label>
      </>}
      <button className="secondary">保存设置并重启专用浏览器</button>
    </form>
  );
}

function JobCard({ job, onChanged, onError }: { job: DownloadJob; onChanged: () => Promise<void>; onError: (message: string) => void }) {
  const progress = job.totalChapters ? Math.round((job.completedChapters / job.totalChapters) * 100) : 0;
  const action = async (name: "pause" | "resume" | "cancel" | "retry" | "export") => {
    try {
      await api(`/api/jobs/${job.id}/action`, { method: "POST", body: JSON.stringify({ action: name }) });
      await onChanged();
    } catch (actionError) {
      onError(actionError instanceof Error ? actionError.message : String(actionError));
    }
  };
  const active = ["queued", "discovering", "running"].includes(job.state);
  return <article className="job">
    <div className="job-head"><div><h3>{job.bookTitle || job.sourceUrl}</h3><p>{job.message}</p></div><span className={`badge ${job.state}`}>{stateLabels[job.state]}</span></div>
    <div className="progress"><span style={{ width: `${progress}%` }} /></div>
    <div className="metrics"><span>{job.successfulChapters} 成功 / {job.totalChapters || "?"} 章</span><span>{job.issueCount} 个缺口</span><span>{progress}%</span></div>
    {job.error && <pre>{job.error}</pre>}
    {job.exportResult && <p className="path">输出：{job.exportResult.outputDir}</p>}
    <div className="actions">
      {active && <button className="secondary" onClick={() => void action("pause")}>暂停</button>}
      {["paused", "waiting_for_login"].includes(job.state) && <button onClick={() => void action("resume")}>继续</button>}
      {["failed", "completed_incomplete", "cancelled"].includes(job.state) && <button onClick={() => void action("retry")}>重试缺口</button>}
      {job.bookKey && <button className="secondary" onClick={() => void action("export")}>重新导出</button>}
      {active && <button className="ghost danger-text" onClick={() => void action("cancel")}>取消</button>}
    </div>
  </article>;
}

function Empty({ text }: { text: string }) {
  return <p className="empty">{text}</p>;
}

async function run(operation: () => Promise<unknown>, onError: (message: string) => void) {
  try {
    await operation();
  } catch (error) {
    onError(error instanceof Error ? error.message : String(error));
  }
}
