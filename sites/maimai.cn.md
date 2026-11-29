# 脉脉 maimai.cn

> 状态：已沉淀（多轮实测，最新 2026-11-10）
> 需登录：是
> 连接方式：持久化 profile `profiles/maimai.cn`（skill 目录内）

---

## 连接方式

```js
const ctx = await chromium.launchPersistentContext(SKILL + '/profiles/maimai.cn', {
  headless: false,                       // 必须
  args: ['--disable-blink-features=AutomationControlled'],
  viewport: { width: 1440, height: 950 }, locale: 'zh-CN',
});
```

或统一走 `lib/headed.js` 的 `launchHeaded()`（有头 + 置底）。

**登录态有效性已验证**：cookie（`web_session`/`cms`/`seid` 等 35 条）到 2027-09 过期，实测话题页可正常读取内容。

---

## 关键事实

### 页面已改版为 Next.js RSC

2026-11 起，脉脉社区走 React Server Components，数据以 `N:{...}` 行流式下发，DOM 里**没有** `a[href*=topic-detail]` 这类链接。

- 列表页 RSC 含 `listDefault[]` — 帖子（`id`/`egid`/`copy_text`/`author_info`/`cmts`）
- 详情页 RSC 含 `comments.lst[]` — 评论（`rt`/`copy_text`/`u.name`/`u.compos`/`time_str`/`likes`）

**必须用 `maimai_rsc_collect.js` 的方案**：挂 `page.on('response')` 收集所有非静态资源响应体，再用 `extractObjects` 按锚点 `{"author_info":` 提取 JSON 对象。不要试图从 DOM 取。

### 已确认的话题页 ID

| 话题 | URL |
|---|---|
| 公司印象大爆料 | `https://maimai.cn/community/topic-detail/12dLH8oC3/crtime` |
| 我来爆个料 | `https://maimai.cn/community/topic-detail/SxAXPZZ2/crtime` |
| 职级薪资大揭秘 | `https://maimai.cn/community/topic-detail/JFvwxmvD/crtime` |
| 爆料各司工时强度 | `https://maimai.cn/community/topic-detail/zfe4YoeG/crtime` |
| 职言 | `https://maimai.cn/community/home/gossip` |
| 推荐 | `https://maimai.cn/community/home/recommended` |

### RSC 编码是 cp1252 mojibake

中文会变成 `æœå‹` 这类乱码。用 `enc_fix.js` 的 `fixMojibake()` 修。已验证 3/3 PASS。

---

## 风控规则

| 行为 | 限制 | 后果 |
|---|---|---|
| **搜索** | ≤1 次/30 分钟，≤4 次/24 小时 | 超了**静默返回空白**，不报错 |
| 话题页滚动 | 无硬限制 | 可长滚（实测 45 轮无异常） |
| 详情页评论 | 串行 + 拟人节奏 | 每篇约 5-40 秒 |

**默认走话题页/频道页，不要用搜索。** 搜索是最容易触发风控的入口。

**信号**：页面跳 `/login` 或 `/passport` 即登录失效；搜索返回空但登录态正常 = 搜索被限流。

---

## 已知坑

### 坑 1：RSC listener 必须先挂再 goto

- **现象**：首屏数据全漏，只能抓到滚动后的。
- **根因**：RSC 响应在 `goto` 期间就发出了，listener 挂晚了收不到。
- **修法**：先 `page.on('response', handler)`，再 `page.goto()`。

### 坑 2：playbook 的 `headless:false` 曾是死配置（已修）

- **现象**：maimai playbook 里写了 `antiBot.headless:false`，但实际没生效。
- **根因**：`crawl.js` 里 `headless` 恒为布尔、`verifyWaitTimeout` 恒为 600000、`login.successIndicators` 恒为 `[]`，导致 `playbook.js` 的三个注入条件恒为假。
- **状态**：`crawl.js:71-79` 已修（有注释说明）。

### 坑 3：公司主页/公司库没有公开入口（2026-11-10 实测）

- **现象**：`/company/search`、`/web/company/search`、`/company/detail`、`/web/search` 全部 404。
- **根因**：脉脉没有公开的公司主页路径，公司信息只在帖子正文里。
- **影响**：想抓某条业务线（如「携程金融」）的口碑，只能靠**关键词过滤全量话题数据**，不能定向抓公司页。
- **结论**：金融线这类细分线，脉脉命中率天然极低（44936 条里只有 5-8 条）。

### 坑 4：feed 可见上限 ≈ 1 万条

三个专题交叉验证：单话题能滚到的帖子量约 1 万上限，超过需换时间窗口或换排序（`/hot` vs `/crtime`）。

### 坑 5：话题页自报数 ≠ 实得数

如「公司印象大爆料 15122 条帖子」，实际能滚到的取决于页面加载和去重，报告中两个数都写。

### 坑 6：列表页正文被截断到 ~78 字，必须进详情；而搜索页卡片「点了不跳转」（2026-11-27 实测）

**症状 1 — 正文截断。** 搜索页 / 列表页的卡片正文只渲染前 ~78 字，末尾补 `...`。
典型受害者是「爆料各司工时强度」模板帖：截断点恰好落在 `⏰上班时间...` 之后，
**上班/下班时间双双丢失**，只剩「📍公司：金蝶 💼部门：技术部 ⏰上班时间...」。
→ 想在列表层直接拿工时/年终奖字段是不可能的，**必须进详情页**。

**症状 2 — 卡片没有 href，也没有 role=button。**
搜索页卡片结构是 `LI.list-group-item.cursor-pointer`，`_link` 恒为空，
引擎 `clickCardAt` 的 `[role=button]` 兜底选择器在这种页面上**只能命中 2 个无关元素，点击后 URL 不变**，
日志表现为：`可点卡片 2 张｜进入详情 0 次｜点不动 2 次`，评论区直接 `linksExhausted` 收工。

**真实交互：点击会在新标签页打开详情。**
`li.click()` 后 `context.pages()` 数量 +1，新页 URL 形如
`https://maimai.cn/community/gossip-detail/<gid>?gid=...&egid=...`。

**正确写法（已验证可跑）**：

```js
const before = ctx.pages().length;
await li.click({ timeout: 6000 });
let detail = null;
for (let k = 0; k < 12; k++) {           // 轮询等新标签，别硬等 navigation
  await sleep(600);
  const ps = ctx.pages();
  if (ps.length > before) { detail = ps[ps.length - 1]; break; }
}
const raw = await detail.evaluate(() => document.body.innerText);
await detail.close();                     // 必须关，否则标签页堆积
```

**详情页 innerText 结构（按序切分即可）**：

```
返回 / 来自 <公司>同事圈… / <作者> / <日期>·<职位>·<工龄> / <话题名> / <正文>
/ 发布于 <地区> / 收藏 N / 你觉得这条帖子：… / 友善发言 / @AI小脉 / 发送 / 评论 / 默认
/ <评论作者> / <身份> / <评论正文> / <日期> / <地区> … / 加载中
```

- 正文段：`来自…\n` 之后 → `你觉得这条帖子` 之前
- 评论段：`友善发言` 之后 → `加载中` 之前，按「作者 / 身份 / 正文 / 日期(MM-DD 或 YYYY-MM-DD) / 地区」五元组循环
- 楼主回复以 `楼主：` 前缀出现在正文位置；`查看全部N条回复>` 是折叠占位，需点开才有

**代价与配额**：每篇约 2–3s（点击 + 等待 + 读取），30 篇 ≈ 90s；不占搜索配额（不重新搜索）。

---

## 采集脚本（工作区）

| 脚本 | 用途 |
|---|---|
| `maimai_rsc_collect.js list <url> <name> [max]` | 抓话题列表 |
| `maimai_rsc_collect.js comments <listJson> <name> [max]` | 抓评论 |
| `maimai_rsc_collect.js both <url> <name> [max] [kw]` | 列表 + 评论 |

**任务 JSON 走 `lib/crawl.js` 时**用 `tasks/inc_*.json`（`extract.fields` 里用 emoji 前缀正则，如 `📍公司：`、`⏰上班时间：`）。

---

## 实测数据参考（2026-11-09）

| 专题 | 条数 | 覆盖期 |
|---|---|---|
| 公司印象大爆料 | 11,522 | 2025-10 ~ 2026-11 |
| 职级薪资大揭秘 | 10,452 | — |
| 爆料各司工时强度 | 5,768 | — |
| 我来爆个料 | 14,556 | 2025-10 ~ 2026-11 |
| 职言帖 + 评论 | 41 帖 / 248 评论 | — |

---

## 节流参数与风控等级

**风控等级：中**（有搜索限流，但话题页滚动无硬限制）

| 动作 | 间隔 | 说明 |
|---|---|---|
| 话题页首屏 | 5000ms | 等 RSC 流下发 |
| 滚动轮次 | 1800ms | 实测 45 轮无异常 |
| 评论详情 | 3000ms | 串行 + 拟人节奏 |
| **搜索** | **≥30 分钟/次** | 最容易触发风控，默认不用 |

**策略**：话题页可以正常速度滚，搜索必须避免。

### 坑 10：点卡片会「开新标签页」，等 URL 变化永远等不到（2026-11-29 已落代码修复）

**症状**：日志 `可点卡片 N 张｜进入详情 0 次｜点不动 2 次`，`stoppedBy=linksExhausted`，
但人工点卡片**明明能打开详情**。

**根因**：脉脉搜索页/话题页的卡片点击是 `window.open` 开**新标签**，
`page.url()` 恒不变；而引擎原来的判定是「等当前页 URL 变成详情页」，所以必然超时判失败。

**修法（已实现，任务里加两行即可）**：

```jsonc
"extract": {
  "comments": {
    "enabled": true,
    "detailEntry": "click",
    "clickCardSelector": "li.list-group-item",  // 脉脉卡片就是这个选择器
    "clickOpensNewTab": true,                   // ← 关键
    "newTabWaitMs": 12000                       // 等新标签的上限
  }
}
```

引擎做的事：点击**前**记下 `context.pages().length` → 点击 → 轮询到标签数 +1 →
把新标签临时设为 `activePage` 抽取 → **只关这个标签**（不关浏览器）。

**实测对比（同一条搜索「金蝶」，maxPosts=4）**：

| | 修复前 | 修复后 |
|---|---|---|
| 进入详情 | **0 次** | **4 次** |
| 点不动 | 2 次（被判失败） | **0 次** |
| 抓到评论 | 0 条 | **89 条** |

**注意**：这个开关对「SPA 改 history 跳详情」的站（如小红书部分页面）不要开，
否则会等一个永远不出现的新标签。两类站的区别：点击后 `context.pages()` 是否 +1。
