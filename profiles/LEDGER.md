# 登录态台账（单一真源）

> **规则：开工前先读本表，不要临场猜 profile。**
> 判断登录活没活，只看 `access_token`，不要看 `seid` / `session`（它们是 24h 级的干扰项）。
> 30 秒判别法见 `EXPERIENCE.md` §57.4。

## 表 1 · 各站登录态落点

| 站点 | 登录态真源 | 载体类型 | 最后验证 | 状态 | 备注 |
|---|---|---|---|---|---|
| 脉脉 maimai.cn | `profiles/maimai.cn` | 浏览器 profile（首选） | 2026-11-27 | ✅ 有效 | `access_token` 有效至 2026-12-26；**不能用 `profiles/unified`，那里没有登录态** |
| 小红书 xiaohongshu.com | `cookies/xiaohongshu.json` | cookie 文件（需注入） | 2026-11-27 | ✅ 有效 | CDP 模式下须先 `ctx.addCookies()` 注入，否则搜索区空白 |
| 牛客 nowcoder.com | 无需登录 | — | 2026-11-27 | ✅ | 公开 JSON API |
| X / twitter.com | `profiles/x.com` | 浏览器 profile | 2026-11-20 | 未复验 | — |

## 表 2 · profile 目录实况（2026-11-27 清理后）

**规则：只保留有登录态的那一份，多余的一律移到 `profiles/_archive/`（不删，可回滚）。**

| 目录 | 用途 | 有无登录态 | 状态 |
|---|---|---|---|
| `profiles/maimai.cn` | 脉脉专用（**唯一真源**） | ✅ 有效至 2026-12-26 | 保留 |
| `profiles/x.com` | X 专用 | 有（未复验） | 保留 |
| `profiles/_archive/unified` | 曾规划的"统一 profile" | ❌ 空壳 | 已归档 |
| `profiles/_archive/unified2` / `uni9223` / `uni9224` | 历史实验残留 | 未知 | 已归档 |

> 归档目录 **不要** 用来抓数。`--doctor` 会检查 `profiles/` 下是否有未登记的目录并告警。
> 需要彻底删除以腾空间时：`rm -rf profiles/_archive`（约 1.6 GB）。

## 表 3 · 端口约定

| 端口 | 用途 |
|---|---|
| 9222 | 默认 CDP 端口（`--cdp` 缺省值） |
| 9223 | 第二实例（如脉脉用 maimai.cn profile、X 用 x.com profile 并存时） |

启动一律用 `tools/start-crawl-chrome.cmd`，参数固定，不要手拼。
