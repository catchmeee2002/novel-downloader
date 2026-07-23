# Project Map

- `src/server/adapters/`：站点 URL、目录、正文和登录状态解析。站点差异必须留在适配器内。
- `src/server/core/`：浏览器会话、任务状态机、持久化、增量合并和导出。
- `src/web/`：只通过受令牌保护的本地 API 操作任务，不直接访问小说网站。
- `src/shared/types.ts`：前后端共享的稳定数据契约。
- `test/fixtures/`：离线页面样本；自动测试不得批量请求真实小说站。

# Design Principles

- 会话一致：登录浏览器与章节请求必须共享 Cookie、代理和浏览器 Profile。
- 完整性可见：不得静默跳过目录项；失败、站外或无权限章节必须进入占位和报告。
- 站点隔离：新增网站时实现 `SiteAdapter`，不要把选择器或域名判断写进任务核心。

# Commands

- `npm run typecheck`
- `npm run lint`
- `npm test`
- `npm run test:e2e`
- `npm run build`
- `npm start`

# Core Constraints

- 远端请求只能通过 `SiteSession` 发出，保证代理与登录态一致。
- 控制服务只监听 loopback，并验证 `x-app-token` 与 Origin。
- 不持久化代理密码，不在结构化日志或请求日志中记录 Cookie、Authorization 或控制台令牌；令牌只允许在启动终端一次性展示。
- 并发上限为 5；登录失效或验证码出现时暂停并交回用户处理，不实现自动绕过。
- 修改外部行为或架构文档前先读取全局 `doc-policy.md`；API 字段定义以 TypeScript 类型为准，不复制进文档。
