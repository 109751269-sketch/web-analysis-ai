# 小红书 xiaohongshu.com

> 状态：已沉淀（2026-11-10 实测）
> 需登录：是
> 连接方式：持久化 profile `F:\despseekharness\crawler\cdp-profile`

---

## 连接方式

```js
const { launchHeaded } = require('lib/headed.js');
const { ctx } = await launchHeaded(chromium, { profile: 'F:/despseekharness/crawler/cdp-profile' });
```

**必须用 `launchHeaded`（有头）**，不要用 `headless:true`。

---

## 关键接口

| 用途 | 端点 | 备注 |
|---|---|---|
| 搜索 | `POST https://so.xiaohongshu.com/api/sns/web/v2/search/notes` | 响应 `data.items[]` |
| 笔记详情 | `GET https://www.xiaohongshu.com/api/sns/web/v1/feed` | 拦截响应拿正文 |
| 搜索筛选 | `GET edith.xiaohongshu.com/api/sns/web/v1/search/filter` | 可用 |
| 搜索建议 | `GET edith.xiaohongshu.com/api/sns/web/v1/search/recommend` | 可用，风控时仍返回 |

**`xsec_token` 是硬要求**：笔记链接必须带 `xsec_token`，否则 404。token 只能从搜索 API 响应里拿，拼在 `https://www.xiaohongshu.com/explore/<id>?xsec_token=<token>`。

---

## 两阶段策略（默认做法）

小红书的**列表扫描**和**详情抓取**风控成本差 10 倍以上。必须分两阶段。

### 阶段 1：列表扫描（便宜，可广撒网）

搜索 API 一次返回 20 条笔记的标题 + 摘要 + 互动数 + `xsec_token`。**不碰详情页**。

- 成本：1 次搜索 = 1 个请求，间隔 10s
- 200 个关键词 ≈ 33 分钟，但完全不触发风控
- 产出：标题、作者、点赞/收藏数、发布时间、`noteId` + `xsec_token`

搜索阶段能回答的问题：**哪些话题有人在讨论、讨论量多少、标题里出现什么关键词**。

### 阶段 2：按需详情（贵，精准打）

只有列表里**标题命中目标**的才去抓详情（正文 + 评论）。

- 成本：1 篇详情 = 1 个请求
- **2026-11-14 机制复核（推翻「单日上限」结论）**：两次失败实验分别是 47 篇 @2.5s（11-10）与 47 篇 @9s + 每 18 篇停 60s（11-14），**都在第 48 篇触发 461**。速率差 3.6 倍、加了分批，触发点完全相同 → 风控按「机器特征详情页请求次数」给会话扣分，**不按时间/速率**。单纯调慢、等待、设单日上限都无效
- **真正的扣分项**：`page.goto(深链)` 无站内 Referer、无点击轨迹、固定停留/滚动/间隔、自动化设备指纹。真人从信息流点击进详情不扣这类分，所以手动刷几百篇没事
- **解法**：列表页 → 站内导航进详情 → `goBack()` 回列表；全随机节奏（间隔 4–25s + 10% 长停、停留 3–8s、随机滚动/鼠标）；优先 CDP 挂用户真实 Chrome；连续 3 篇正文为空即暂停 5 分钟，461/captcha 立即熔断。详见工作区 `小红书461风控机制分析_2026-11-14.md` 与 `crawler/xhs_human_crawl.js`
- 解封后 18 篇 @9s 全程无风控 → 说明**扣分清零后同样速率安全**，进一步否定「速率是根因」
- **2026-11-14 实测（`xhs_human_crawl.js`）**：站内导航 + 随机节奏跑出 **54 篇干净、第 55 篇 461**（旧方式 47/48）。阈值只从 47 提到 54，**未实现无限抓取** → 行为改造只降低单次扣分、没有归零；最可能剩下的关键变量是 Playwright profile 的设备指纹，需 CDP 挂用户真实 Chrome 验证。**生产上按每片 ≤45 篇 + 片间长停/换会话 + 跨会话 `--resume` 累积**，不要一次冲量

### 分诊规则（列表 → 详情）

```
标题含目标关键词（如「携程」「加班」「裁员」）→ 抓详情
标题是泛泛吐槽但互动数很高（≥1000赞）      → 抓详情（代表性）
标题与目标无关                              → 跳过
```

### 为什么必须这样

本项目的实际教训：昨天 1,995 条搜索列表 → 只抓了 48 篇详情（2.4% 覆盖），但已经触发过一次 461。如果按「全量抓详情」的思路，1,995 篇 @9s = 5 小时，且中途必然被封。

**两阶段把「覆盖广度」和「风控风险」解耦了**：宽的是搜索，深的是详情。

### 实现

```bash
# 阶段 1：列表（可跑大量关键词）
node xhs_api.js search "携程 加班" "携程 工作体验" "携程 裁员"

# 阶段 2：详情（只抓 hit 的）
node xhs_api.js detail output/xhs/s_携程_加班.json 30
```

---

## 风控信号（出现即停止）

| 信号 | 表现 | 含义 |
|---|---|---|
| **HTTP 461** | 搜索 API 返回 461，body 是 `{"code":0,"success":true,"data":{},"msg":""}` | 机器流量判定，最明确的拦截 |
| **验证码跳转** | URL 变 `/website-login/captcha?verifyType=124&verifyBiz=461` | 需本人用小红书 APP 扫码 |
| **`code 40006`** | `redcaptcha/v2/qr/init` 返回「请求太频繁，请一分钟后再试」 | 风控计数已超阈值 |
| **空结果** | `section.note-item` 数量为 0，但页面不报错、不跳登录 | 已被静默拦截 |
| **正文为空 + `page.url()` 已变** | URL 从 `/explore/<id>?xsec_token=…` 变成 `/explore` | **不是风控**，是自己的脚本点到了跳转按钮 → 见坑 7 |

**注意**：461 不是 401/403。cookie 可能完全有效（`web_session`/`id_token`/`a1` 都未过期），但账号已被标记。

**判据优先级（2026-11-26 修正，务必按顺序查）**：
1. `page.url()` 还在 `/explore/<id>`？不在 → **选择器 bug**，不是风控
2. URL 含 `website-login/captcha` 或响应 461 → 真风控
3. URL 正常、`#detail-desc` 为 0 且有评论 → 纯图片/视频笔记，本来就没正文，**不算失败**

---

## 节流参数（必守）

**风控等级：高**（headless 直接封、高频请求账号级标记、解封需人工扫码）

| 动作 | 间隔 | 依据 |
|---|---|---|
| 搜索 | ≥ 10000ms | agent-reach 基线：同平台两次搜索 ≥10 秒 |
| 详情页 | **6000–10000ms（随机）** | 2026-11-26 实测 35 篇全绿、81 次请求 0 个 461；旧参数 2.5 秒 → 47 篇即被封 |
| 单任务上限 | **≤ 45 篇/片**，片间长停 | 见坑 2 与 EXPERIENCE §40.0（54 篇干净、第 55 篇 461）。**上限来自请求特征累积，不来自速率** |

**并发**：同平台 ≤2，全平台 ≤4。

---

## 已知坑

### 坑 1：headless 直接触发风控（2026-11-09/10 实测）

- **现象**：`headless:true` 时，连首页 `/explore` 都 302 到验证码页。
- **根因**：headless Chrome 缺 GPU 渲染、`navigator.webdriver` 为 true、窗口尺寸异常，设备指纹判定为自动化。`--disable-blink-features=AutomationControlled` 只能掩盖一部分。
- **修法**：用 `headless:false`。实测同样 profile 有头模式首页正常加载（bodyLen 1820，无验证码）。

### 坑 2：高频详情请求 → 账号级风控（2026-11-09 实测）

- **现象**：连续抓 47 篇详情（每篇 sleep 仅 2.5 秒，共 43 分钟），第 48 篇起全部跳验证码。搜索接口仍可用，但详情全废。
- **根因**：风控基于账号+设备+IP 的历史行为累积，不是单次请求判定。
- **修法（2026-11-14 更正）**：~~详情间隔提到 9-10 秒~~ 只能延缓、不能避免（见上节两次第 48 篇对照）。**必须改请求特征**（站内导航 + 随机节奏 + 真实设备）；检测到 461 或验证码页立即停止，**不重试**。
- **代价**：该 profile 被标记后仍需扫码解封；**改参数无法解封**。

### 坑 3：详情页正文选择器几乎全失效（2026-11-09 实测）——**已作废（2026-11-26）**

- **现象**：47 篇里 33 篇正文为空。试过 `#detail-desc` / `.note-content` / `[class*=note-text]` / `.desc` / `.note-desc`，全部 `null`。
- **原判断**：正文走 canvas/virtual 渲染，或只在 API 响应里 → 改为拦截 `api/sns/web/v1/feed` 取 `note_card.desc`。
- **2026-11-26 复核结论：原判断错误，本条作废。**
  - `#detail-desc` 实测**可靠**，35 篇里 34 篇正常取到（51–938 字）。
  - `api/sns/web/v1/feed` 实测常返回 **61 字节空壳**（`{"code":0,"msg":"成功"}`），拿不到正文。
  - 当次 33 篇为空，真因是 **① headless 撞风控 + ② 坑 7 的选择器误点跳转**，不是选择器失效。
  - **正确做法**：`waitUntil:'commit'` 后固定等 **4.2–5s**，再读 `#detail-desc`；不要过早读，也不要依赖 API。

### 坑 4：搜索结果 hash 只匹配标题关键词

- **现象**：搜「携程金融」得 145 条，但标题真正含金融词的只有 61 条，其余是「携程 + 泛职场」内容。
- **修法**：搜索结果必须按标题二次过滤，不能直接当精准样本。

---

### 坑 7：正文为空最常见的真因——自己的「展开评论」点到了「去首页」（2026-11-26 定位，推翻当日的「软限流」误判）

这是本项目最隐蔽的一个自伤型 bug：**脚本自己把页面点走了，然后被我误判成平台软限流。**

- **现象**：连续抓 32 篇，只有 10 篇有正文，且呈 **「隔一篇成功一篇」** 的交替规律；第 6 篇后 100% 空。当时（同一份报告里）误判为「小红书软限流，不报 461 但返回空」。
- **根因**：展开评论用的小选择器

  ```js
  // 错误写法：全页扫，靠文本正则匹配
  [...document.querySelectorAll('span,div,a')].filter(e =>
    (e.innerText||'').trim().length <= 24 &&
    /展开|更多|查看全部|全文/.test(e.innerText) &&
    e.children.length === 0)
  ```

  误匹配了详情页底部的 **`去首页，发现更多笔记`**（11 个字、无子元素、含「更多」）。一点就 `location` 变 `/explore`，React 把详情 DOM 整体卸载，`#detail-desc` 归零。

- **逐动作轨迹（决定性证据）**：

  ```
  baseline  url=/explore/6ad23bb9...?xsec_token=...  desc=511  评论=20
  A1:click[SPAN:更多, DIV:展开 1 条回复, SPAN:去首页，发现更多笔记]
            url=/explore                             desc=0    评论=0   ← 跳走
  ```

- **为什么是「隔一篇成功一篇」**：有的笔记在点到危险按钮之前就把正文读完了（成功），有的先点到了跳转按钮（空）。**交替失败 = 本地脚本状态问题；连续失败才可能是平台限流。** 这条启发式比任何参数都重要。
- **影响面**：旧脚本 32 篇 → 10 有效（31%）。修复后同一天连抓 **35 篇 → 34 篇拿到正文（97%）**，唯一「空」的一篇是纯图笔记（评论仍拿到 15 条）。平均 4.5s/篇，零跳转。
- **同日旁证**：本次会话累计发出 **81 次详情请求，0 次 461、0 次验证码**。说明「软限流」这个假设从头到尾不成立。

---

## 详情页 DOM 安全操作规约（2026-11-26 起强制，违反即产生假失败）

### 三条铁律

1. **点击必须限定在评论容器内**，禁止全页 `document.querySelectorAll('span,div,a')` 后直接点。
2. **危险文本黑名单**：`去首页|发现更多|更多笔记|更多内容|下载|登录|打开APP|广告|相关推荐`。命中即跳过。
3. **每步后校验 URL 仍含 noteId**，不满足就中止当前篇、用已拿到的基线数据落盘，不要继续在错误页面上读 DOM。

### 可直接复用的实现

```js
const DENY  = /去首页|发现更多|更多笔记|更多内容|下载|登录|打开APP|广告|相关推荐/;
const ALLOW = /展开|查看更多回复|全文/;

// 展开评论：只在评论容器内点，双重过滤
await page.evaluate((allowSrc, denySrc) => {
  const allow = new RegExp(allowSrc), deny = new RegExp(denySrc);
  document.querySelectorAll('.comment-item, .parent-comment, [class*="comments-container"]')
    .forEach(box => {
      [...box.querySelectorAll('span,div,a,button')].forEach(e => {
        if (e.children.length) return;
        const s = (e.innerText || '').trim();
        if (!s || s.length > 20) return;
        if (deny.test(s)) return;      // 先排除
        if (!allow.test(s)) return;    // 再白名单
        try { e.click(); } catch (x) {}
      });
    });
}, ALLOW.source, DENY.source);

// 安全滚动：优先滚评论容器，不滚整页
await page.evaluate((denySrc) => {
  const deny = new RegExp(denySrc);
  const danger = [...document.querySelectorAll('span,div,a')]
    .some(e => e.children.length === 0 && deny.test((e.innerText || '').trim()));
  if (danger) return { scrolled: false, reason: 'danger-button-present' };
  const box = document.querySelector('.comments-container, [class*="comments-container"], .note-scroller');
  if (box) { box.scrollTop = box.scrollHeight; return { scrolled: true, reason: 'container' }; }
  window.scrollBy(0, 700);
  return { scrolled: true, reason: 'window' };
}, DENY.source);

// URL 守卫：每轮操作后
const st = await page.evaluate(() => location.pathname + location.search);
if (!st.includes(noteId)) { /* 跳走了，停手，用基线数据 */ }
```

### 读取选择器（按可靠性排序）

| 目标 | 选择器 | 备注 |
|---|---|---|
| 正文 | `#detail-desc` | 可靠，实测 97% 命中 |
| 标题 | `#detail-title` | 可靠 |
| 评论 | `.comment-item` / `.parent-comment` | 可靠 |
| ❌ 禁用 | `[class*="content"]`、`[class*="desc"]`、`.note-content` | 会读到侧栏/推荐区，产生脏数据 |

### 不需要的东西

- **不需要**拦截 `api/sns/web/v1/feed` 取正文。实测该接口返回的常是 61 字节空壳（`{"code":0,"msg":"成功"}`），正文在 DOM 里。**坑 3 的「不要靠 DOM 取正文」结论已作废。**
- **不需要**列表页→点击→`goBack()` 的重型导航。本轮 35 篇全程 `page.goto(深链)`，间隔 6–10s，零 461。

---

## 内容性质区分（做口碑分析时必须）

小红书搜公司名，结果混着两类完全不同的内容：

| 类型 | 特征词 | 用途 |
|---|---|---|
| **员工职场类** | 离职、面经、offer、在职、试用期、转正、薪资爆料 | 口碑证据 |
| **用户投诉类** | 高利贷、催收、分期、服务费、利率、退款、征信 | 业务风险证据 |

**不能混为一谈**。做「这家公司值不值得去」时，用户投诉是间接信号（业务合规风险 → 岗位稳定性），要在报告里单独标注来源类型。

---

## 实测数据参考

### 2026-11-26（安全规约落地后，可作为生产基线）

| 项 | 值 |
|---|---|
| 关键词搜索 | 8 组（兴趣岛 工作/员工/加班/离职/面试/待遇/骗老人/千聊），去重 **344 篇** |
| 详情抓取（旧脚本，有坑 7） | 32 篇 → **10 篇有正文（31%）**，交替失败 |
| 详情抓取（修复后） | **35 篇 → 34 篇有正文（97%）**，1 篇纯图（评论仍拿到 15 条） |
| 累计详情请求 | **81 次，0 个 461、0 次验证码** |
| 单篇耗时 | **约 4.5s**（`waitUntil:'commit'` + 等 4.2s + 6 轮安全展开） |
| 间隔 | 6000–10000ms 随机 |
| 评论产出 | 472 条（10 篇旧 + 25 篇新） |

**同批次的关键对照**：同一批笔记、同一 profile、同一时间窗，唯一变量是「展开评论的选择器」——
旧选择器 31%，新选择器 97%。**证明了差异 100% 来自脚本，不是平台。**

### 2026-11-09 / 11-10

| 项 | 值 |
|---|---|
| 7 个金融线关键词搜索 | 1065 条，去重后 812 条 |
| 标题精确命中金融线 | 61 条 |
| 最终抓到详情 | **61 篇，32 篇有正文，146 条评论** |
| 员工职场类 | 12 篇，**正文覆盖 12/12** |
| 用户投诉类 | 约 45 篇 |

---

## 解封流程（风控后恢复访问）

已被标记的 profile 无法靠改参数恢复，必须人工扫码：

```js
const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  args: ['--window-size=1200,850', '--window-position=300,100'],
  viewport: { width: 1200, height: 850 }, locale: 'zh-CN',
});
const page = ctx.pages()[0] || await ctx.newPage();
await page.goto('https://www.xiaohongshu.com/explore');  // 会被 302 到 captcha
// 等用户扫码，轮询 page.url() 是否离开 /website-login/captcha
```

**关键**：解封期间不要关闭窗口、不要并发请求。扫码通过后 `page.url()` 变回 `/explore`，即可恢复采集。

**实测**：解封后立刻验证搜索 API 返回 200、抓到 20 条；随后连续补抓 18 篇（间隔 9 秒）全程无风控。

---

## 坑 5：解封进程未退出时无法重开 profile（2026-11-10）

- **现象**：扫码窗口还开着时跑采集，报 `browserType.launchPersistentContext: Target page, context or browser has been closed` 或导航 60 秒超时到 `about:blank`。
- **根因**：Playwright 的 persistent context 对同一 profile 目录是**独占**的，第二个进程打不开。
- **修法**：先确认旧进程退出（`Get-Process chrome` 确认只剩主浏览器），再启动新采集。

---

## 坑 6：正文为空 ≠ 抓取失败（2026-11-10，2026-11-26 补充）

- **现象**：首轮 47 篇里 33 篇正文为空。
- **真因**：其中大部分是**首轮就撞上风控**（headless + 高频），页面其实是验证码页，自然抓不到正文。
- **验证**：解封后重抓同样的笔记，14 篇全部拿到正文（37-865 字不等）。
- **结论**：**正文为空先怀疑风控，不要怀疑选择器**。检查 `page.url()` 是否含 `website-login/captcha`。
- **2026-11-26 补充**：这条只对了一半。正文为空有**两个**高频真因，必须先分辨：
  - `url` 含 captcha / 响应 461 → 真风控
  - `url` 变成 `/explore`（丢了 id）→ **自己点跑了页面**，见坑 7
  - `url` 正常但 `#detail-desc` 为 0、评论有值 → 纯图片/视频笔记，正常现象
  **判据一行代码：`page.url().includes(noteId)`。** 不含就是脚本问题。

---

## 生产参数（2026-11-26 更新）

| 参数 | 值 | 说明 |
|---|---|---|
| `headless` | `false` | 必须 |
| 详情间隔 | **6–10s 随机** | 2026-11-26 实测 35 篇全绿；长任务可拉到 4–25s + 10% 概率插 60–120s 长停 |
| 搜索间隔 | 10000ms | — |
| 导航方式 | **`goto(深链)` 可用** | 2026-11-26 实测 35 篇 97%，未触发 461。旧结论「禁止 goto 深链」已放宽；`列表页→点击→goBack` 仍更接近真人，作为落 461 后的备用方案 |
| 正文等待 | `waitUntil:'commit'` + 等 **4.2–5s** | 再读 `#detail-desc`；低于 4s 会读到空 |
| 展开评论 | **容器限定 + 文本黑名单** | 见「详情页 DOM 安全操作规约」，违反必产生假失败 |
| 分片 | 45 篇/片，片间长停 | 逐篇落盘、跨会话 `--resume` |
| ~~单日累计上限~~ | ~~≤36 篇~~ **已废弃** | 该结论被两次「第 48 篇」对照推翻，不是平台配额 |
| 窗口位置 | `300,100` 或默认 `700,200` | 屏幕内，置底 |

---

## 坑 8：时间字段只覆盖 DOM 渲染的卡片（2026-11-27 实测，做新鲜度过滤必看）

**现象**：搜索 API 一次返回 84 条，但页面 DOM 里只有约 27–30 个 `.note-item` 卡片。
`DIV.time` 挂在 `DIV.name-time-wrapper` 里（再上 `A.author` → `DIV.card-bottom-wrapper` → `DIV.footer` → `SECTION.note-item`），
所以**只有渲染出来的卡片才有时间文案**，其余 50+ 条拿不到时间。

**错误写法（会静默失效）**：`filterFresh` 保留 `ageDays == null` 的帖子 →
「近 7 天」里混进 30 篇无时间的帖子，过滤等于没做。

**正确写法**：
1. 从 `.time` **向上**找包含笔记链接的祖先（`SECTION.note-item`），取 id 与时间——不要从链接向下找 `.time`（网格布局会命中兄弟节点或取空）；
2. 未命中的按**位置兜底**（API 与 DOM 同为展示顺序），并打 `timeFrom='position'` 标记；
3. 新鲜度过滤默认**严格**：解析不出时间的丢弃，并回报丢弃数；需要宽松时显式传 `--xhs-fresh-keep-null`。

实测（关键词「金蝶 加班」）：84 条 → 有时间 53 条 → 近 7 天 37 / 近 30 天 52（含兜底补齐后）。

## 坑 9：搜索页滚动不续拉

反复滚只返回同一批约 30 条（`30 → 30 → 30`）。**扩量只能靠多关键词矩阵 + `note id` 去重**，
写 `for (i<20) scroll()` 是无效功。本 skill 已用 `collectNotes()` 实现，不要自己再写循环。
