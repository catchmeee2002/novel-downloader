# Novel Downloader

本地运行的小说逐章下载工具。当前首个站点适配器支持 ESJ Zone，可在 Windows 10/11 与 macOS 上使用专用浏览器手动登录，并导出 EPUB 3、TXT 和完整性报告。

## 使用

前置条件：Node.js 22+，以及 Chrome、Edge 或 Playwright Chromium。访问 ESJ 所需的 VPN/TUN 或代理由用户自行准备。

Windows：在 PowerShell 中运行 `./start.ps1`。如果执行策略阻止脚本，可运行 `powershell -ExecutionPolicy Bypass -File .\start.ps1`。macOS：运行 `./start.command`。首次启动会安装依赖、构建控制台并自动打开本地页面。

也可以手动运行：

```bash
npm ci
npm run build
npm start
```

启动后：

1. 在“网络与运行设置”中选择系统网络，或填写 HTTP/SOCKS5 代理；代理密码只在当前进程内保存。
2. 点击“打开 ESJ 登录窗口”，在专用浏览器中自行完成登录、验证码或二次验证。
3. 粘贴 `/detail/{id}.html` 或书籍论坛目录页 URL。首页和单章 URL 不能创建全本任务。
4. 选择增量更新或全量重抓；正文插图默认关闭。
5. 完成后在系统 Downloads 下的 `NovelDownloader` 目录读取 EPUB、TXT 和 `integrity-report.json`。

如果系统没有可用浏览器，可执行：

```bash
npx playwright install chromium
```

## 行为边界

- 只读取用户当前会话正常可访问的内容，不绕过付费墙、权限、验证码或 DRM。
- ESJ 站外章节不会继续抓取，会在对应位置生成缺章占位并写入完整性报告。
- 章节按规范化 URL 缓存。增量更新只抓新增、失败或图片不完整的章节；目录删除的旧章节保留在本地存档，但不进入最新导出。
- 并发默认为 2，可配置为 1–5；遇到限流会退避重试。
- 本地服务仅绑定 `127.0.0.1`，所有 API 请求都需要启动时生成的控制台令牌。

## 数据位置

- Windows：`%LOCALAPPDATA%\NovelDownloader`
- macOS：`~/Library/Application Support/NovelDownloader`
- Linux：`$XDG_DATA_HOME/novel-downloader` 或 `~/.local/share/novel-downloader`

账号密码不由应用读取或保存；登录 Cookie 由专用 Chromium Profile 管理。

## 开发验证

```bash
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run build
```
