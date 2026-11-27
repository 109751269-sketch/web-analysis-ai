# EXPERIENCE.md - 踩坑经验与成功模式（下次直接照做，避免重复试错）

> 本文件记录 Web Analysis AI 在真实站点（maimai / BOSS直聘 / X.com）实战中总结的经验。
> 新站点分析前先读本文件 + 查看 `playbooks/` 是否已有该站点攻略。

---

## 一、反爬与安全验证（最重要的坑）

> **2026-11-10 起：站点规则已迁到独立分册 `sites/<host>.md`**（按媒体分开，含节流参数、风控信号、已知坑）。
> 采集前先读分册；本节只保留跨站点通用结论与索引。

| 站点 | 行为 | 经验 |
|------|------|------|
| **xiaohongshu.com** | **headless 直接进验证码页**；搜索 API 高频请求返回 **HTTP 461**；详情页触发后跳 `/website-login/captcha` 要求 APP 扫码 | **必须 headless=false + 详情间隔 ≥9 秒 + 461 立即停**。完整规则见 [`sites/xiaohongshu.com.md`](sites/xiaohongshu.com.md) |
| maimai.cn | headless 会被退回登录页 | **必须 headless=false**（有头）；会话用 Cookie-Editor JSON 或 storageState。完整规则见 [`sites/maimai.cn.md`](sites/maimai.cn.md) |
| zhipin.com | 自动化浏览器被反复踢到 verify 安全验证页/首页，**风险会升级**（先能进职位页 → 后来连手动访问都被踢） | 风控按 IP+指纹累积升级；当前环境已被标记。对策：有头+人工验证（工具已支持等待）、或真实 Chrome（`channel:'chrome'`）、或换 IP/等待冷却；**降低访问频率** |
| x.com | 登录 Cookie 有效时较稳定；有反爬但较轻 | 有头模式 + `--disable-blink-features=AutomationControlled` + 伪装 `navigator.webdriver` 即可 |

**通用机制（已实现）**：
- `verifyWaitTimeout`（默认 10 分钟）：检测到 verify/security 页时暂停，日志提示「请在浏览器窗口完成验证」，**人工完成后自动继续**
- 导航后上下文销毁（验证跳转）→ 等待恢复后自动重试一次

## 二、页面结构套路（识别即用）

| 场景 | 现象 | 对策（已实现） |
|------|------|------|
| 虚拟滚动列表（X 时间线） | DOM 只保留视口附近 ~5 条，滚过的被移除，普通"滚动后提取"只能拿到几条 | `extract.incremental: true`：**每滚一轮提取一次**，跨轮去重，直到目标条数 |
| **X 排序菜单（2026-08-16 实测）** | 「正在关注」的排序菜单（热门/最近）打开方式 | **直接双击「正在关注」** 弹出菜单（菜单项「热门/最近」，role=menuitem），再点「最近」。**不要先单击再加双击**（3 次点击会让菜单开了又关）。旧方法 clickEdge（点 tab 右缘）已弃用 |
| **X 最新推文丢失（2026-08-16 实测）** | 最近排序下抓到的最早推文是"3小时"、没有"分钟/刚刚"级 | 根因：增量采集第一轮就 `scrollTo(底部)`，虚拟滚动把顶部最新节点清出 DOM。**修复：第一轮从顶部（0,0）开始提取，之后逐步向下走（scrollBy 0.6×视口，相邻窗口重叠保证不遗漏）**。若顶部仍无最新推文，可**双击「主页」刷新**（出现「查看新帖子」按钮） |
| **采集轮次上限（2026-08-16 重构）** | 固定 `scroll.rounds`（30/40/90…）是硬上限，条数不够会提前停 | 已改为**自适应**：边采边计数，无固定轮次上限，直到达到目标条数或**真正触底**（连续 maxIdle 轮无新增 且 页面高度不再变化）才停；`maxRounds`（默认 500）仅防死循环。页面全程不关闭，条数不够自动继续在页面采集 |
| X 关注流混入广告 | 推广推文（文本含「广告」/「Ad」/「Sponsored」）污染数据 | 采集后按广告过滤；若需 N 条干净数据，任务 limit 上浮（如要 100 条设 150） |
| X 作者名含空格/全角字符 | 旧正则 `[^|@\s·]{1,30}` 匹配不到（如「ChandlerGuo 郭宏才 宝二爷」「AB Kuai.Dong」） | 作者正则：`^(?:(?:已转帖|已转推)[\s·]*)?(.{1,40}?)\s+@([A-Za-z0-9_]+)`（名字允许空格，兼容已转帖前缀） |
| 分页「下一页」 | 站点用按钮翻页 | `pagination.enabled + buttonText: "下一页"`，每页去重累计 |
| **热榜页（maimai hot-rank，2026-08-16 实测）** | 热榜固定 15 条，**不滚动加载**（scrollHeight 恒定、底部即全部）；下方帖子流约 30 条 | 直接采全部即可。热榜容器 `li:has(img[alt="hot"])`（li=排名 div + 标题 div + 标签 div，文本无分隔符 → 用 class 属性 patterns 提排名/标题 + 尾部 regex 提标签）；帖子流容器 `div.px-3.sm:bg-background.sm:px-0 > div`（作者/时间/内容用 regex；「姓名+公司」格式无时间，作者 lookahead 需兼容空格） |
| **多组采集同页共存（2026-08-16 修复）** | 同一页面采多组（如热榜+帖子）时，第二组误定位到第一组容器 | 根因：locateModule 残留 `[data-dsh-module]` 标记，detectItems 取 DOM 第一个标记 → 每组定位前先清除旧标记（已修复） |
| **多组任务被旧攻略污染（2026-08-16 修复）** | 用 `extract.pages` 的任务被旧单组 playbook 注入 module/fields，导致 qualifies 字段填充率误判、自动学习被跳过 | 根因：applyPlaybook 对多组任务注入顶层单组配置 → 多组任务跳过顶层注入；buildPlaybook 现会保存 `extract.pages`（含每组 containerSelectors/fields） |
| 富文本正文（X 推文） | 正文是嵌套 span，属性取文本只能拿到第一个子元素 | 字段加 `"tweetContent": true`（从条目全文剥作者行/翻译行/互动数）或 `"richText": true` |
| 页脚/导航被误当列表 | 重复的短文本元素（店长直聘…）评分更高 | 模块定位按「重复数 × 文本丰富度」评分，短文本容器自动排除 |
| 每条目独立包裹 | selector 命中多条但每条各有父级 | 容器自动向上找公共祖先 |
| 无标签字段（学历/城市） | 页面没有「学历：」标签 | 字段用 `"regex"` + `"group"` 模式直接在全文匹配 |
| **maimai topic-detail 页（2026-08-16 实测）** | 话题详情评论区（如 /community/topic-detail/<id>/crtime） | 卡片容器 `div.mt-4.rounded-lg.bg-background.px-3.sm\:px-0`（列表容器与卡片同 class，locateModule 自动上溯到公共祖先；**无限追加滚动非虚拟化**，普通 autoScroll+单次提取即可，60 轮约够 200 条）。字段正则：公司=`公司印象大爆料\s*([^\s·]{1,30}?印象)`（勿直接匹配「XX印象」会误命中话题名「公司印象大爆料」）；**时间必须同时兼容相对时间与 MM-DD 日期**（新帖「1小时前」，老帖「08-13」，正则加 `\d{1,2}-\d{1,2}(?=·|\s)` 且用前瞻排除「1-3年」这类年限；**别漏 `\d+天前` 分支**）；内容含 emoji 标签模板（🖥工作环境/🤝团队氛围/💰公司福利/⏰工作强度/💡其他补充），用 `regex` + 下一标签 lookahead 逐字段提取，值尾部由 clean() 截掉「查看更多/分享/评论/赞」 |
| **maimai 大采集（2000 条，2026-08-16 实测）** | 评论区走 RSC 私有协议（`?_rsc=`），**无公开 JSON 分页接口**；每次 scrollTo 底部固定只 +10 条 | 大采集仍需 DOM 滚动：plain 模式（勿用 incremental，逐轮重提取太慢）+ scroll.rounds≈260（delay 900~1400ms）约 5-6 分钟采满 2000 条；容器选择器用 `div.bg-card`（确定性 selector 模式，避免含 `sm:px-0` 的类选择器退化到 repeated）；append 型列表 DOM 保留全部卡片 → 采后一次性提取 + 去重 + 条数校验即可保证不漏 |
| **自适应滚动升级（2026-08-16 引擎默认）** | 固定延迟（如 800~1200ms）会空转浪费轮次（实测 4882/5000，13% 轮次无产出） | 引擎已改为**自适应调速默认开启**：`lib/interact.js autoScroll` 按高度增长自动调延迟（400~2500ms，`adaptive:false` 退化为旧固定延迟）；`lib/pipeline.js` 普通滚动（非分页）升级为**目标驱动**：autoScroll（每批 5~20 轮）→ `locateModule+detectItems` 条目计数 → 达标即停，否则滚到触底；**全程只提取一次**（速度）且**计数与最终提取同机制**（准确，勿用裸 `querySelectorAll(选择器).length`——`div.bg-card` 会命中卡片内部嵌套元素导致计数虚高，实测初始 571 vs 实际 11 张卡）；增量模式（虚拟滚动）延迟下限仍为 1200ms 不变；5000 条自适应实测 5151 卡 / 459s（约 2 倍提速） |

## 三、分析（agent 读数据自行推理）

- 引擎只负责抓取落盘（data.json），**分析由 agent 直接读数据完成**（不再有 analyze.js / lib/stats.js / lib/llm.js 脚本链，已移除）。
- 统计类数字结论必须用脚本/工具核对 data.json（如 node -e 聚合），禁止凭印象编造数字。
- 大样本时抽样读（脚本/工具过滤聚合），不要整包塞给模型。

### 3.1 评价「某次行情谁看对了」的三条硬规矩（2026-11-13 用户质疑后补，**勿再犯**）

> 背景：11-13 跌破 7 万事件复盘里，我把 `@huangdaobtc` 评为 S 级「从头看对」，而 11-11 的报告判他「追涨杀跌 95%、负分档」。用户直接质问「是标准不同还是你漂移了」。复核后确认是漂移 + 3 处错误。

1. **单波事件评级必须做历史一致性校验**
   只截「事件窗口内是否看空/是否喊底」，会系统性奖励**顺势者**。必查 `output/x_btc_2026/final_v3.json` 的 `trend.rate` 与 `trend.variety`：
   - `trendFollow ≥ 0.72 且 n ≥ 8` → **评级封顶 B**，只能写「这波跟对了」，**禁止写「提前预判」「从头看对」**；
   - 看跨月方向切换：涨月看涨、跌月看跌 = 顺势，不是能力；
   - 实测 `@huangdaobtc`：9 月看涨（「83000 无疑会被突破」）→ 10-09 转空，全年 up 10/down 17、trendFollow 94.7%（19 次中 18 次顺 21 日趋势）、4 口径 unstable、超额 +1pt。

2. **博主自述一律不能当证据**
   「我是一直看空」「我从顶上就看空」「我早就说过」这类话必须回 `preds/*.json` 按 `date + dir` 核对：
   - 核对不上 → 标「自述，未经验证」并降权；
   - 台账为空（如 `@pathusa` 无 preds 记录）→ 标「无历史基准，仅按原文判断」，**不与有基准的账号同权排名**；
   - 实测：`@huangdaobtc` 自述「我是一直看空」但 9 月看涨；`@CryptoApprenti1` 自述「从顶上就看空」但 preds 最早 11-03。

3. **同一对象两次结论相反时，先假设是自己漂移**
   逐项对齐四项：评价窗口 / 评价维度（能力 vs 单波）/ 样本范围（全年台账 vs 事件内推文）/ 是否新增校验项。四项都对不上就不是「口径不同」，而是漂移 → **必须在报告里出勘误**（原判 + 推翻依据 + 修正后定性），不能悄悄改。

> 完整版见共用池 `~/.agent-memory/EXPERIENCE.md`（「单波事件评级」「自述不可信」两行，2026-11-13 同批写入）。

## 四、会话/Cookie（继承 Crawler-mm 经验）

- 加载用 `newContext({storageState})` 或 `context.addCookies()`；**绝不用 `storageState()` 写入覆盖**
- Cookie-Editor 裸数组自动规范化：`No_restriction→Lax`、`session→-1`、`path 默认 /`、`SameSite=None 必须补 secure`
- Cookie-Editor 用 `expirationDate` 字段（不是 `expires`），都要兼容
- 会话按主域名校验，换站自动适配

## 五、字段提取细节

- inline span 无分隔符 → 值用**懒匹配 + 下一标签前瞻截断**（`公司：腾讯 👷岗位：招聘` → 公司=腾讯）
- emoji/ZWJ 残留 → 值清理正则（含 U+200D 连接符、`查看更多/赞12/评论3` 互动尾缀）
- 数字带单位：`63.0万→630000`、`¥129→129`、`1.2k→1200`
- 日期识别排除点号（`4.0` 不是日期）；`07-27·招聘HR` 前缀式日期要支持
- 分类/文本阈值 75%（小样本真实分类字段唯一值占比也常 >60%）

## 六、测试与开发流程（成功模式）

1. **先探测后配置**：新站点用 `node lib/probe.js --url=... --cookies=...`（有头）看结构，再定 tab/字段——不要直接跑全流程试错
2. **引擎自检**：`node --check` 逐个检查 lib（语法），或临时写最小脚本 `require('./lib/pipeline')` 验证模块可加载（本地无网络验证用 `test/fixture.html`，`node lib/crawl.js --url=file:///.../test/fixture.html`）
3. 命名规范：输出只在 `output/<任务名>/`；临时探测脚本用完删除

## 七、当前环境事实（2026-08-15）

- Node v24 / Playwright 1.62.1（chromium-1234）
- zhipin 已被风控标记；x.com 可用（Cookie 登录）

## 十、多渠道采集台账纪律（2026-09-09 用户要求）

| 规则 | 落地 |
|---|---|
| 每个专题/渠道内容独立存放 | `output/<渠道名>/data.json` + 独立解析 master `parsed_<渠道名>.json`，不混渠道 |
| 历史+新增合并，减少重复工作 | `parse_maimai.js --append` 按 公司\|正文\|日期 去重拼接，master 永久保留 |
| 记录「已抓过什么」避免重复执行 | 机器层台账 `playbooks/maimai.crawl-ledger.json`：每渠道记 coverage/bottomReached/lastRun/master 路径；**抓取前先查台账，抓完立即更新** |
| 台账用法 | 台账 = 机器层确定性配置，agent 每次规划抓取时先读它判断增量必要性，勿凭印象重抓 |
| **搜集方向库（2026-09-09 用户要求，长期有效）** | 台账 `directions` 数组登记所有有价值方向：①公司正负面评价 ②公司吐槽 ③**公司八卦新闻（用户点名重点，高管变动/裁员/组织调整/爆料）** ④其他有价值信息。八卦按公司分类：master=`output/master_company_gossip.json`，字段 `{company, text, date, source, channel}`，按 company 聚合，不逐公司建文件；其他类探索完先 probe 结构再定存储方案回写台账 |

## 八、登录持久化（2026-09-09 实测，用户硬性要求：登录一次，永久复用）

| 现象 | 根因 | 修法（已实现于 pipeline.js） |
|---|---|---|
| Cookie 文件每次都加载了，但仍反复弹安全验证、要求人工干预 | ① `auth.js` 的 `saveSession()` 定义了却从未被调用 → 人工过验证后新发的会话令牌没回存，浏览器一关即丢；② `chromium.launch` 无 `userDataDir` → 每次全新浏览器指纹，站点视为「新设备」 | ① 改用 `chromium.launchPersistentContext(profileDir, {...})`，持久化目录 `profiles/<主域名>/`（记住设备指纹 + localStorage）；注意 **`userDataDir` 不能传给 `chromium.launch`**（会报错退出），必须用 `launchPersistentContext`，且后者返回的直接就是 context（无 browser.newContext 步骤，关闭用 `context.close()`）；② 页面加载/验证通过后调用 `saveSession()` 把 context storageState 回写 `cookies/<域名>.json` |
| 首次「暖设备」流程 | 持久化目录为空时仍需人工过一次验证 | 流程：有头启动 → 用户过验证 → saveSession 回存 → 后续运行复用 profiles + cookies，原则上不再弹验证；例外：站点 access_token 过期（maimai 约 5 天）需重登一次，重登后再被记住 |

验证方式：下次同站点抓取时检查日志是否出现「复用持久化 profile」且未弹验证；若仍弹验证，查 profiles 目录是否为空（说明上次 saveSession 未执行）。

### 同批踩的其他坑（2026-09-09）

| 现象 | 根因 | 对策 |
|---|---|---|
| 后台任务「成功启动」却无浏览器、无输出 | WorkBuddy managed node 路径是 `binaries/node/versions/22.22.2-2/node.exe`（带 `-2` 后缀），写 `22.22.2` 时 node 不存在，`&&` 链静默失败 | 启动引擎前先 `-v` 验证 node 路径；后台任务启动后 15s 内查 chrome 进程数确认浏览器真起来了 |
| `rm -rf 目录 && node crawl.js` 直接失败未跑 | 沙箱安全删除包装器对「不存在的目录」返回非 0，`&&` 短路 | rm 前缀单独跑，或直接省略（引擎自建输出目录） |
| fallback 字段污染（评论内容=整段 _text） | `lib/extract.js` 字段带 `fallback:true` 时正则失败就把全文塞入 | 站点正则不可靠时写专用解析器（从 `_text` 二次解析），勿依赖 fallback |
| 任务 JSON 文件解析失败（Bad escaped character） | 用 bash heredoc 写含 `\d` 的正则字段，`\d` 被 shell 吃掉成无效转义 | **任务 JSON 一律用 Write 工具写**，禁 heredoc；写完必须 `JSON.parse` 校验再跑 |
| 热榜到底后脚本仍空转刷新（2026-09-09 用户纠正） | 已有攻略的站点（maimai）也凭旧印象直接写任务，把「固定榜单+有限feed」当无限 feed 滚；idle 检测未兜住 | **probe-first 对所有渠道一律适用**，包括有攻略的站：先 `probe.js` 摸容器/滚动特性（有限页 vs 无限feed vs 旧版UI），再按实测写任务。有限页 rounds≤8；各渠道容器已入台账 `channelStructure` 字段 |

## 十一、脉脉风控触发条件（2026-09-09 实测复盘）

| 触发条件 | 表现 | 实测证据 |
|---|---|---|
| **单日抓取总量过大**（约 2.4 万条/日） | 频道不再加载新内容、搜索结果区静默空白（不报错）；通常隔 1-3 天自动恢复 | 受限集中出现在大批量抓取之后；恢复验证：次日先用热榜这类单页小流量试探 30 秒 |
| 短时高频滚动 | 每次滚动即触发加载 API，连续 27 分钟数千次请求 | 深抓 8000+9913 条后出现受限 |
| 安全验证未通过 | 只给 10 条预览，懒加载静默不触发（非报错） | 上轮深抓实测 |
| 搜索页部分查询降级 | 同页面「WLB」出 509 条，「加班」结果区直接空白 | 疑似按查询/会话降级，换方案（API 或换词重试） |
| 同账号多浏览器并发 | 未踩，明确红线 | 全程串行执行 |
| access_token 过期 | maimai 约 5 天（下次约 9/14），届时重登+验证一次后自动再保存 | Cookie 文件 expirationDate 检查 |

**节奏纪律**：单账号单日总量控制（<1 万条为宜）；大批量后主动停 1-2 天；恢复时先小流量探测再放量。验证方式：下次抓取前先跑 probe 单页，通了再批量。

## 九、黄金路径落地纪律（2026-08-16 用户纠正，勿再犯）

| 现象 | 根因 | 修法（已实现） |
|---|---|---|
| 自适应采集方案（`_run5000.js` 实测 5151 卡/459s，约 2 倍提速）只写进了本文件就删掉了临时脚本，**引擎仍用固定延迟**，直到用户明确要求才升级 lib/ 代码 | ① 把"沉淀"窄化为"写文档"，忽略 skill-memory 三层模型中「机器层=执行代码自动生效」才是最强落地方式；② 把"临时脚本用完删除"纪律误用到本应升级进引擎的黄金路径上；③ 对共享引擎改动过于保守，默认"用户没要求不动引擎"，与 AGENTS.md「试错只付一次/黄金路径必须固化」冲突 | **发现可复用执行方案 → 第一步升级引擎 lib/ 代码 + 冒烟验证（自动生效），第二步才写 EXPERIENCE.md / SKILL.md**；文档与代码必须同批落地，验证方式：下次执行同一流程前查记忆并报告命中 |


## 十二、主浏览器登录态复用：CDP 挂载（2026-09-10 用户主诉，已实现）

**用户原话场景**：「我在主 Chrome 扫码登录后，你抓取时打开有头 Chrome 就显示登录失效让我重新扫码；但如果我在你的有头 Chrome 扫码，我又没办法在主浏览器登录。」

| 项 | 结论 |
|---|---|
| 根因 | maimai 等站是**单会话**：每次「登录」都会签发新 token 并使旧 token 失效。主 Chrome 与自动化浏览器各自 profile = 两个会话，轮流登录必然互踢。**不是反爬，也不是 cookie 过期。** |
| 错解 A | 复制主 Chrome 的 profile / 解 Cookies 库 → 本机 Chrome 152 已启用 App-Bound 加密（Local State 含 `app_bound_encrypted_key`），离线解密不可行；且运行中 `Default/Network/Cookies` 被锁，复制报 `Device or resource busy`。 |
| 错解 B | 让用户每次在自动化里扫码 → 主浏览器掉线，体验不可接受。 |
| 正解 | **CDP 挂载**：用户主 Chrome 带 `--remote-debugging-port=9222` 启动，引擎 `chromium.connectOverCDP()` 挂上去，用其 cookie/localStorage/access_token/设备指纹。**不产生新的登录事件 → 双方都在线。** |

实现要点（`lib/pipeline.js`）：
1. `task.cdpUrl` 存在 → `connectOverCDP(cdpUrl)`，取 `browser.contexts()[0]`，走**挂载模式**；否则原 `launchPersistentContext` 路径不变（向后兼容）。
2. 挂载模式**跳过 `injectAuth`**（注入旧 cookie 可能把好会话顶掉）；`authFile` 退化为回存/备份。
3. 统一收尾函数 `closeBrowser()`：挂载模式只关本任务新开的标签页，**绝不 close 浏览器**；独立 profile 模式仍关整个 context。
4. 系统 `HTTP_PROXY` 会把 loopback CDP 探测也代理掉（表现为 `Unexpected status 502`，随后 `ECONNREFUSED`）→ 连接前把 `127.0.0.1,localhost` 并入 `NO_PROXY` / `no_proxy`。**这条坑与本机代理环境强相关，换机仍建议保留此豁免。**
5. 端口未生效的头号原因：Chrome 没完全退出。`--remote-debugging-port` 只对**首个**实例生效，向已运行实例再次传该参数会被静默忽略。启动器 `tools/start-chrome-cdp.cmd` 已内置「先检测 chrome.exe 是否在跑」和 curl 自检。

冒烟验证（2026-09-10 实测通过）：临时 profile + 9223 端口 → `contexts: 1`、`newPage` 正常、可读 `ctx.cookies()`、`page.close()` 后浏览器存活。测试脚本 `test/cdp-attach-test.js`，冒烟任务 `tasks/maimai_cdp_smoke.json`。

纪律：挂载模式下浏览器被占用（窗口会被驱动），所以**仍必须串行**，不可与其他抓取任务并行。

## 十三、搜索风控频率复盘 + 日期窗口/断点续抓（2026-09-10 实测，用户硬性要求）

### 13.1 搜索（search_center）触发拦截的频率复盘

| 时间 | 动作序列 | 结果 |
|---|---|---|
| 09-09 22:58 | 5 任务同批 ≈2 分钟内发起，其中**搜索 2 次**（WLB、加班） | 第 1 次（WLB）成功 241KB；第 2 次（加班）结果区**静默空白**，只抓到页脚 |
| 09-10 19:39 | 24h 内**首次**搜索（大疆），前序全是频道页 | ✅ 成功 510 条 |
| 09-10 20:19 | 话题页 topic-detail 抓取 1500 条（频道页，非搜索） | ✅ 成功，未受限 |
| 09-10 20:31 | 第 2 次搜索（大疆创新），距上次搜索 **52 分钟** | ✗ 空白，仅页脚 2 条 |
| 09-10 20:35 | 第 3 次搜索（卓驭），距上次搜索 4 分钟 | ✗ 无输出；随后全站提示「搜索频率过高，限制访问」 |

**结论（写入纪律）**：
1. **触发阈值≈1~2 次/小时内**：同一账号 1 小时内 ≥2 次搜索就高风险（52 分钟时已降级空白）；连续 2 次搜索间隔 <10 分钟基本必挂。
2. **拦截表现**：搜索结果区静默空白（不报错、不跳验证），随后全站提示「搜索频率过高，限制访问」。**它不影响频道页/话题页**（同日 20:19 话题页 1500 条正常）。
3. **对策（默认走专题页，搜索仅作兜底）**：
   - 搜索配额：**≤1 次 / 30 分钟，且 ≤4 次 / 24h**；连续 2 次搜索必须间隔 ≥30 分钟；
   - 优先用**专题页/频道页**替代搜索：`/community/topic-detail/<id>/crtime`（最新序，等价于搜索该主题全部帖子）、`/community/home/gossip`（职言）、`/community/home/recommended`（推荐）；
   - 触发拦截后**冷却**：当日停止搜索类任务，隔 1 天才恢复；恢复先用频道页小流量试探。
4. **新主题入口的获取方式**（用户 09-10 传授）：搜薪酬关键词 → 点进任一帖子 → 点正文上方的话题标签（如【职级薪资大揭秘】）→ 复制 `topic-detail/<id>` 地址。**主题页 1w+ 帖子且支持 `/crtime` 最新序，是替代搜索的首选。**

### 13.2 日期窗口 / 断点续抓（已实现于 `lib/datefilter.js` + `lib/pipeline.js`）

**用户要求**：「如果我让你获取某专题 2026 年全年数据，你需要在抓取过程中识别日期是否满足要求；已有数据的专题不要重复抓，先看日期到哪、还差哪些天，然后定位到对应日期开始抓。」

任务字段（`extract` 内，全部可选）：

| 字段 | 作用 |
|---|---|
| `dateField` | 日期字段名，默认 `时间`；缺失时从 `_text` 前 120 字自动抽日期 |
| `since` / `until` | `'YYYY-MM-DD'`，只保留窗口内条目（越界条目在日志中计数丢弃） |
| `stopBeforeDate` | 列表按时间倒序，滚动到「末条日期 < 该日期」即停止 → 不重复抓已覆盖区间 |
| `resumeFromCoverage` | `true` → 读 `output/<任务名>/coverage.json` 的 `min`，自动作为 `stopBeforeDate` |
| `appendExisting` | `true` → 先载入已有 `data.json`，新数据按 `_text` 去重合并（真增量累积，不覆盖） |

配套产物：每轮抓完写 `output/<任务名>/coverage.json`（`{min, max, days:{日期:条数}, runs:[...]}`，跨轮累积）。**执行纪律：任何"按时间范围"的抓取任务，先读 coverage.json 判断缺口 → 设 `resumeFromCoverage: true` → 抓完核对 min/max。**

日期解析覆盖：`刚刚/秒前/N分钟前/N小时前/今天/昨天/前天/N天前/N周前/N个月前/N年前/MM-DD/YYYY-MM-DD[ HH:mm:ss]`；**已排除 `1-3年`、`2-5个月` 这类年限/月限**（否则会被误判为 1 月 3 日）。

冒烟验证（2026-09-10 通过）：`tasks/_smoke_datewin.json`（fixture）→ 日期窗口生效、越界丢弃计数正确、第二轮 `appendExisting` 载入 4 条去重后合并、`coverage.json` 生成；已对 5 个历史输出目录回填 coverage（如 `maimai_topic_salaryrank` 覆盖 2026-07-04~09-10 共 69 天）。

**限制**：相对时间（N天前）在跨天重跑时基准会漂移，覆盖台账按解析当天计算；严格按天核对时优先用带绝对日期的渠道（搜索中心、话题页历史帖为 MM-DD）。

## 十四、话题 ID 枚举方法（2026-09-10 破解，替换「点击不跳转」的错误结论）

**表象**：feed 内话题标签（`span.text-xs.font-medium.text-primary` 的外层 `div.cursor-pointer`）用 `locator.click()` 与坐标 `mouse.click()` 点击后，**当前页 URL 不变** → 早先误判为「无法通过点击拿到 topic-detail」。

**真相**：标签是 `target=_blank` 的**新标签页**打开。必须用 `context.waitForEvent('page')` 捕获 popup，popup 的 URL 才是 `/community/topic-detail/<id>/hot`（`/hot`=热度序，替换为 `/crtime` 得最新序）。

**可用代码骨架**（见 `F:/despseekharness/crawler/topic_probe2.js` / `topic_lib.js`）：
```js
const popupP = ctx.waitForEvent('page', { timeout: 8000 }).catch(() => null);
await page.mouse.click(box.x, box.y);              // 坐标点击标签中心
const popup = await popupP;                        // 关键：捕获新标签
const url = popup.url();                           // 含 topic-detail/<id>
const cnt = await popup.evaluate(() => (document.body.innerText.match(/([\d.]+万?\+?)\s*(?:篇|条)?帖子/) || [])[1]);
await popup.close();
```

**话题帖子量读法**：topic-detail 页头部直接渲染「N条帖子」（如 `11513条帖子`），无需滚动。

**已确认**：公司印象大爆料 `12dLH8oC3` = **14,515 条**；职级薪资大揭秘 `JFvwxmvD` = **11,513 条**；爆料各司工时强度 `zfe4YoeG` = **5,967 条**。→ 前两者均 ≥1 万，属待抓大专题。

**页面侧无效路径（勿再试）**：HTML/RSC payload 内搜 `topic-detail`（feed 页 0 命中）；监听 `topic/tag` 网络请求（0 命中）；`el.click()`（不触发新标签，也无路由跳转）。

## 十五、数据保留与增量合并纪律（2026-09-10 用户硬性要求，已落机器层）

**用户要求**：「用这个技能获取到的数据都要保留，以便日后新数据拿到后跟旧数据合并。」

| 场景 | 现象 | 对策（已实现于 `lib/pipeline.js`） |
|---|---|---|
| 重跑同一任务名 | 默认会整包覆盖 `output/<name>/data.json` → 旧数据丢失 | ① 新增 `extract.appendExisting: true`（推荐）：载入旧 data.json，新数据按 `_text` 去重合并，**真增量累积**；② 未开 appendExisting 且检测到已有数据时，日志打 ⚠ 覆盖警告 + **自动备份** `data.bak.<ts>.json`（除非显式 `"overwrite": true`） |
| 想知道「抓到哪儿了」 | 无日期台账 → 重复抓已覆盖区间 | 每轮自动写 `output/<name>/coverage.json`（`min/max/days/runs`，跨轮累积），配合 `resumeFromCoverage: true` 自动断点 |
| 覆盖跨天的相对时间（N天前） | 基准随抓取日漂移 | 台账按解析当天记录；严格核对优先用绝对日期/MM-DD 渠道 |

**固化动作清单（新任务默认写法）**：
```json
"extract": {
  "dateField": "时间",
  "since": "YYYY-01-01", "until": "YYYY-12-31",
  "stopBeforeDate": "YYYY-01-01",
  "resumeFromCoverage": true,
  "appendExisting": true
}
```

验证：`tasks/_smoke_datewin.json`（第二轮日志出现「增量累积：载入已有 5 条」）；`tasks/_smoke_overwrite.json`（未开 appendExisting → 打覆盖警告并生成 `data.bak.*.json`）。两者均通过（2026-09-10）。

**话题注册表（机器层）**：已知话题 ID 与帖子量登记在 `playbooks/maimai.crawl-ledger.json` 的 `topics` 字段 + `directions` 数组，抓前先查，避免重复探索。当前：我来爆个料 `SxAXPZZ2`=145,099；公司印象大爆料 `12dLH8oC3`=14,515；职级薪资大揭秘 `JFvwxmvD`=11,513；爆料各司工时强度 `zfe4YoeG`=5,967。

## 十六、公司名归一化（2026-09-11 用户发现统计 bug，已修）

**现象**：大疆报告里「字节跳动 声量 = 0，印象样本 247」，其余公司声量正常；且出现"只有大疆净情绪为负"的假象。

**根因**：「公司印象大爆料」的公司名来自正文前缀（`公司印象大爆料 字节跳动印象 · 1年以内 …`）→ key = **字节跳动**；而声量统计用的是简称 key = **字节** → `voice['字节跳动']` 取不到值 → 0。同理 阿里巴巴/蚂蚁集团/海康威视/中兴通讯 全部为 0。排序按声量 → 这些公司被挤到表尾，看似"只有大疆为负"。

**修法（已落代码 / 脚本）**：
1. 建 `CANON` 别名表：`字节跳动→字节`、`阿里巴巴→阿里`、`蚂蚁集团→蚂蚁`、`海康威视→海康`、`中兴通讯→中兴`。
2. 声量统计改用 `ALIAS` 多别名匹配（`阿里 → 阿里|淘宝`、`海康 → 海康` 等），两边统一用规范名做键。
3. 修复后：字节 **声量 2991 / 印象 247 / 净 +21%**；净情绪为负的仅 **大疆 −10%（n=42）**、途虎养车 −13%（n=24）、安克创新 −7%（n=29）。

**口径提醒（写报告必须标注）**：同一指标在不同报告里可能因**统计范围**不同而符号相反——大疆「印象渠道净情绪 −10%」vs「全渠道净口碑 +24%」，前者只统计公司印象结构化评价，后者统计全库所有提及。报告里必须写明口径，否则读者会认为统计出错。

**通用教训**：任何"按公司聚合"的统计，先归一化名称（简称/全称/别名三件套），再做 join；跨数据集 join 前先打印两边的 key 集合核对。脚本：`daji_report_stats.js`。

## 十七、HTML 报告：数据注入必须校验「图表所需字段未丢」+ 渲染自检（2026-09-11 用户发现）

**现象**：大厂横向对比报告第 2/3/4 节全空（图表未渲染、汇总表无行），但第 1 节正常。

**根因（两层）**：
1. 注入 HTML 前把 `rows[].dims` 用 `delete` 剪掉了（当时想减小体积），而第 1 节「关注度=声量×提及率」图表需要 `r.dims` → `TypeError: Cannot read properties of undefined (reading '加班')` → **脚本在第一张图之后整体中断**，后续所有 `new Chart()` 与表格 innerHTML 全部没执行。
2. 只有「第一个 canvas」被 Chart.js 初始化（其余保持浏览器默认 `300x150`），这就是"只有第一节有图"的表现。

**踩的第二个坑（注入手法）**：用非贪婪正则 `const D = \{[\s\S]*?\};\n` 做替换，容易匹配到错误边界 → 替换结果丢字段且不易察觉（本次表现为"数据变小、dims 消失"）。**正解：按 index 切片定位并替换整行**（`start = h.indexOf('const D = '); end = h.indexOf('\n', start)`）。

**修法与固化**：
- 注入数据时**保留图表用到的全部字段**，只剪真正没用的；体积不是优化目标。
- 新增通用自检脚本 `F:/despseekharness/crawler/render_check.js`：无头打开 HTML，打印每个 canvas 的 `hasChart / canvas 尺寸 / wrapper 尺寸`、表格行数、页面错误。
  - **判定标准**：全部 `hasChart=true` 且 `canvas > 300x150`、`ERRORS: none`。
  - 用法：`node render_check.js output/xxx.html`（加第三个参数可顺带截图）。
- **纪律**：任何生成/注入数据的 HTML 报告，交付前必须跑一次 `render_check.js`，不得只靠肉眼或直接 present。

验证：修复后横向报告 12 张图全部 ✓（canvas 尺寸与 wrapper 一致）、汇总表 20 行 × 15 列、`ERRORS: none`；大疆报告 3 张图同样 ✓。

### 17.1 内链必须机器校验，肉眼与 console 都发现不了 404（2026-11-13 连续两次踩，用户指出）

**现象**：同一站点连续两次出现点了就 404 的内部链接。① 报告在 `blogger-scoring/2026-11-11/`，正文写 `href="2026-11-12/"`——把日期目录当成同级目录，实际少一层 `../`；② 图例里指向另一个专题写成 `../2026-11-11/`，实际是 `../../blogger-scoring/2026-11-11/`。

**为什么自检漏掉**：无头浏览器只报 `console.error` 与 `pageerror`，**点不进去的链接不会报错**；页面渲染完全正常，只有真的点一下才发现。而且本地 `file://` 打开目录会显示目录列表，看上去"跳转成功"，更容易误判。

**修法（已落引擎 `lib/check-links.js`，勿再手写临时脚本）**：
```bash
node lib/check-links.js <报告目录或整站>        # 退出码非 0 = 有坏链，不许交付
node lib/check-links.js <dir> --json            # 程序化读取
```
- 覆盖 `<a href>` / `<link href>` / `<img|script|source|iframe src>` 的本地地址；`http(s)/mailto/#/data:` 跳过
- 相对地址按**所在文件目录**解析；目标为目录时要求有 `index.html`（GitHub Pages 行为）
- 额外报「大小写不一致」：Windows 本地能打开、Pages 上会 404
- `_template/` 与含 `{{占位符}}` 的链接自动跳过

**纪律**：交付话术必须能写出「检查 N 个文件 / M 条本地链接 / 0 坏链」。加链接（尤其 `handle-links.js` 批量加链接）之后，内链校验**跑在 handle 审计之后**，两步都过才算完。

## 十八、HTML 报告生成流水线（2026-09-11 固化，用户认可"美观度不错"）

**组件栈（无专用 skill，全部手写 + 内置设计规范）**：
| 层 | 用什么 |
|---|---|
| 图表 | Chart.js 4.4.1 UMD，CDN `cdnjs.cloudflare.com`（允许清单内） |
| 样式 | 手写 CSS 变量（飞书/Arco 色板）：`--bg #f7f8fa` / `--card #fff` / `--line #e5e6eb` / `--txt #1d2129` / `--sub #86909c` / 语义色 `--red #d54941` `--green #00b42a` `--blue #165dff` `--amber #ff7d00` |
| 设计规范来源 | WorkBuddy 内置 Visualizer 的 `read_me`（主题变量、字号、扁平化规则：无渐变/阴影、圆角 8–12px、0.5px 边框、只用 400/500 字重） |
| 结构 | `wrap(1120px)` → KPI 卡网格 `g2/g3/g4` → 卡片包图表（`.chart` 固定高 340/420px）→ 表格 → 引用块 → 方法/缺口 |
| 必备块 | ① 核心结论框（`.concl`）② KPI 卡 ③ 图表 ④ 明细表 ⑤ 原文引用（`.q-src` 标来源/时间/身份）⑥ 方法+缺口（写口径，否则数字会被质疑） |

**生成流水线（三步，缺一不可）**：
1. `xxx_stats.js` → 把统计结果写成 `output/xxx_stats.json`（数字必须脚本算出，禁止手填）。
2. `node inject_html.js output/xxx.html D output/xxx_stats.json rows` → 把数据写进 HTML 的 `const D = ...;`（按 index 切片整行替换；注入后自动 JSON 校验）。
3. `node render_check.js output/xxx.html` → 无头渲染自检（每个 canvas 的 `hasChart` / 尺寸、表格行数、页面错误）。**判定：全部 ✓ 且 `ERRORS: none` 才算完成**。

**模板**：`F:/despseekharness/crawler/templates/report_template.html`（含全部样式与图表骨架，复制改 `__TITLE__/__META__/__CONCLUSION__` 占位即可）。

**已知坑（都踩过）**：注入时删掉图表用到的字段 → 脚本中断只有第一张图渲染；用非贪婪正则替换注入行 → 字段静默丢失；无头不校验就交付 → 用户看到空白报告。

## 十九、极性分析重构：子句级 + 词表补全（2026-09-11 用户纠正「钱多应算正、正负不能丢一个」）

**用户指出的两个错误**：
1. 「钱给得多」被算成负面/中性 → 正面词表缺"钱多/给得多/给到位"这类**口语化正评**。
2. 一条评论里正负同现时，旧逻辑（整条级 `POS.test/NEG.test`）把整条判成"中性"，**两个维度的评价同时被丢弃**。

**修法（已落代码，`F:/despseekharness/crawler/polarity_lib.js` 公共库）**：

| 项 | 旧 | 新 |
|---|---|---|
| 粒度 | 整条文本 | **子句级**：按 `，,。；;!?` **和空格**切句（脉脉常见「卷 压力大 钱给到位」），逐句判极性 |
| 正负同现 | 判中性，双向丢弃 | **pos、neg 各 +1** 并记 mixed，两维度都保留 |
| 正词表 | 好/不错/给力… | 补 `钱给得多/给得多/给很多/钱多/薪资高/给力/到位/舍得/有保障/不加班/双休/清场/五险一金/健身房/房补/餐补/公寓/体检/GT` 等 |
| 负词表 | 卷/加班/差… | 补 `少/低/抠门/晋升难/晋升慢/卡/事多/活多/顶不住/想跑/跑路/流动快/末位/淘汰/变动/占用` 等 |
| 否定式 | 未处理 | `不加班/不用加班/不卷/很少加班/没有加班/不打卡/准点下班` → 判正面 |
| 文本清洗 | 无 | 去作者行、话题前缀、"X印象 · 司龄"、互动尾（分享/评论/赞 + 数字）、纯占位（`m+`/`middle`/`plus`/纯数字） |
| 公司名 | 简/全称混用致 join 失败 | `canonCompany()` 归一化（字节跳动→字节、阿里巴巴→阿里、蚂蚁集团→蚂蚁、海康威视→海康、中兴通讯→中兴） |
| 方面关键词 | 缺裸「压力」，压力句漏归强度 | 各方面正则补全（压力、钱、公积金、职级、食堂、班车、mentor…） |

**验收（重算后）**：大疆：强度 3 正 / **355 负**、薪资 **75 正 / 12 负（净 +63）**、福利 56 正 / 2 负、组织 12 正 / 49 负、环境 25 正 / 8 负 → 此前被吞掉的"钱给得多=正面"已正确归位。全库重算后各公司净情绪重排（大疆 −17%、华为 −30%、小米 −31%、比亚迪 −40%、腾讯 +33%、百度 +25%）。

**遗留局限（写报告须标注）**：① 反语/讽刺（"恭喜喜提大礼包"）仍会误判；② 方面关键词有歧义（「领导」同时命中组织与氛围）；③ 公司别名未穷举（如"虾皮/Shopee"）；④ 相对时间（N天前）随抓取日漂移；⑤ 子句计数非互斥，各方面之和 > 条目数。

## 二十、跨公司净情绪对比的两个方法论要点（2026-09-11）

| 要点 | 说明 |
|---|---|
| **口径必须标注，否则结论反向** | 同一公司两套口径可得出相反符号：字节「全库净差 −1061（负）」vs「印象渠道 +2%（正）」——因负评集中在职言/爆料渠道，结构化印象里福利/环境打分高。大疆「全库 −14%」vs「印象 −17%」（同向），但绝对值不同。**报告必须写清统计范围**。 |
| **用「负面密度」而非绝对数比较** | 各公司声量差 10 倍以上（字节 3,575 vs 追觅 134），绝对子句数不可比。改用 `negative_clauses / mentions × 100`（每 100 条提及的负面子句数）→ 大疆强度 168.2 vs 腾讯 100.8、字节 153.3，才看得出"单位负面强度"。 |
| 正评率 | `pos / (pos + neg)`，用于方面级横向比较；福利/环境普遍 76–100%（及格线），差异化在强度与组织。 |

复用脚本：`net_compare.js`（产出 `output/net_emotion_compare.{json,md,html}`，含双口径表 + 方面级正评率 + 负面密度图）。

## 二十一、跨公司"谁更差"必须先统一分母（2026-09-11 用户追问引发）

**用户追问**：「互联网大厂一样加班到很晚，为什么大疆强度负评最高？」→ 实测发现结论口径依赖，需自我纠偏。

| 口径 | 大疆 | 小米 | 华为 | 阿里 | 字节 | 腾讯 |
|---|---|---|---|---|---|---|
| 负面子句 / 100 条提及（**全库文本包含口径**） | **51.5（最低）** | 90.7 | 83.5 | 81.8 | 79.4 | 62.1 |
| 强度负面子句 / 强度句（同等口径） | 1.32 | 1.23 | 1.23 | 1.18 | 1.34 | 1.09 |
| 中位在岗时长 | 12.0h | 12.0h | 12.0h | 11h | 11.5h | 11h |
| 提"招聘/内推/offer"类占比 | **29%** | 22% | 27% | 30% | 35% | 32% |

**方法论教训（三条）**：
1. **分母必须与被比较对象同源**：同一家公司「结构化识别口径 211 条」与「全库文本包含 878 条」会得出**相反排名**。报告里每个比值都要写清分子分母怎么来的。
2. **中性帖占比会稀释密度**：招聘/内推/竞品资讯帖多 → 负面密度低。比较"谁更被吐槽"时要么剔除中性帖，要么明示占比差异。
3. **声量小 → 密度敏感**：大疆 878 条 vs 字节 3,469 条，密度类指标波动更大，跨量级比较应给区间或标注样本。

**结论修正**：同等口径下大疆强度负评**并非最多**（低于华为/小米/阿里/字节）；其"刺眼"来自 ①员工体验帖占比高（招聘帖少）②样本小。真实差异是客观工时（12.0h vs 互联网 11–11.5h）+ 强度吐槽常与组织/氛围负面绑定（情绪成本共现 8%，腾讯 1%、百度 2%）。

### §二十一 补：口径错误已落代码修正（2026-09-11，用户第二次追问）

用户反馈「报告里大疆负评还是最高」→ 确认上一版只加了文字说明、**图与表未重算**，属"文档改了、数据没改"。

修正动作：
1. 新增 `net_compare2.js`：**五家公司统一「全库文本包含」分母**重算（大疆 878 / 百度 1,415 / 腾讯 2,362 / 字节 3,318 / 阿里 1,684），逐方面输出 pos/neg/posRate/negPer100。
2. 重建 `output/net_emotion_compare.html`（图表数据与叙述全部换成新值）+ `.md`，`render_check` 通过，桌面副本同步。
3. 修正后关键值：强度负密度 大疆 **46.6（最低）**、腾讯 49.2、百度 57.7、阿里 63.2、字节 **76.0**；强度正评率 大疆 **1%**（最低）、字节 6%、腾讯 13%、百度/阿里 14%。

**纪律（新增）**：口径修正必须**同时重算数据 + 图表 + 叙述**三者，只补文字注释等于没修——用户第二次追问即因此。自检清单：① 指标定义写进页面 ② 图表 JSON 与叙述数字同源 ③ `render_check.js` 通过 ④ 关键数字全局 grep 无残留旧值。


### 十二·补 (2026-09-11) 关键坑：引擎/工具无法自起浏览器　【过时 · 2026-11-27 已推翻，见 §五十七 + SKILL.md §3.2 更正】

> **本条结论已被推翻，保留作对照。** 2026-11-27 实测：用 `Bash(run_in_background=true)` 直接跑
> `chrome.exe --remote-debugging-port=9222 --user-data-dir=<非默认路径>`，**进程存活、端口正常返回 `Chrome/158`**，
> 并成功完成整轮抓取（脉脉 19 篇详情 + 小红书 24 篇）。前台调用仍会被回收，**后台托管才行**。
> 一键命令：`tools/start-crawl-chrome.cmd`（固定端口+固定 profile，**不 taskkill 任何 Chrome**）。

- **现象**：从工具里 `Start-Process` / 后台 `&` / `run_in_background` 启 Chrome，调用一返回 Chrome 进程即被杀（`chrome_count=0`）。WorkBuddy 用 Job Object 回收子进程，连 `Start-Process` 派生的进程也会被带走。`cmd.exe` 调用被安全策略直接拦截（"bypasses command validation"）。
- **推论**：**浏览器只能由用户经资源管理器双击启动**（explorer 启动的进程不在工具 Job 内 → 存活）。引擎侧所有"我来起 Chrome"的尝试必然失败，别再试。
- **修正**：`tools/start-chrome-cdp.cmd` 升级 v2 = one-click 全自动：先 probe 9222（已就绪则直接结束）→ 有残留则 `taskkill /F /IM chrome.exe` → `start "" chrome --remote-debugging-port=9222 ...` → 循环 10 秒 curl 验证。用户双击即视为同意重启 Chrome。
- **为何旧版总失败**：旧版在检测到任意 chrome.exe 时 `exit /b 1` 并 pause，但 Chrome 常驻后台进程（后台模式/扩展宿主）导致守卫误判 → 用户以为"跑了"实际没带端口 → 表现为 `User Data/DevToolsActivePort` 缺失 + `netstat` 无 922x 监听。
- **诊断三连**：`ls "$UD/DevToolsActivePort"`（缺=未带端口）、`netstat -ano | grep 922x`、`curl --noproxy 127.0.0.1 http://127.0.0.1:9222/json/version`。


## 二十二、抓取提速规范（2026-09-11 用户要求，之后默认执行）

**用户原话**：翻页太慢；之前测过，尽量提速；后续都按此要求；唯一注意=不要频繁搜索（站易限流）。

**速度杠杆（`lib/interact.js autoScroll`）**
| 参数 | 默认 | 说明 |
|---|---|---|
| `adaptive` | `true` | 页面长高则减 delay（下探到 min），停顿则加 delay（升到 max） |
| `delayMinMs` | 400（adaptive）/1200（非 adaptive） | **实际下限**；设 300 可再快 |
| `delayMaxMs` | 2500 | 上限 |
| `maxIdleRounds` | 8 | 连续 N 轮高度不变 = 触底 |

**实测**：adaptive:true → 10.0 条/秒；adaptive:false + 1500~2600ms → 5.3 条/秒。提速 1.9×，未触发风控。

**默认快速预设（话题页/频道页）**
```json
"scroll": { "rounds": 2500, "adaptive": true, "delayMinMs": 300, "delayMaxMs": 1200, "maxIdleRounds": 12 }
```

**红线（唯一限制）**
- `search_center` 搜索：≤1 次/30min、≤4 次/24h，间隔 <10min 必被降级（结果静默空白）。**搜索类任务绝不提速、绝不加频**。
- 提速只用于：`topic-detail/<id>/crtime`、`home/gossip`、`home/recommended` 等频道/专题页（不受搜索风控）。
- 仍需：全程串行、单账号单日 <1 万条。

### feed 可见上限 ≈1 万（2026-09-11 三个专题交叉验证）
- `topic-detail/<id>/crtime` 滚到 **~9900~9960 条**就连续 12+ 轮高度不变而触底；再加轮次/再降延迟都无效。
- 已验证：SxAXPZZ2=9961、12dLH8oC3≈9915(本次计数)、JFvwxmvD=9894(本次计数)。
- 推论：单个话题/频道一次最多拿 ~1 万条。要更早历史 → 换入口（hot 排序 / URL 变体 / 分页接口）或多账号；别再靠“加大 rounds”硬滚。
- 增量合并仍有效：换窗口（更早 since/until）能把另一批 ~1 万拿进来（12dLH8oC3 由 6390→10753，JFvwxmvD 由 7759→9894）。


## 二十三、脉脉用户要求与常踩坑速查（2026-09-12 汇总）

> §十二（CDP 挂载）**已降级为备选**：默认改用持久化 profile（§十二·补 / SKILL.md Phase 3.3）。CDP 只在必保用户主 Chrome 在线时用。

| 场景 | 现象 | 对策（已实现 / 下次怎么做） |
|---|---|---|
| 用户要求「别关我浏览器」 | 我为腾 CDP 端口反复 `taskkill /F /IM chrome.exe`，关掉用户正在用的主 Chrome | **最高优先级红线**：禁止任何 `taskkill` 浏览器；确需重启须先征求同意。浏览器只能用户双击启动（工具起必被回收） |
| 「能不能复用我主 Chrome 登录」 | 主 Chrome 与自动化浏览器单会话互踢；主 Chrome cookie App-Bound 加密不可离线读 | 只有两条路：CDP 挂载（要重启+9222，现为备选）或持久化 profile（默认，independent chromium，复用同 token 不互踢） |
| 「太慢了，提速」 | 任务自设 `adaptive:false` + 1500~2600ms → 5.3 条/秒 | 快参 `adaptive:true, delayMinMs:300, delayMaxMs:1200` → 10.0 条/秒。**搜索类任务除外** |
| 「不要频繁搜索」 | `search_center` ≤1 次/30min、≤4 次/24h；间隔<10min 结果区静默空白 | 默认走频道/话题页；用户给 URL 就直接访问；禁止自行搜索找新专题 |
| 「专题固定，我给 URL 才新增」 | — | 台账 v2 `policy.topicSet` + `policy.noSelfSearch`；新增只登记用户 URL |
| 「频道要带评论」 | 列表页只有正文，有价值的判断在评论 | 走 SKILL.md Phase 3.4：详情链接 → 展开评论区 → 提取；脚本 `harvest_comments.js` |
| 「抓过的不重复抓」 | — | `resumeFromCoverage` + `appendExisting` + `since/until/stopBeforeDate`（Phase 2.5） |
| 「数据别删」 | — | `output/` 永不删；不开 appendExisting 时引擎自动备份 `data.bak.<ts>.json` |
| topic 抓不到更早历史 | 滚到 ~9900~9960 条连续多轮高度不变 | feed 可见上限≈1 万；换 since/until 窗口分批增量，或换入口；别加大 rounds 硬滚 |
| 解析器丢数据 | master 只 +98 条（应为 +2000+） | 正则把「身份」和结尾「分享」设为必选 → 丢 30%；改成可选后 7430→9551 |
| 两个 node/浏览器同时跑同一 profile | `launchPersistentContext: Target page, context or browser has been closed` | 串行！同一 profile 一次一个任务 |

### 下次开工自检（按顺序确认再动手）
1. 没有浏览器类 kill 操作；
2. 任务里没写 `cdpUrl`（除非用户明确要挂载）；
3. `scroll` 用的是快参；
4. 同一时刻只有一个抓取进程；
5. 任务的 `name` 与要合并的旧数据目录一致 + `appendExisting:true`；
6. 频道类任务是否要求带评论（是则走 Phase 3.4）；
7. 抓前先读 `playbooks/maimai.crawl-ledger.json` v2，确认 coverage/caught，别重复抓。


**2026-09-12 机器层已落地（勿再只写文档）**：引擎默认本身就是快参了——
- `lib/crawl.js normalizeTask.scroll` 默认 `{rounds:800, adaptive:true, delayMinMs:300, delayMaxMs:1200, maxIdleRounds:12}`；
- `lib/interact.js autoScroll` 默认 min/max：`adaptive ? 300/1200 : 1200/2500`；
- URL 命中 `search_center` 自动切回保守慢参（搜索红线）。
→ **新任务不写 scroll 也快**；要更大目标量只显式调 `rounds`。


**2026-09-12 更正（用户指正，之前结论偏了）**：
- 「慢」的主因是**服务端加载**，不是我方 sleep。压短延迟 → 页面未加载完即判「高度未变」→ 连续 N 轮 → **误判触底提前收工**，反而少拿数据。
- 之前的「feed 可见上限≈1万条」结论**存疑**：几次「13/20 轮触底」可能就是这个误判，需新逻辑复测再确认。
- 引擎已改为**先等加载再调速**：`autoScroll` 滚动后 `waitGrow()` 轮询等高度增长（最多 `loadWaitMs`，默认 3000），加载慢最多等 3s 才计一次 idle；加载完立刻继续。
- 调参优先级：**先调 `loadWaitMs`（卡顿调 5000~8000）与 `maxIdleRounds`，再谈 `delayMinMs`**。
- 判别法：日志 `[滚动触底/停顿：连续 N 轮…第 i/j 轮]` 中 i≪j 且重跑又能拿到新数据 → 误判，不是真触底。

## 二十四、重复内容自动停（2026-09-12 用户要求，已落机器层）
- 需求：抓取过程中若反复出现已抓过的内容 → **自动停止并反馈用户确认**，别闷头跑完。
- 实现：`lib/pipeline.js` 普通滚动分支，每批滚动后抽样前 400 条 `innerText`，与「已有记录 + 历史批次」前缀去重算新增率；`extract.dupStop={enabled:true,minNewRatio:0.05,consecutive:3}`。
- 触发后日志打 `[需向用户确认]`，agent **必须转发给用户等确认**，不得自行判定「抓完了」。
- 易混：低新增也可能是**加载慢导致重复采样** → 此时应调大 `scroll.loadWaitMs`，不是判「已抓完」。

## 二十五、脉脉「推荐/职言」页结构实测（2026-09-12）
- feed 容器：`div.mx-3.mt-3.overflow-hidden.rounded-lg.max-sm:mt-0.sm:mx-0.sm:bg-background`（首屏约 10 条）。
- **列表页没有帖子详情链接**：`a[href]` 只有频道导航（`/community/home/*`、`/hot-rank`）。
- **列表页没有「N 条评论」文案**，只有数字计数 `div.flex.cursor-pointer.items-center`（如 分享/7 32/10）。
- 点卡片正文、点数字计数 → **URL 不变、文本几乎不变、评论区不出现**（4.5s 观察）。→ 评论不在 DOM 层简单展开，需另找入口。
- 推荐流本身含大量 offer 内容（「offer对比」「这两个不知道咋选」「offer选择 大疆48×15 拓竹47×15 739人参与」）→ offer 专题除用户给的搜索 URL 外，推荐流也是来源。

### 大坑：探针必须注入 authFile
- `profiles/maimai.cn` 里的 cookie 已陈旧 → 裸探针打开任何页都跳 `maimai.cn/platform/login`，会被误判为「会话失效」。
- 引擎跑任务时会注入 `cookies/maimai.json`（仍有效）→ 正常。
- **写探针脚本务必 `resolveAuth + injectAuth`**，否则结论全错。

### 53 分钟空转真因（不是登录、不是重复内容）
- 引擎日志「条目计数 2」= 模块检测在该页失败 → `n` 永远 < 目标 20000 → 一直滚到 200 批上限。
- 教训：先确认「条目计数是否与肉眼一致」，再谈速度/重复/上限。

## 二十六、评论区入口破解（2026-09-12，可复用黄金路径）

**结论**：评论在**详情页 SSR**，不需要接口。

| 步骤 | 选择器/URL |
|---|---|
| 列表卡片正文 | `div[role="button"]`（innerText>15，无 href） |
| 点击后跳转 | `/community/gossip-detail/<gid>?egid=..&gid=<gid>`（也有 `/community/feed-detail/<id>`） |
| 评论列表定位 | 在详情页找「子元素中含相对时间（`\d+天前\|小时前\|分钟前\|刚刚\|MM-DD`）最多的容器」= 评论列表 |
| 每条评论内容 | 昵称 / 身份 / 正文 / 时间 / 地区 / 赞数；楼中楼需点「查看全部N条回复」 |

**实现方式**：列表页逐个 `el.click()` → 等 URL 出现 `gossip-detail|feed-detail` → 抓 → `goBack()` → 下一个。
**必须注入 authFile**（profile cookie 陈旧会跳登录页）。
**逐条落盘**（`.jsonl` + 每 5 条写全量），避免长跑中断零产出。

**实测**：推荐频道 30 帖 / 227 评论 / 2m38s（≈11 帖/分）。

### 十七·补 重复率检测（2026-09-12 用户要求，harvest_comments.js）
- 频道内容有上限但可无限下翻 → 靠**详情 URL 去重**统计重复率。
- 判定：本轮点击里「已抓过」占比 ≥90% 且本轮点击 ≥5 → 记一次；**连续 2 轮** → 停止并打 `[需向用户确认]`。
- 落盘用 `.jsonl` 逐条追加 + 每 5 条写全量 `posts_with_comments.json`（长跑中断不丢）。
- 实测推荐频道：150 帖 / 1153 评论 / 15m19s，**全程 0 重复**（没触发上限）。

## 二十七、推荐 vs 职言 是否重复？（2026-09-12 实测，结论：不重复）

| 指标 | 值 |
|---|---|
| 推荐帖 / 评论 | 150 帖 / 1153 评论（15m19s） |
| 职言帖 / 评论 | 150 帖 / 989 评论（12m31s） |
| 详情 URL 交集 | **1 帖（0.7%）** |
| 正文指纹交集 | 1 |
| 首 60 字交集 | 1 |

**结论**：两者**不是包含关系**，各自独立，都要抓。
- 推荐 = 算法挑选的「高讨论度/话题性」内容（大厂 offer 对比、公司爆料、公司印象），带跨频道聚合性质。
- 职言 = 实时信息流（行业新闻、AI 资讯、每日小游戏类帖子），时效性强。

**方法论**：判两个频道是否重复 → 统一用**详情 URL（`gossip-detail/<gid>` / `feed-detail/<id>`）+ 正文指纹**做集合交并，别靠肉眼。

## 二十八、search_center 搜索结果页抓取（2026-09-13 实测，「大疆搜索」）

**URL 形态**：`https://maimai.cn/web/search_center?type=gossip&query=<关键词>&highlight=true`
（`type` = `gossip`(职言交流) / `feed`(实名动态) / 人脉；tab 顺序 `实名动态｜职言交流｜人脉`）

| 元素 | 选择器 / 事实 |
|---|---|
| 排序栏 | `.gossipSort > div.left`(综合排序，**默认带 `highlight`**) / `div.middle`(时间排序) / `div.right`(热门排序) |
| 列表项 | `.searchList ul.list-group > li.list-group-item.cursor-pointer`（**li 无 href**） |
| 卡片文本 | `发布者:<昵称>\n<YYYY-MM-DD HH:mm:ss>\n<正文>\n<N 赞 M 评论>` |
| 列表加载 | **无限滚动**，每滚一屏 +10 条（实测 30 轮拿到 274+ 卡，未见上限） |
| 点卡片 | **开新标签页**（不是同页跳转！）→ `/community/gossip-detail/<gid>?gid=<gid>&egid=<token>` |

**两个坑（必踩）**
1. **点击 = 新标签页**：必须 `ctx.waitForEvent('page')` 接 popup；用 `li.click()`（JS click）**不触发**，要真实点击（`page.mouse.click` 或 locator click）。
2. **详情 URL 缺 `egid` → 404**（"服务器正在紧急搜索它的人脉…"）。所以只能从 popup 里拿真实 URL，**不能自己拼** `gossip-detail/<gid>`。

**搜索配额纪律**：搜索结果页**只加载 1 次**，之后所有操作都在新标签页里做并**立即 close**，避免标签页堆积 + 避免重发搜索请求（风控 ≤1次/30min、≤4次/24h，2026-09-13 当日已用满 4 次）。

**实现**：工作区 `harvest_search_dji.js`（v2）——Stage A 滚动收卡片 → Stage B 逐卡 popup 抓正文+评论 → `popup.close()` + `closeExtras()`；已有记录评论数不足时**自动补抓**（`refilledAt`）；重复率≥90%（每 10 条评估）自动停并打 `[需向用户确认]`。
**评论抓取率**：小帖 100%，大帖（80/49 评论）只能拿到 40%~60%（评论区懒加载 + 楼中楼限制），已尽力展开仍不全——报告里需标注。
> ⚠️ **2026-11-18 补充**：这个 40%~60% 是**引擎 `lib/comments.js` 已尽力展开**的结果，不是随便写的脚本能达到的。自写的简化版 expand 脚本实测只有 **4.8%**（声明 18,650 / 实抓 898）。低于 40% 说明 expand 逻辑有缺陷，不是「正常损耗」。详见 §四十九。

## 二十九、专题 feed 上限攻坚（2026-09-13，「我来爆个料」SxAXPZZ2）

**现状**：专题显示 **145,710 条帖子**，历史抓取仅 9,961（6.9%），远超其他专题。

**已验证的绕行路径（全部失败，别再重复试）**
| 尝试 | 结果 |
|---|---|
| `/topic-detail/SxAXPZZ2/hot`（热门排序） | 显示条数同 145,710；滚动加载**同一内容池**，抽样 995 条与 crtime 已有数据**交集 428 条**；第 3 批起新增率 0% → 触顶 |
| `/topic-detail/SxAXPZZ2`（默认） / `/new` | 与 hot/crtime 同池 |
| `since/until` 时间窗口分批 | 2026 窗口 9,955 + 2025 窗口 +6 → 窗口只是**过滤**已加载内容，**不能延长触达** |
| 加大 rounds / 降延迟 | 无效（旧结论） |

**发现的分页接口（未打通，留待后续）**
- 页面滚动实际发出：`POST https://maimai.cn/community/topic-detail/<id>/<sort>`
  - header `content-type: text/plain;charset=UTF-8`，另有 `x-deployment-id`
  - body：`[{"id":"SxAXPZZ2","page":2,"sort":"hot"}]` ← **有 page 参数，理论上可深翻**
- 在页面内 `fetch()` 复刻该请求 → 返回的是 **SSR HTML（Next.js RSC 场景）**，非 JSON；说明需要额外的 RSC/Next-Action 头或走 Playwright `page.request` 复用完整 header。**未验证 page 上限**。
- 下一步思路：捕获真实响应体（content-type 可能是 `text/x-component`，非 json——上一版监听器只收 json 所以没抓到），确认形态后再决定直连翻页 vs 继续滚动。

**滚动侧待复核**：本专题历史"13~27 轮触底"多次可能是加载慢误判。复核任务参数：
`scroll={rounds:2500, adaptive:true, delayMinMs:300, delayMaxMs:1200, maxIdleRounds:25, loadWaitMs:8000}` + `extract.dupStop.enabled=false`（关掉重复自动停，避免早停）→ 看能否越过 1 万。

### 二十·补 复核结果与踩坑（2026-09-14 凌晨，务必看）

**结果**：跑到 **第 68 批**（≈1,360 轮滚动）仍未触发触底（`maxIdleRounds:25` 的高度静止条件未满足）→ 说明「1 万上限」不是硬上限，历史早停确实是**加载慢误判**。

**踩坑（重要，代价 1h20m）**：`dupStop.enabled=false` 时，**普通滚动分支没有任何中间落盘点**——数据只在循环结束后的 `extractAll` 一次性提取。中途 Stop 掉任务 → **全部成果丢失**，`data.json` 仍是旧的。
→ **指令：长跑一律不要关 dupStop 又不给落盘点**；要么保留 dupStop（顺带每批打新增率日志），要么用下一条的引擎修复。

**引擎已修（2026-09-14）**：`lib/pipeline.js` 普通滚动分支加两件事：
1. 每批打印 `· 条目计数 N（第 K 批）`（进度可观测，不再瞎等）；
2. 每 5 批执行一次 `extractAll` 并写 `output/<任务>/data.partial.json`（含 `来源` 字段），日志打 `· 中间快照已保存 N 条`。
中断后可用 `data.partial.json` 恢复：与 `data.json` 按 `_text[:150]` 去重合并即可。

## 三十、触底判定修复（2026-09-14，用户报「页面显示无更多内容但引擎说没到底」）

**根因（两个独立 bug，都会造成误判）**

1. **重复检测采样点错在「列表头部」** ← 真凶
   - `pipeline.js` 每批滚动后会 `window.scrollTo(0, 0)` 回到顶部，随后「重复检测」却取 `children.slice(0, 400)` 采样。
   - 结果：采到的永远是**早已见过的头屏** → `新增率 = 0%` → 连续 3 批 → 判定「内容已抓过」提前停止。
   - **这就是历史上多次「13/20 轮触底」的真因**——不是加载慢，是采样位置错。
   - 修复：改取**尾部样本** `all.slice(-400)`（代表新加载内容）。
2. **触底判定只看 `document.body.scrollHeight`**
   - 站点已显示「没有更多内容」时，DOM 仍可能因骨架屏 / 相对时间刷新 / 图片加载而持续改变高度 → `idle` 永不累积 → 真到底也判不到 → 无限滚。
   - 修复（`lib/interact.js` autoScroll）：新增两路信号
     - ① **底部文案**：页面 innerText 尾部 400 字命中 `没有更多内容|无更多内容|没有更多了|已加载全部|已经到底|到底了|没有啦|已到底部`，**连续 2 轮**才算（防列表中间的「加载更多」误触）
     - ② **条目计数稳定**：调用方传入 `countFn`；同一计数**连续 4 轮不变**即判触底
   - 返回 `{stalled:true, reason:'end-marker'|'count-stable'}`，日志带原因。

**实现要点**：`pipeline.js` 定义 `countNow = locateModule + detectItems`，同时传给 `autoScroll({countFn})` 与每批的 `n` 计数（避免重复定位）。

**验证（热榜，15 条）**：`/community/hot-rank`，目标 5000 条 →
日志 `[滚动到底：条目计数连续 4 轮保持 15 条不变（第 5/20 轮）]` → 停止 → 提取 15 条 ✓。不再出现「跑 68 批不停」或「3 批误判重复」。





## 三十一、评论采集 vs browser-skill：选档与两个静默失真（2026-11-09）

**背景**：用户要求对比 `browser-skill`（bsk）抓取与本引擎的评论方案，有优化就更新技能。结论是**不替代、要分档**，并修掉两处"漏了但没人知道"的缺陷。

### 22.1 为什么 bsk 不能替代引擎做评论批量

| 维度 | 引擎 `lib/comments.js` | browser-skill（bsk） |
|---|---|---|
| 登录态 | 自己的持久化 profile（`profiles/<host>`） | 用户**真实已登录** Chrome（扩展 + daemon） |
| 驱动方式 | 一条命令无人值守跑完 | agent 逐步调用，每步一次 CLI 往返 + `--context` |
| 吞吐 | 实测约 **11 帖/分**（30 帖/227 评论/2m38s） | 单篇 3~10 次往返；几十篇即数百次，人工时间不可控 |
| 断点续抓 | `.jsonl` 逐条追加 + `appendExisting` | 无内建落盘，靠 agent 自己记 |
| 影子树/iframe | 2026-11-09 起可穿 open shadowRoot；iframe/closed 树不行 | refs 可定位 iframe / shadow-root 内元素 |
| 无 href 的卡片 | 不行（依赖 `_link`），会打印跳过 | 可以（`click` 卡片后读详情） |
| 人工验证 | 有头窗口等人扫码，超时退出 | `cooperate`/human-help 原生支持 |
| 定时/可复现 | 任务 JSON 就是契约，可反复跑 | 会话态，不可复现 |

**定档（已写进 SKILL.md §3.4.1）**：A 引擎直采（默认，有 `_link`、10~200 篇）→ B 引擎跑完后只对低覆盖大帖上 bsk 补 → C bsk 全程（无 href / closed shadow / 需人工验证 / ≤30 篇）。

**红线**：① bsk 不做 >30 篇批量；② 引擎不做首次探路（看不见页面）；③ 两者不能同站并发（引擎持久化 profile 独占，bsk 动的是主浏览器）。

### 22.2 缺陷 1：影子树里的展开控件永远点不到（F2b）

- **症状**：候选恒 0，一轮「DOM 未增长」即判收敛，评论少抓且零告警。
- **根因**：`clickRound` 用 `document.querySelectorAll` 收候选，进不去 shadow root；且「最内层」判定用 `el.contains(other)`（不跨影子边界）、点击校验只比 `ev.target`（影子内点击在 document 上被重定向成宿主）、上轮标记清理也用 `document.querySelectorAll('[data-dsh-…]')`（影子内标记清不掉 → 无限加载按钮只生效一次）。
- **修法**：递归 `walk(document)` 收集；`containsDeep` 补 shadowRoot 包含；校验补 `ev.composedPath()`；清理改为遍历已收集的 `all`。
- **验证**：`test/comments-selftest.js` 12d → `clicks=2 / clickFails=0 / 评论块 1+2`。

### 22.3 缺陷 2：评论覆盖率没有分母（F2c）

- **症状**：日志只有「评论 N 条」。而本章 §二十六 早就实测「大帖只能拿 40%~60%」—— 交付时看不出来，等于静默失真。
- **修法**：`scrapeComments` 抽 `stats.claimCount`（只认**整段就是** `N 条评论`/`评论 N` 的短元素，正文里的「这 3 条评论」不算，已用 12c 用例锁住）；`harvestComments` 逐篇打印「页面声称 N / 覆盖 X%」，`<70%` 且声称 ≥5 时打 ⚠ 并计 `lowCoverage`；收尾给 `coveragePct`。
- **阈值依据**：小帖接近 100%、大帖 40%~60% → 70% 是"小帖全绿、大帖报警"的分界，不是要求大帖 100%。
- **纪律**：`lowCoverage > 0` 时**不许静默交付** —— 先 `expandIdleRounds: 4~5` 重跑；仍不够就 B 档 bsk 补，并在结论里注明哪几帖评论不全。

### 22.4 顺带修掉的过期文档

SKILL.md §8 曾把「多级展开漏评论」列为**未修**并建议调大 `expandIdleRounds`——实际 2026-10-25 task-7 已修，自测 `多级展开: clicks=2 / DOM 评论 8/8` 可证。该条已改为"已修复"，避免下次有人按过期建议白调参数。

**回归**：`node test/comments-selftest.js` **68/68 PASS**（原 64 + 新增 4）；`lib/*.js` `node --check` 全通过。

### 22.5 P0/P1/P2 落地（2026-11-09 晚，P2 为止）

**P0 · 点卡片进详情（`detailEntry`）**——脉脉评论终于能进 A 档
- 触发条件：`links` 为空且 `detailEntry !== 'link'`。`auto` 是默认值，所以脉脉零配置即可用。
- 循环：`clickCardAt(page, sel, idx)` 在**页面上下文**按索引重查可见卡片再点（回退/重排后 handle 必失效，索引是唯一稳定身份）→ `waitUrlChange()` 每 200ms 轮询 `page.url()` 直到命中 `detailUrlPattern` → `expandComments` → `scrapeComments` → `page.goBack()` → 回列表点第 idx+1 张。
- 保护：连续 5 张点不动就停（提示检查 `clickCardSelector`/`detailUrlPattern`）；`guard = max(maxPosts*3, maxPosts+10)` 防死循环；`stats.cardCount / clickEntryFails` 可事后核。
- 实测（离线夹具，4 张卡）：`added=3 / cardCount=4 / clickEntryFails=0`，每篇 3 条评论。

**P1 · 补抓（`refill`）**——修正上一版文档的错误承诺
- 事实核对：`appendExisting: true` 只做 `seen.has(url) → duplicated++`，**从不更新记录**。所以「bsk 补完把数补回」在旧代码里根本做不到。
- 修法：`seen` 由 `Set` 改 `Map(url → 下标)`；已存在记录在 `refill: true` 且**新抓评论更多**时原地覆盖，写 `refilledAt / refillFrom`，计 `refilled / refillGained`。只有更全才覆盖——避免把好数据改坏。
- 实测：首轮 `maxCommentsPerPost: 1` 只存 1 条 → 二轮 `refill: true` 刷成 3 条，`refilled=2 / refillGained=4 / added=0`。

**P2 · 按价值挑详情页（`sortBy`）**
- `index`（默认，零行为变化）| `engage`（赞 + 转×2 + 评×1.5，与 `x_opinion` 口径一致）| `textLen`（`正文/content/text/_text` 长度）。
- 同分用原始下标做次键——**不靠 V8 排序稳定性**，显式写死。
- 注意：脉脉记录只有 `_idx/_text/时间/正文/来源`，**没有互动数**，所以脉脉实际可用的只有 `textLen`；`engage` 是给 X 这类带四项互动数的记录准备的。

**契约兼容做法（可复用的套路）**：`normalizeCommentOpts` 的 14 键被自测 `deepStrictEqual` 钉死，直接加键会炸。解法是「契约不动 + 扩展键白名单」：默认值放 `EXT_DEFAULTS`（`withDefaults` 合并），任务值由 `extendCommentOpts()` 从 `extract.comments` 挑出并入。好处是**不配这些键时行为与旧版逐字一致**，坏处是调用方必须记得走 `extendCommentOpts`（pipeline 已改）。

**回归**：`node test/comments-selftest.js` **72/72 PASS**（68 + 13a~13d）；新增夹具 `test/comments-click-fixture.html`。

## 三十二、API 优先原则（2026-11-09 牛客实测，优先级高于浏览器渲染）

**结论：站点有公开 JSON API 时，抓 API 比渲染页面快 10 倍以上，且不受 DOM 改版影响。这是探路阶段应优先尝试的路径。**

### 23.1 如何发现 API（1 次 Playwright 即可）

```js
page.on('response', async r => {
  const u = r.url();
  if (!/gw-c\.|api\./.test(u)) return;
  if (/\.(js|css|png|jpg|svg|woff2?)/.test(u)) return;
  let body=''; try { body = await r.text(); } catch(e) { return; }
  console.log(r.status(), body.length, u);
  console.log(body.slice(0,300));
});
await page.goto(url);
await page.waitForTimeout(5000);
// 滚动几轮触发分页请求
for (let i=0;i<5;i++){ await page.mouse.wheel(0,3000); await page.waitForTimeout(2500); }
```

筛选信号：响应体 > 5KB 且 JSON、URL 含 `list|page|feed|query|search`。

### 23.2 牛客实测参数（可直接复用）

| 用途 | 端点 |
|---|---|
| 公司搜索 | `POST https://gw-c.nowcoder.com/api/sparta/pc/search`，body `{"query":"腾讯","type":"all","page":1}` → `data.records[]` 里 `rc_type===205` 的 `entityDataId` 即 companyId |
| 评价列表 | `GET .../experience/company/evaluation/list?companyId=153&pageNo=1[&tagId=1659]` → `data.total/totalPage/records` |
| 维度 tag | `GET .../experience/company/evaluation/tag?id=153` → `data.result[]` 含 `{id, word, count}` |

**必须的 header**：`x-requested-with: XMLHttpRequest`、`Referer: https://www.nowcoder.com/`、UA。

### 23.3 三个坑（都实测踩过）

1. **搜索接口只接受 POST**。GET 返回 `{"success":false,"msg":"Request method 'GET' not supported"}` —— 不是 400 而是 200+JSON，容易误判成参数错。
2. **shell 传中文 body 会 UTF-8 损坏**（curl `-d '{"query":"腾讯"}'` → `Invalid UTF-8 middle byte 0xda`）。用 Node `fetch` + `JSON.stringify`，别用 shell 拼 JSON。
3. **列表有匿名上限**：`tagId` 过滤时自报 total 68，实际翻完仍只有同一批 91 条去重 —— 说明 API 对未登录请求做了截断。**报告里必须写实际拿到多少，不能引用 total。**

### 23.4 其他求职站可达性（2026-11-09 实测）

| 站点 | 状态 | 结论 |
|---|---|---|
| 牛客 nowcoder.com | ✅ 公开 API，无登录，16 家公司 6,925 条 | **首选第二渠道** |
| 职友集 jobui.com | ⚠️ 200 但正文 XHR 懒加载，SSR 只给页头 | 成本高、口碑价值低，放弃 |
| 看准网 kanzhun.com | ❌ 301 跳转到婚恋站点（域名已易主） | 不可用 |
| BOSS 直聘 zhipin.com | ⚠️ 已被风控标记（见 §一） | 谨慎 |
| 脉脉 maimai.cn | ✅ 需登录 + 过滑块，数据最丰富 | 主力渠道 |

### 23.5 口碑分析的词表陷阱（2026-11-09）

朴素正负词表会把下列句子判错，必须加 override：

| 原文 | 朴素判定 | 正确 | 修法 |
|---|---|---|---|
| 领导重视不会甩锅 | 负（命中「甩锅」） | 正 | `POS_OVERRIDE` 含 `不会甩锅\|不甩锅\|不PUA` |
| 加班可享 1.5 倍薪资 | 负 | 负（但归强度不归薪资） | 专门分支：`加班.*倍薪` → 只记强度负 |
| 优秀人选全部被干掉 | 正（命中「优秀」） | 负 | `NEG_OVERRIDE` 含 `被干掉\|被裁\|被优化` |

落点：`F:\despseekharness\crawler\polarity_lib.js` 的 `clausePolarity()`。改完必须跑 6 条单测（`node -e` 内联即可），全 PASS 再重跑分析。

### 23.6 双渠道结论分歧是信号，不是噪声

同一家公司同一维度，脉脉与牛客可能给出相反结论（携程薪资：脉脉 1.54 vs 牛客 3.13）。

- **脉脉 = 在职员工视角**，比较基准是头部互联网同侪 → 说「相对低」。
- **牛客 = 校招/面试者视角**，比较基准是同龄 offer 与其他行业 → 说「绝对值够用」。

**报告里必须并列两渠道并解释人群差异**，不能取平均掩盖。

## 三十三、站点规则分册化 + 有头启动器（2026-11-10 用户要求，已落代码）

### 24.1 为什么要分册

用户要求：「以后使用 web-analysis-ai 时，可以先确认抓取规则和方法，再执行；没有的媒体则探索并记录」。

旧问题：68KB 的 EXPERIENCE.md 按时间线堆，站点细节散落各处，采集前没法快速查到「这个站该怎么抓」。

新结构：`sites/<host>.md`，一站一册，含五段固定内容——连接方式 / 关键接口 / 风控信号 / 节流参数 / 已知坑。

**SKILL.md §1.0 已设为最高优先级前置检查**：采集前必查分册；无分册走探索模式，跑通后必须补建分册。

### 24.2 有头启动器 lib/headed.js

统一封装「有头 + 窗口在屏幕内 + 立即置底」三件事。所有需要浏览器的采集统一调用 `launchHeaded()`，不要各自写 `launchPersistentContext`。

**踩过的坑**：`win_bottom.ps1` 第 1 行写成了 `> 把指定标题...` —— PowerShell 把 `>` 当重定向符，导致 `param()` 被当命令执行，脚本一直静默失败（调用处有 `catch(e){}` 吞掉）。改成 `#` 注释后才生效。

**窗口标题区分**：自动化浏览器是 `Google Chrome for Testing`，用户主浏览器是 `Google Chrome`。置底按标题精确匹配，不会误伤主浏览器。

**屏幕外窗口是错的**：我一度用 `--window-position=-32000,-32000` 想让窗口「不出现」，结果用户点任务栏都看不到。正确做法是放屏幕内 + 置底。

### 24.3 风控熔断必须是终止信号

用户借 agent-reach 的原则：遇风控立即停，不重试、不换账号、不换后端。

落代码：`RiskControlError`（带 `requiresHuman: true`）+ `attachRiskWatch()`。捕获后**抛出终止整个任务**，不能在循环里 `continue`。

**为什么重要**：风控基于账号+设备+IP 的历史行为累积。本轮实测——首轮 47 篇以 2.5 秒间隔连跑，第 48 篇起全部 461，且账号被标记到需要人工扫码才能恢复。继续重试只会加深标记。

### 24.4 自动学习污染 notes 的 bug（已修）

`pipeline.js:899` 旧逻辑每次运行都往 playbook 的 `notes` 追加「自动学习（N 条样本）」，脉脉 playbook 累积到 38 条噪声（715 字）。

修法：`notes` 只保留人工内容，自动学习信息改存 `learnedAt` / `learnedSamples` 独立字段。`buildPlaybook` 同时保留 `websiteRules` / `knownIssues` / `antiBot.throttle` 等手写字段，不被覆盖。

### 24.5 正文为空先怀疑风控

小红书首轮 33/47 篇正文为空，我一度怀疑选择器失效。真因是**那些页面其实是验证码页**。

**下次自检**：正文为空时，先看 `page.url()` 是否含 `website-login/captcha`、搜索 API 状态码是否 461，再怀疑选择器。

---

## 三十四、Windows 本机操作三坑（2026-11-12，技能仓库化时实测）

### 34.1 技能内目录 `mv` 报 Device or resource busy

**现象**：`mv analyses/btc-analyst topics/btc-analyst` 在任意 cwd 下都报 `Device or resource busy`，即使没有终端 cd 在里面。

**根因**：`.claude/skills/web-analysis-ai` 是符号链接，且有 node.exe / chrome.exe 进程持有该目录下的文件句柄（本机常驻多个 node 进程）。Windows 不允许移动被持有的目录。

**对策**：改用 `cp -r` 复制 → 校验文件数一致 → `rm -rf` 原目录。不要反复重试 `mv`。

**验证**：`find 新目录 -type f | wc -l` 与源目录一致，再删源。

### 34.2 git 走 HTTPS 报 Connection was reset / 443 超时

**现象**：`git fetch/push` 报 `Recv failure: Connection was reset` 或 `Failed to connect to github.com port 443 after 21094 ms`，但同一时刻 `curl https://github.com/` 返回 200、`gh api user` 正常。

**根因**：**HTTP/2 连接被中间设备重置**。git 默认协商 HTTP/2，curl 走 HTTP/1.1 所以不受影响。

**对策**：仓库级固定协议版本，一次解决：
```bash
git config http.version HTTP/1.1
```
之后 fetch/push 全部正常，无需代理。

**判断要点**：curl 通但 git 不通 → 先怀疑 HTTP/2，不要浪费时间查代理/凭证/DNS。

### 34.3 含 shell 变量的删除命令被内置安全校验拦截

**现象**：`S=/path; mv "$S/analyses/x" ...` 这类含变量的复合命令被 Claude Code 内置安全检查拒绝，报 "Permission for this command was denied by a built-in Claude Code safety check"，理由是变量未展开时可能退化为 `rm -rf /`。

**对策**：分步执行，每次一个操作，路径写字面绝对路径不使用变量。不要试图拆分绕过（同一检查仍会命中）。

**边界**：这条限制只影响「删除/移动」类危险命令，普通读写和 `node` 执行不受影响。

### 34.4 Chromium profile 膨胀 95% 是缓存

**现象**：`profiles/` 三个目录合计 1.1 GB（x.com 599M / maimai.cn 436M / unified 69M）。

**根因**：持久化 profile 目录（`chromium.launchPersistentContext` 的 `userDataDir`）是完整的 Chromium 用户数据目录，**Cache / Code Cache / Service Worker 会随每次运行无限增长**。真登录态只在 `Default/Network/Cookies`（约 28KB）+ `Local Storage` / `IndexedDB`。

**可安全删除（纯缓存）**：`Default/Cache`、`Default/Code Cache`、`Default/Service Worker`、`GPUCache`、`GrShaderCache`、`ShaderCache`、`DawnGraphGPUCache`、`DawnWebGPUCache`、`component_crx_cache`、`optimization_guide_model_store`、`WasmTtsEngine`、`CertificateRevocation`、`BrowserMetrics*`、`segmentation_platform`。

**必须保留**：`Default/Network/`、`Default/Local Storage/`、`Default/IndexedDB/`、`Default/Storage/`、`Default/Preferences`、`Default/Login Data`。

**前提**：删之前先关掉所有 chrome.exe（本机常有 Playwright 残留进程）。删完重跑一次采集验证登录态仍在。

**建议**：清理后约可回收 900MB。后续可加定期清理，但**必须先确认无 chrome 进程占用**。

---

## 三十五、产出分析的统计口径坑（2026-11-12，脉脉/牛客/小红书三专题实测）

### 35.1 站点自报计数 ≠ 实抓样本统计

**现象**：牛客接口返回的 `tags` 是**全站标签计数**（每家公司一整站），我们只抓到 7,001 条中的一部分（覆盖 4.3%~18.6%）。若直接拿 tags 数除以实抓条数，会得到「工作强度占比 34.9%」这类看似成立、实则分母错位的数字。

**根因**：标签计数由站点按公司维度累计，与分页抓取范围无关。携程那行标签占比超过 100%（139.8%/144.2%），就是分母不一致的直接证据。

**对策**：口径分开写——「站点全站标签分布」只做公司间横向参照；「实抓样本统计」必须自己从 `records` 里算。两个数字**不可合并、不可相互校验**。发现任何占比 >100%，立即判该字段分母异常并弃用。

### 35.2 覆盖率必须现算，不报覆盖率就是抽样骗局

**现象**：站点 `total` 动辄上万（腾讯 14,390），实抓只有 622。若直接汇总，会把「抓到的 622 条」当成公司的全样本。

**对策**：每个渠道产出分析前先算 `fetched / claimedTotal`，并在报告顶部写清覆盖率。低于 20% 时结论措辞限定为「站点标签层面」或「抓取子集」，禁止用「该公司员工普遍……」句式。

### 35.3 标题正则不是情感分析

**现象**：小红书只采到标题 + 点赞，用正则命中「高利贷/避雷」后写成「负面 19.7%」。

**根因**：标题用词与正文立场可以相反（「被高利贷坑了？看这篇」是科普而非控诉），且无正文无评论时无法校正。

**对策**：产物里一律命名为「标题倾向（关键词命中）」，并在表下注明「非情感模型」。真正的极性分析必须拿到正文，走子句级词表（见 §极性分析相关章节）。

### 35.4 先探查结构再写解析，别猜字段

**现象**：小红书列表文件是 `{count, items}` 而非数组，解析函数返回 undefined，统计出 0 条且不报错。

**对策**：新数据源第一次跑分析前，先跑一个只打印 `keys / 样本前 500 字符` 的探查脚本（一次性，用完即删），确认顶层结构与数组字段名。解析函数统一用兼容取值 `Array.isArray(j) ? j : (j.data || j.items || j.posts || j.records)`，并在条数为 0 时 `console.warn` 而不是静默通过。

### 35.5 自报数据只能看相对排序，不要跨维度合成单一排名

**现象**：脉脉薪资与工时都是用户自报，前者含股票估值、后者双向偏差；若合成「综合性价比榜」，误差会被放大成结论。

**对策**：两个维度各自排行，交叉观察只写「现象」不写「评分」。样本门槛写进产物（如工时 ≥30、薪资 ≥20），并注明小样本（n<40）名次不稳。

### 35.6 分析脚本入仓、一次性脚本即删

**对策**：确定性统计写成可复跑脚本（`topics/analyze_topics.js`），输出目录用环境变量可覆盖（`WA_OUT`），脚本随技能入库保证其他机器可继承；探查脚本（`*_inspect.js`）用完立即删除，不留工作区垃圾。

**Why**：结论可复现比结论本身更重要——口径被质疑时，重跑一次就能自证。

---

## 三十六、职友集 jobui.com 风控规则复核（2026-11-14 实测，推翻旧分册）

> **本节优先级高于 `sites/jobui.com.md` §二**。分册写于 2026-11-10，其中
> 「公司页 / 薪资页 ✅ 无风控，可无限取」「风控后 40-60s 可恢复」两条**已被证伪**，
> 后续以本节为准（站点分册待用户确认后再改）。

| 场景 | 现象 | 对策（已实现 / 下次怎么做） |
|---|---|---|
| 批量采岗位细分薪资 | 2026-11-13 连续 26 次请求 `/company/<id>/salary/j/<岗位>/` 后，**整站**（含公司页）全部跳 `/tips/valid.php`；9min、20min 探测未恢复，次日 10:20（约 **19 小时**）仍跳验证码 | 风控按 **IP + 会话历史累积**，不是单接口限流。一旦触发会**扩散到全站**，且冷却远不止 40-60s。默认按「≥6h 不再自动重试」处理；恢复条件是换 IP / 新浏览器会话 / 人工过验证码，不是干等 |
| 判断「是否已解封」 | 直接请求只看到 **HTTP 302 + 空 body**，若只看状态码 200 或只查 body 关键词会**误判为已解封**；实际 302 → `tips/valid.php?...` → 200 `<title>验证码验证</title>` | **必须跟随整条重定向链**，把 `Location` 里出现 `/tips/valid.php` 当作主风控信号，再看最终 200 的 title/body。已固化到 `crawler/lib/jobui-guard.js#detectRisk`（检查 chain 而不是只看 final body） |
| 跑采集脚本前 | 以前靠人记「间隔 ≥25s」，一旦被标记仍会硬跑，加深 IP 标记 | **机器层已落地**：`crawler/lib/jobui-guard.js` + `crawler/jobui_preflight.js`；`jobui_collect.js` / `jobui_job_collect.js` / `jobui_resolve_ids.js` / `jobui_resolve_more.js` / `jobui_dump_candidates.js` **全部在入口调用 `preflightOrExit()`**。冷却期内直接 `exit(2)`，连探测都不发。状态持久化在 `output/jobui/_risk_state.json` |
| 遇风控后的动作 | 曾试图「隔几分钟再试」「换接口继续」 | **风控 = 终止信号**（§24.3）：立即停，不重试、不换账号、不换后端。本项目 guard 命中即 `markBlocked()` 写状态并抛 `RiskBlocked`，调用方必须终止 |
| 搜索接口 `/cmp?keyword=` | 连续 2 次即触发；加「子品牌过滤」反而把字节跳动正确主体「北京抖音信息服务有限公司」排除 4 次 | 间隔 **≥25s**、单批 **≤6 次**、结果**直接取第 1 条不加过滤**；ID 写进 `output/jobui/_ids.json` **永久复用**（已有 34 个），之后只走公司页 |

### 36.1 现象 → 根因 → 修法（完整推理）

- **现象**：26 条岗位细分薪资采完后全站验证码；按旧经验「40-60s 冷却」等待并重试无效，19 小时后仍未恢复。
- **根因**：把「搜索接口有验证码」误解成「只有搜索接口有验证码」。实际站点对 **IP 的请求密度**做累积评分，跨接口共享；岗位页连发 26 次把分数打满后，风控升级为全站跳转。同时旧探测代码不跟随 302，导致「302 空 body」被当成正常响应，掩盖了真实状态。
- **修法**：① 探测改为跟随重定向并检查整条链；② 风控状态持久化 + 6h 冷却；③ 所有采集脚本入口强制 preflight；④ 单批请求上限 20 次、岗位页间隔 ≥12s、搜索 ≥25s；⑤ 熔断即停。
- **保留的正确策略**：搜索 ID 一次永久缓存（34 个 ID 已在库），这是唯一能长期绕开搜索风控的办法。

### 36.2 下次如何验证「已避开」

```bash
cd F:/despseekharness/crawler
node jobui_preflight.js          # exit 0 = 可用；exit 2 = 仍被风控，禁止采集
node jobui_collect.js 携程        # 被封时应立刻打印 guard 拦截信息且不发任何请求
```

**命中判据**：被封时 `jobui_collect.js` 首行输出 `[jobui-guard] 职友集仍处于风控，禁止采集` 且无后续抓取日志；解封前不要 `--reset`（`--reset` 仅在换 IP / 人工过验证码后使用）。

---

## 三十七、脉脉评论采集的两个结构性坑（2026-11-14，已落机器层）

| 场景 | 现象 | 对策（已实现 / 下次怎么做） |
|---|---|---|
| 四大专题「按公司优先」抓评论 | 用正文 + 发帖人 identity 匹配目标公司，242 帖只命中 1 家，公司优先队列形同虚设 | 根因：`lib/sites/maimai.js#collectPosts` 只保留 6 个字段，**丢掉了 RSC 的 `title`**，而公司印象/工时/薪资专题的 `title` 恰是「评价对象公司名」（「中兴通讯印象 · 能源 · 3年以上」）。已在项目侧 `crawler/lib/comment-harvest.js#collectPostsRich` 自行拦截 RSC 保留 `title/time/has_comments/likes/ip_loc`，**不改技能共享引擎**；`lib/company-priority.js` 对 title 命中给最高权重。补上后 802 帖命中 10 帖（联友/明略/贝壳/沃尔玛/瑞幸） |
| 话题列表卡片判断「有没有评论」 | 卡片上的「评论 2」被当成评论数，点「评论」只弹输入框，据此误判「话题帖都没有评论」 | 那个数字是**点赞数**。列表卡片无 href、无真实评论数。唯一可信来源是 RSC 帖对象的 `cmts` 字段，配 `id/egid` 直接拼 `gossip-detail` 详情页。实测公司印象 62.2% 的帖有评论、职言 78.8% |
| 评论清洗规则验证 | 首版在 53 条小样本上「只剔 4 条、无误杀」，换真实批次后漏掉 4 类噪声：`<dref ...>` 站内标签、`ã€‚/ðŸ™` mojibake、「求内推/求推/有岗位吗」求职搭话、`taou.cn` 活动广告 | ① `normalize()` 剥 `<...>` 标签并**去掉全局 UI 词替换**（会把正文里的「评论/分享/赞」删掉）；② 乱码用 Latin 扩展字符集判空；③ 求职噪声只在「短句 ≤24 字且不含实质信息词」时剔除（长评论提到内推要保留）；④ 广告词「领取」必须带宾语，否则误杀「领取退休金」。已固化到 `crawler/lib/comment-filter.js` |
| 清洗误杀率核对 | 用对象引用 `Set` 比对 keep 与原始数组，因 `filterComments` 返回的是新对象，`has()` 恒 false，把**全部评论**打印成「被剔除」，差点误判规则严重误杀 | **必须用规范化后的文本做集合比对**（`F.normalize(c.text)`），不能用对象引用。核对脚本见 `reclean_comments.js` 的验证逻辑 |

### 37.1 评论到底能不能用于公司打分

**能，但评论的价值是「增量」而非「重复正文」**。实测保留下来的有效评论里，正文完全没有的信息包括：
> 「现在贝壳财务已经这么轻松了吗？当年…我们财务部一年流动人数得有二十人，太累了，晚上干到八九点钟是常态，月初结账一定熬到十二点…大量裁员，自己努力淘汰自己」

以及「算法岗平均每天大概几点能下班？」「武汉这家公积金忽略不计，试用期工资打八折」。所以评论可提供**反驳正文、补充具体工时/薪资/裁员细节、岗位差异**三类证据。但必须带 `commentQuality = 有效/原始` 与样本充足度标记：`crawler/reclean_comments.js` 输出的 `company_evidence.json` 按公司聚合，并标注 `sampleLevel`（<5 条 insufficient、5-9 条 thin、≥10 条 ok），对齐「<10 条不得给 A」的四维规则。

### 37.2 下次如何验证已避开

```bash
cd F:/despseekharness/crawler
node reclean_comments.js v4      # 用最新 filter 重洗 + 生成公司评论证据清单
```
命中判据：`report.json` 里 `filterVersion` 为 2026-11-14 版；抽查「求内推」被剔、「领取退休金」长讨论被保留、`company_evidence.json` 每家带 `sampleLevel`。

---

## 三十八、小红书详情「累计总量」风控（2026-11-14 实测，补充分册）

| 场景 | 现象 | 对策（已实现 / 下次怎么做） |
|---|---|---|
| 分诊补抓小红书详情 | 按分册「18 篇连续 @9s 安全、单批上限 18 篇」执行：47 篇 @9s，**每 18 篇暂停 60s 分 3 批**，仍在第 48 篇触发 461 / 验证码跳转 | **累计总量也敏感**，不是只有「连续速率」。分批 + 60s 短暂停不足以解除标记。已把「单日累计 ≤36 篇、或批次间暂停 ≥30 分钟」写进 `sites/xiaohongshu.com.md` 与 `TODO.md`；`xhs_detail_refill.js` 保留 461 立即熔断分支 |
| 补抓脚本设计 | 直接复用 `xhs_api.js detail` 会**覆盖既有 jsonl**、且从单个搜索文件头部重抓已抓过的笔记 | 新建 `crawler/xhs_detail_refill.js`：跨所有 `s_*.json` 汇总 → noteId 去重 → 排除 `details/*.jsonl` 已抓 → 按「标题命中目标词 +3 / 互动≥1000 +2」分诊打分 → 追加写 `refill_YYYYMMDD.jsonl`，逐篇落盘，中断不丢 |

### 38.1 现象 → 根因 → 修法

- **现象**：候选池 1,419 篇、分诊后可补 699 篇；实抓 47 篇 / 460 条评论后第 48 篇 461。
- **根因**：旧分册把「47 篇被封」归因于间隔只有 2.5s，误以为把间隔提到 9s 并分批就安全。实际账号/IP 的详情请求**按时间窗累计计数**，60s 暂停不重置窗口。
- **修法**：① 认累计上限，单日 ≤36 篇；② 熔断即停（本次 47 篇后立刻停，没有重试，登录态未进一步受损）；③ 覆盖率目标从「15%+」改为「按天分批推进」，单轮不硬冲。
- **结果**：详情 118→168 篇（5.5%→7.8%）、评论 544→1,034 条。

### 38.2 下次如何验证已避开

```bash
cd F:/despseekharness/crawler
node xhs_detail_refill.js --dry            # 只看分诊候选，不启浏览器
node xhs_detail_refill.js --max=36 --batch=18   # 单日 ≤36 篇
```
命中判据：日志出现 `DONE 36 篇` 且没有「风控/登录态中断」；若出现 461 应立即停，不要 `--reset` 或换账号重试。

---

## 三十九、牛客记录的异构正文路径导致「污染率假信号」（2026-11-14）

| 场景 | 现象 | 对策（已实现 / 下次怎么做） |
|---|---|---|
| 清洗牛客内推软文 | 第一版把 4,012/7,001 条判为「无正文」，得出**软文率 71.5%** 的惊人结论；核对后发现是字段路径写错，不是数据脏。**注意：分册「坑 5」其实已记 contentData.content，但没写有两条路径，且本次执行前没读分册 → 属于「本可避开的坑」，已补全分册并强化触发条件** | `contentType=74` 的正文在 `momentData.content`，**`contentType=250` 在 `contentData.content`**（约占一半）。修 `textOf()` 后无正文 0 条，真实软文率 **83/7,001 = 1.2%**。写解析前必须先按 contentType 分组抽样，别猜字段（呼应 §35.4） |
| 「贝壳 131 条大量内推软文」的历史结论 | 那批在 `output/nowcoder_recheck/`，`records` 里 `content` 本就为空，根本无法判断是不是软文 | **结论来源是错的**：recheck 批次只有 id/title/likes/comments，无正文。以后引用「某公司口碑被软文污染」必须指明具体数据文件与正文非空率，不能凭印象 |
| 软文规则的误杀 | 用昵称含「求职/招聘/校招」判批量账号，误杀了真实长文；用 `STRONG` 命中判广告，误杀了长篇体验里偶尔出现的「扫码」；用「实习」做招聘语境词，误杀了「实习期间七点下班正常吗」 | 三条修正：① 批量账号词收紧为 `内推站\|offer站\|内推官\|名企内推\|猎头\|岗位推送`；② `STRONG` 命中但文本 >150 字且含实质体验词时**不判广告**；③ 招聘语境词去掉「实习/base/面试通知」，实质体验词补「下班/电脑/设备/几点/正常吗」。最终 `crawler/clean_nowcoder_spam.js` 剔除 83 条，抽查全部为内推码/专栏/招聘贴 |
| 旧评论「不可用」其实能复活 | 三个历史目录共 601 帖 / 6,140 条整块字符串评论被判定不可用于打分 | 记录里**保留了 `gossip-detail` URL（含 id + egid）**，可直接用新链路 `harvestPostComments` 重抓。实测 3 帖即拿到 546 条结构化评论、清洗后 427 条有效。已固化为 `crawler/retarget_old_comments.js`（候选 523 帖 / 声明 7,988 条，按评论数优先、断点续采） |

### 39.1 下次如何验证已避开

```bash
cd F:/despseekharness/crawler
node clean_nowcoder_spam.js                 # 应显示「无正文 0」「软文率约 1.2%」
node retarget_old_comments.js --resume --max=50 --max-seconds=1500
```
命中判据：`_spam_stats.json` 的 `noText=0`；剔除样例里没有真实长文；重抓产物 `by_company.json` 带 `sampleLevel`。

---

## 四十、把「现象」当「机制」：小红书单日上限结论的推翻（2026-11-14 用户质疑后复盘）

| 场景 | 现象 | 对策（已实现 / 下次怎么做） |
|---|---|---|
| 两次小红书补抓都在第 48 篇触发 461 | 11-10：47 篇 @2.5s；11-14：47 篇 @9s + 每 18 篇停 60s。**速率差 3.6 倍、加了分批，触发点完全相同** | 结论：风控按「机器特征详情页请求次数」给会话扣分，**不按时间/速率**。我上次写进分册的「累计总量敏感、单日 ≤36 篇」只描述了现象，没解释机制，且与「用户手动刷几百篇没事」直接矛盾 → 已废弃该参数，改为「改请求特征」 |
| 用户手动刷几百篇不被限制 | 真人走「信息流 → 点击卡片 → 详情 → 返回」，有站内 Referer、点击轨迹、随机停留/间隔、真实设备指纹；自动化是 `page.goto(深链)` 连续直连、固定 5s 停留 + 固定滚动 + 固定 9s 间隔 + Playwright profile | 扣分项是**请求特征**不是请求数量。解法：列表页 → 站内 `location.href` 导航 → `goBack()`；间隔 4–25s 随机 + 10% 长停 60–120s；停留 3–8s；随机滚动/鼠标；优先 CDP 挂用户真实 Chrome（需用户自己双击启动器，**绝不碰用户浏览器进程**）。已落地 `crawler/xhs_human_crawl.js` |
| 「解封后 18 篇 @9s 全程无风控」这条已有证据被忽略 | 同样速率，扣分清零后就安全 → 直接否定「速率是根因」。分册里写着，我上次没读透 | **写机制结论前必须把分册里的全部实证条目列成对照表**，尤其是方向相反的那条；只挑支持自己假设的证据 = 确认偏误 |
| `launchHeaded()` 启动后立刻报 `Target page, context or browser has been closed` | 连续两次探测失败；进程列表里并无 profile 残留；最小对照测试显示**直接 `chromium.launchPersistentContext` 两个 profile 都正常** | 根因在 `headed.js` 的窗口置底环节（外部 PS 脚本调用）。新脚本一律直接 `launchPersistentContext`，附带好处是不会触碰用户窗口。`lib/headed.js` 本身暂未改动（共享引擎，待用户确认） |
| 脉脉评论「只抓大疆」 | 旧评论重抓和 v4 队列都用了预设公司白名单，802 帖里只识别 10 帖，而 RSC `title` 实际能解析出 **211 家公司** | 用户纠正：抓评论是「看到什么帖子就抓什么评论」，公司只作标签不过滤。新增 `lib/company-from-title.js`（解析任意公司名）+ `harvest_comments_v5.js`（覆盖轮保证每家公司至少 1 帖、全部 563 个旧帖入队、跨会话断点续采） |

### 40.0 实测结果（别把「推测」写成「已解决」）

`xhs_human_crawl.js` 本轮实跑：前 **54 篇全部干净**（0 个 461、0 次验证码、0 篇正文为空），**第 55 篇触发 461 并熔断**；旧方式是 47 篇干净、第 48 篇封。

- 阈值只从 47 → 54（+7 篇），**没有实现无限抓取**。行为改造只降低了单次请求的扣分，未归零。
- 结论必须分层写：①「单日 50 篇不是配额」✅ 成立；②「调慢无效」✅ 成立；③「改请求特征就能无限抓」❌ **证伪**。
- 最可能剩下的关键变量是设备指纹（Playwright profile vs 日常 Chrome），本轮无法验证，已明确列为下一步并写进 TODO。
- 生产参数因此改为「**每片 ≤45 篇 + 片间长停/换会话 + 跨会话 `--resume` 累积**」，而不是宣称单次无限。
- 教训：阶段性数据（49 篇时一切正常）差点被我写成最终结论；**长任务必须以最终产物为准，中途快照只能标「阶段性」**。

### 40.1 下次如何验证已避开

```bash
cd F:/despseekharness/crawler
node _probe_xhs_risk.js                     # 单篇探测：确认会话是否已被标记
node xhs_human_crawl.js --max=60 --max-seconds=2400
node harvest_comments_v5.js --resume --max-seconds=2400
```
命中判据：小红书跑过 48 篇仍 `461=0 / captcha=false` → 证明有效的是「改请求特征」而非「调慢」；脉脉 v5 报告里 `companies` 覆盖数十家而非只剩大疆。若账号已被标记，改任何参数都无效，必须人工扫码解封。

---

## 四十一、牛客搜索接口是公司口碑的**唯一有效入口**（2026-11-18 实测）

| 场景 | 现象 | 对策（下次直接这么做） |
|---|---|---|
| 想拿「某公司/某业务线」的员工评价 | 公司评价页 `/experience/company/evaluation/list` 数据极薄：携程 `total=114`（站点自报 tag 合计 711），马上消费 **`total=1`** | **不要只跑评价页**。真正的语料在搜索接口：`POST /pc/search` body `{query, type:'all', page}`，返回的 `rc_type 201/207` 记录里 `data.momentData.content` / `data.contentData.content` 是**完整正文**（不是摘要）。同一关键词翻 4 页即够 |
| 拿这些帖的评论 | `comment/list-by-page?entityId=<cid>&entityType=<et>`，`entityType` 传错（如统一传 250）**返回空数组且不报错** | `entityType` 必须取**记录自身的 `contentType`**（74 = momentData 路径，250 = contentData 路径）。两种都要试，实测 337 帖里 36 帖有评论、共 253 条 |
| 判定「这个词搜出来的帖是否真相关」 | 搜索按相关度返回，会混入投递流水账（「携程…字节…美团…马上消费」）、内推广告、八股面经 | 过滤三件套：① 相关性正则 `携程金融|携程.{0,6}(消费金融|小贷|拿去花|支付|风控|金融)|马上消费`；② 内推广告 `内推码|投递链接|招募|速速投递` 且正文 <400 字；③ 评论 `^(m|mark|插眼|蹲)$`。实测 337 → 150 相关，马上消费 70 帖里 7 条是内推广告（10%） |

---

## 四十二、求职语料上的自动极性不可信，必须人工核验（2026-11-18）

| 场景 | 现象 | 对策 |
|---|---|---|
| 用 `polarity_lib.js` 对牛客求职帖做方面级打分 | 噪声大到影响结论：**疑问句判正**（「对应届友好吗」「组里氛围啥的咋样啊」）、**引述判正**（「据说技术部加班比较狠且没有加班费」命中"没"字否定式）、**上下文串味**（「广告、优惠券等业务」被算进"福利待遇"）、**投递流水账**被记成公司评价 | 自动版只能当**对照**，不能当结论。自动 n 虚高 2–3 倍（携程"工作强度"自动 29 条 vs 实际 10 条）。做法：先跑自动版定位热点维度 → 人工通读原文逐条判定 → 产出 `score_manual.json`，**每条证据带原文与出处日期**。核验版与自动版净比方向大体一致但强度差异显著（携程"薪资"自动 −0.27、人工 +0.33，方向反了） |
| 判据 | 若自动版与人工版在某维度**方向相反**，说明该维度样本里问句/引述占比高，自动版整条作废 | 报告里两套都列，标注「以人工版为准」，并写明自动版的四类噪声实例 |

---

## 四十三、脉脉话题页改版：滚动不加载，搜索页成唯一入口（2026-11-18 实测）

| 场景 | 现象 | 对策 |
|---|---|---|
| 用 `maimai_rsc_collect.js` 抓话题页 | `topic-detail/12dLH8oC3/crtime` 首屏只渲染 **11 张 `div.bg-card`**；`window.scrollTo(0, 99999)` 等 10 秒后仍是 11 张，`document.body.scrollHeight` 恒为 2967；注入 fetch/XHR hook 后滚动**零请求** | **老方案（滚 60 轮）已失效**，不要再跑。卡片无 `a[href]`，只能点进详情页 |
| 想从话题页拿详情链接 | `querySelectorAll('div.bg-card a[href*=gossip-detail]')` 全部返回 null | 话题页卡片是 `div[role=button]` 无 href。**引擎 `lib/comments.js` 的 `detailEntry: click` 档仍可用**，但要逐张点 |
| 找替代入口 | `/web/search_center?type=gossip&query=<kw>` 可用，结果块是 `li.list-group-item` | 每关键词固定 **20 条**、无分页、滚动不加。**摘要被截断（带 `...`）**，全文必须进 `gossip-detail/<id>?egid=<egid>` |
| 小红书详情 | 直连 `explore/<id>` → **404**（`/404?source=/404/sec_...`） | 必须从搜索结果页 `<a href>` 取**带 `xsec_token`** 的完整 URL。搜索页 `section` 只给标题+作者+日期+点赞，**不给正文** |

---

## 四十四、bsk 严格观察协议不适合批量滚动（2026-11-18）

| 现象 | 根因 | 对策 |
|---|---|---|
| 每次 `evaluate` 都报 `observation_required` | 必须先用 `cooperate sync` 拿**当次**的 `context_id` + 顶层 `observation_id`，滚动后 DOM 变化即失效 | 写包装脚本：先 sync 解析两个 id，再 `evaluate --context --observation`。本会话已落 `crawler/bsk_eval.sh` |
| 带 `await sleep` 的长脚本超时后 daemon 卡死 | 报 `operation_settling`（`settling_method: tool.evaluate`），`cooperate sync` 连续失败 30 秒+ | **`bsk session stop <id>` 解**。**单次 evaluate 控制在 5 秒内**，批量滚动改用 Playwright 直连 |
| 想用 Playwright 直连绕过 | 本机主 Chrome **未开 9222 端口**，`connectOverCDP` 全部 `ECONNREFUSED` | 要么用户带 `--remote-debugging-port=9222` 重启（Chrome 137+ 还要求非默认 user-data-dir），要么老老实实用 bsk |
| `bsk open` 反复 `not_found` / `permission_denied` | 同一个 tab 的 session 状态在 open/navigate 之间不一致 | 先 `bsk session list` 看有没有残留 session，`bsk session stop --all` 再重开 |

**bsk 能做的**：单次 DOM 读（`bsk read --selector`，纯 CSS 查询不执行 JS，不受观察协议约束）、短 evaluate（<5s）、`get-html`（一次拿全页 HTML，配合本地 RSC 解析）。
**bsk 不适合**：多轮滚动采集、需要 DOM 变化的批量操作。

---

## 四十五、脉脉评论采集：React fiber 是唯一可靠入口（2026-11-18 打通）

> 背景：脉脉评论这件事在 TODO 里挂了很久（TODO-3 / TODO-CTRIP-1），三次尝试才打通。

### 45.1 三次尝试与失败原因

| 尝试 | 方案 | 结果 | 根因 |
|---|---|---|---|
| v0 | 引擎 `lib/comments.js` + Playwright 持久化 profile | ❌ | `profiles/maimai.cn`、`profiles/unified`、`cookies/maimai.json` **全部过期**，跳 `/platform/login` |
| v1 | bsk `read --selector "li.list-group-item"` | ❌ 返回 0 | **`bsk read` 在会话切换后失效**。每次 `bsk open` 新建 session，旧 observation 的目标已死 |
| v2 | bsk `evaluate` 读 React fiber + `bsk get-html` | ✅ | — |

### 45.2 关键发现：搜索页数据在 React fiber 里

脉脉 `/web/search_center` 是 SSR 渲染，**HTML 里没有** `gossip-detail` 链接、没有 `egid`、没有帖子 id。但每条结果 `li.list-group-item` 挂着 React 内部实例：

```js
var li = document.querySelectorAll('li.list-group-item')[0];
var k = Object.keys(li).filter(x => /^__reactInternalInstance/.test(x))[0];
var n = li[k];
for (var i = 0; i < 10 && n; i++) {
  var p = n.memoizedProps;
  if (p && p.gossip) {
    var g = p.gossip.gossip || p.gossip;
    // g.id (gid) / g.egid / g.text (全文!) / g.total_cnt (评论数)
    // g.username / g.profession / g.crtime_string / g.likes
    break;
  }
  n = n.return;
}
```

**注意 `p.gossip.gossip` 的双层结构** —— `p.gossip` 是包装对象（含 `gid` + `searchItem`），真正的帖子数据在 `p.gossip.gossip`。

### 45.3 三条硬规则

**① `egid` 每帖独立，不能复用**

拿 A 帖的 `egid` 拼 B 帖的 URL → 页面显示「请求出错」。必须从**同一帖**的 React state 取。详情页 URL 格式：

```
https://maimai.cn/community/gossip-detail/<gid>?egid=<egid>&gid=<gid>
```

**② 每次 `bsk open` 前必须 `bsk session stop --all`**

不 stop 会复用旧 tab，`open` 返回成功但 URL 不变（停在搜索页）。这是「抓 8 帖全是同一页内容」的根因。

**③ 抓正文用 `bsk get-html --session <SID>`，不要用 `bsk read`**

`get-html` 只按 session 读当前 DOM，不受严格观察协议约束；`read` 需要 observation，会话切换后失效。

### 45.4 详情页文本结构（解析依据）

```
...导航... / 返回 / <作者> / <日期> / <帖子正文> / 发布于 / <地区> / <赞数> /
你觉得这条帖子： / 符合事实...AI创作 / ****·xx员工 / 切换 / 友善发言 / @AI小脉 / 发送 / 评论
→ 评论区分界
<作者> [<身份>] <内容> [回复人] [：回复内容] <日期> <地区>
<作者> [<身份>] <内容> ... <日期> <地区>
...
```

**解析要点**：
- 按**日期行**切块（`YYYY-MM-DD` 或 `N小时前`），每块末尾是日期
- 地区行（北京/上海/广东…）**会与块边界错位**，必须 `while (isLoc(ls[0])) ls.shift()` 剥掉再解析，不能整块跳过（跳过会丢 3/4 评论）
- 楼中楼格式：`<被回复人> / ：<回复内容>`，用 `^[：:]` 定位
- 必须过滤的噪音：侧边栏（`Laura` `AkulakuTalent` `薪易通业务员` `新希望慧农` `北京迦美之地`）、弹窗残留（`没有更多了` `Close` `二级评论弹窗` `拖动标题栏`）

### 45.5 实测产出

单关键词「携程金融」→ 搜索页 20 条 → 取评论数 >0 的 10 帖 → 抓到 **482 条评论（404 条有效）**，声明评论数合计约 600，覆盖率约 80%。

### 45.6 下次怎么做

```bash
cd F:/despseekharness/crawler
./mm_run2.sh "关键词1" "关键词2"   # 全流程：搜索→队列→详情→get-html→解析
node mm_parse_comments.js -v        # 解析 + 查看样例
```

---

## 四十六、脉脉采集的完整踩坑清单（2026-11-18 全程实录）

> 本文是 §四十五 的补充，记录**实际执行中遇到的每一个坑**，按出现顺序。
> 下次接手直接跳过这些。

### 46.1 环境与登录

| 坑 | 现象 | 解法 |
|---|---|---|
| 持久化 profile 全部失效 | `profiles/maimai.cn`、`profiles/unified`、`cookies/maimai.json` 访问任何社区页都跳 `/platform/login` | **改用 bsk 驱动用户主 Chrome**（用户已登录），不要再修 profile |
| 主 Chrome 没开 9222 | `chromium.connectOverCDP` 全部 `ECONNREFUSED` | Chrome 137+ 强制非默认 user-data-dir 才允许调试端口。要么让用户重启带参数，要么老老实实用 bsk |
| 小红书「电脑设备登录超限」+ 300012 | 同上，profile 失效 | 小红书同理，用 bsk 走主 Chrome |

### 46.2 bsk 会话管理（最大的坑源）

| 坑 | 现象 | 根因 | 解法 |
|---|---|---|---|
| **`bsk open` 返回成功但 URL 不变** | 抓 8 帖全是同一页内容 | 复用旧 tab | **每次 `open` 前必须 `bsk session stop --all`** |
| `bsk read` 全部返回 0 | `items` 空数组 | 会话切换后 observation 失效 | **改用 `bsk get-html --session <SID>`** |
| `observation_required` 反复报 | 每个 evaluate 前都要 sync | 严格观察协议 | 写 `bsk_eval.sh` 包装：先 sync 取 `context_id` + `observation_id`，再 evaluate |
| **`session_busy` 死锁** | `session already has an unfinished command`，`daemon restart` 也解不开 | 一个 `evaluate` 命令在浏览器里挂死，daemon 认为还在跑 | **`bsk daemon restart` + 等 30-60 秒**。如果还卡，说明有后台 shell 脚本在抢 session |
| 长 `evaluate` 卡死 daemon | 带 `await sleep` 的 40 轮滚动超时后，`cooperate sync` 持续失败 30 秒+ | evaluate 没有超时保护 | **单次 evaluate 控制在 5 秒内**；批量滚动改用多次短调用 |
| **多个 shell 脚本并发抢 session** | 后台任务跑着，前台命令全部 `session_busy` | bsk 一个浏览器只能有一个活跃 session | **串行执行**。要并行只能开多个浏览器实例（bsk 目前不支持） |

### 46.3 数据提取

| 坑 | 现象 | 解法 |
|---|---|---|
| 搜索页 HTML 里没有帖子 id | `gossip-detail` 引用 0 个，`egid` 0 个 | 数据在 **React fiber**：`li['__reactInternalInstance$xxx']` → 沿 `return` 链找 `memoizedProps.gossip.gossip` |
| `memoizedProps.gossip` 是双层结构 | 直接取 `p.gossip.id` 是 undefined | 必须 `p.gossip.gossip` 才是真数据（`p.gossip` 是包装对象，含 `gid` + `searchItem`） |
| **`egid` 复用导致「请求出错」** | 拿 A 帖 egid 访问 B 帖 → 页面显示「请求出错」 | `egid` **每帖独立**，必须从同帖 React state 取 |
| 话题页滚动不加载 | 首屏 11 张 `div.bg-card`，`window.scrollTo(0,99999)` 等 10 秒仍是 11 张，注入 fetch/XHR hook 后滚动零请求 | **话题页是分页/懒加载，不靠滚动**。只能拿首屏 11 条，或用 `/hot` 排序 |
| 话题页卡片无 `a[href]` | `querySelectorAll('div.bg-card a[href*=gossip-detail]')` 全 null | 卡片是 `div[role=button]`，只能点进详情。数据同样在 React fiber |
| 搜索 API 返回空 | `groundhog/search/web/s_pb` 返回 `{"result":"ok"}` 15 字节 | `targetid` 必须配合正确的 session，直接 fetch 无效。**放弃 API 路线，走 React fiber** |

### 46.4 文本解析

| 坑 | 现象 | 解法 |
|---|---|---|
| 「评论」标记被 UI 过滤器吃掉 | 评论区切分点找不到，评论数 0 | 「评论」既是 UI 元素也是分界标记，**不能放进 UI 黑名单** |
| 地区行与评论块边界错位 | 解析出的评论作者变成「北京」「上海」 | `while (isLoc(ls[0])) ls.shift()` **剥掉后继续**，不能整块跳过（跳过会丢 3/4 评论） |
| 侧边栏噪音混入评论 | 评论里出现「Laura AkulakuTalent 薪易通业务员…」 | 加 `NOISE_PAT` 正则过滤：`Laura\|AkulakuTalent\|薪易通业务员\|新希望慧农\|北京迦美之地\|maimai\.cn\/tousu` |
| 弹窗残留 | 「没有更多了 Close 二级评论弹窗 拖动标题栏」 | 同上，加进 `NOISE_PAT` |
| 楼中楼结构 | `<被回复人> / ：<回复内容>` 混在正文里 | 用 `^[：:]` 定位，拆成 `主发言 ｜ 回复人：回复内容` |

### 46.5 关键词搜索 vs 话题页（重要）

| 维度 | 关键词搜索 | 话题页 |
|---|---|---|
| 内容时效 | **旧**（按相关度排序，2021 年的帖排前面） | **新**（`/crtime` 是最新序） |
| 单次产量 | 20 条/关键词，可取 10 帖详情 | 首屏 11 条，**无法滚动加载** |
| 覆盖 | 可定向（搜公司名/岗位名） | 只能拿话题内最新 |
| 适用 | 补历史、找特定主题 | **时效性分析**（如「2026 年现状」） |

**结论：做「某公司现在怎么样」的分析，话题页比关键词搜索更准。** 关键词搜索会把你带到 2021-2022 年的帖。

### 46.6 时间成本实测

| 操作 | 耗时 |
|---|---|
| 单个关键词：搜索页 open + 提取列表 | 约 10 秒 |
| 单帖详情：open + 展开 + get-html | 约 12-15 秒 |
| 单关键词（10 帖） | 约 2.5 分钟 |
| 58 关键词 × 10 帖 = 580 帖 | **约 2.5 小时**（实测 8 分钟只跑完 5 个关键词） |

**提速建议**：
- 减少每关键词帖数（10 → 5）
- 跳过 `bsk session stop --all`（只在 URL 没变时才需要）
- 用 `--timeout` 缩短单步等待

---

## 四十七、关键词搜索 vs 话题页：时效性实测结论（2026-11-18 推翻先前假设）

> 用户担心「关键词搜索都是旧消息」。**实测证明这个担心不成立**，但要分清关键词类型。

### 47.1 实测数据

对 7 个大厂名做关键词搜索，抓前 20 条结果的时间分布：

| 关键词 | 帖子数 | 时间范围 |
|---|---:|---|
| 字节跳动 | 20 | 2026-03-24 ~ 2026-11-10 |
| 腾讯 | 19 | 2026-04-16 ~ 2026-11-16 |
| 阿里巴巴 | 19 | 2026-02-24 ~ 2026-11-15 |
| 拼多多 | 19 | 2026-05-09 ~ 2026-11-15 |
| 美团 | 16 | 2026-04-17 ~ 2026-10-15 |
| 快手 | 19 | 2026-03-11 ~ 2026-11-11 |
| 小红书 | 17 | 2026-02-17 ~ 2026-11-07 |

**全部是 2026 年内容，最新到 2026-11-16（抓取当天 2026-11-18）。**

### 47.2 但「携程金融」这个关键词有旧帖

同一批次，「携程金融」搜出来的前 10 帖里有 2021-2022 年的。

**原因**：脉脉搜索是**相关度排序**，不是时间排序。
- **高频词**（公司名）：新帖多、互动多 → 相关度高 → 排前面
- **低频词**（「携程金融」这种细分词）：总帖量少 → 2021 年那条 171 赞的帖相关度仍然最高 → 排第一

### 47.3 结论

| 场景 | 用什么 | 理由 |
|---|---|---|
| 抓公司整体口碑（字节/腾讯/美团…） | **关键词搜索** ✅ | 高频词，返回的都是新帖 |
| 抓细分业务线（携程金融/马上消费/某 BU） | 关键词搜索 + **按 `crtime_string` 过滤年份** | 低频词会带出旧帖，必须过滤 |
| 抓「今天/本周在聊什么」 | 话题页 `/crtime` | 唯一保证最新，但只有首屏 11 条 |

**做法**：关键词搜索后，用 `posts.filter(p => p.time.startsWith('2026'))` 过滤，只留目标年份。`mm_wide_v2.sh` 已内置（第二个参数 `YEAR_MIN`）。

### 47.4 话题页的两个硬限制（实测）

1. **只有首屏 11 条**，`window.scrollTo(0, 99999)` 等 10 秒仍 11 条，注入 fetch/XHR hook 后滚动**零请求**
2. **React fiber 遍历会卡死**：在话题页对 `div.bg-card` 做 15 层 `return` 链遍历时，`bsk evaluate` 超时且 daemon 进入 `session_busy` 死锁，`daemon restart` 也要等 30-60 秒

**所以话题页只适合「看一眼今天有什么」，不适合批量采集。**

### 47.5 搜索页「时间排序」按钮不可用

点击「时间排序」后：
- 列表项从 20 变成 0
- `document.body.innerText` 只剩 1835 字符
- URL 跳到 `/community/gossip-detail/<gid>`（**误触进了详情页**）

**不要点时间排序按钮**。要按时间筛就在本地过滤 `crtime_string`。

---

## 四十八、CDP 直连：不打扰用户主 Chrome 的批量方式（2026-11-18 实测）

> 背景：脉脉评论采集时引擎的持久化 profile / cookies 全部过期，需要一条不杀用户 Chrome 的批量路径。

### 48.1 方案：新开独立 Chrome 实例

```powershell
Start-Process 'C:\Program Files\Google\Chrome\Application\chrome.exe' -ArgumentList `
  '--remote-debugging-port=9222', `
  '--remote-allow-origins=*', `
  '--user-data-dir=C:\Users\sun\.agents\skills\web-analysis-ai\profiles\unified2', `
  '--no-first-run','--no-default-browser-check'
```

特点：
- 独立进程、独立 user-data-dir、独立端口 → 不影响用户主 Chrome
- 用户只需在新窗口登录一次（脉脉 / 小红书），登录态存在 `profiles/unified2`
- Chrome 137+ 要求非默认 user-data-dir 才允许调试端口，这条正好满足

验证：

```bash
curl -s --noproxy 127.0.0.1 http://127.0.0.1:9222/json/version | grep webSocketDebuggerUrl
```

### 48.2 Playwright 直连骨架

```js
const { chromium } = require('<SKILL>/node_modules/playwright');
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const ctx = browser.contexts()[0];      // 复用已登录的 context
const page = await ctx.newPage();

await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 40000 });
await sleep(3500);
const posts = await page.evaluate(EXTRACT_FN);   // React fiber 提取

for (const p of posts) {
  await page.goto(`https://maimai.cn/community/gossip-detail/${p.gid}?egid=${p.egid}&gid=${p.gid}`);
  await sleep(2500);
  await page.evaluate(EXPAND_FN);                // 展开评论
  const html = await page.content();
  fs.writeFileSync(`html/${tag}_${p.gid}.json`, JSON.stringify({ html }));
}
await page.close();
await browser.close();   // 只关 page，不关浏览器
```

### 48.3 与 bsk 逐条驱动的耗时对照（实测）

| 方式 | 9 个关键词耗时 | 折算 58 个 |
|---|---|---|
| bsk 逐条驱动 | 约 25 分钟 | 2.5-3 小时 |
| Playwright 直连 | 约 3 分钟 | 约 20-25 分钟 |

差异来源：无 CLI 往返、无严格观察协议、无 session 切换。

### 48.4 bsk 驱动主 Chrome 会让用户窗口闪烁

bsk daemon 操作的是用户主 Chrome 的标签页，每次 `open` / `evaluate` 都会激活标签页。

需要停止时：

```bash
bsk session stop --all
bsk daemon stop
```

### 48.5 选档依据（引用 SKILL.md §3.4.1，不是新规则）

SKILL.md 的评论采集三档：

| 档 | 工具 | 适用条件 |
|---|---|---|
| A（默认） | 引擎 `lib/comments.js` | 有 `_link` 或卡片可点，10-200 篇 |
| B | 引擎 + bsk 补漏 | A 跑完后覆盖率 < 70% 的那几篇 |
| C | bsk 全程 | 无 href / closed shadow / 需人工验证 / **≤ 30 篇** |

本次任务 580 篇，超出 C 档的 30 篇上限；A 档因 profile 过期不可用。这种情况应先与用户确认方案。

### 48.6 文件

| 脚本 | 用途 |
|---|---|
| `crawler/mm_cdp_harvest.js` | 脉脉评论批量采集（CDP + Playwright） |
| `crawler/mm_extract_list.js` | React fiber 提取函数（bsk / Playwright 通用） |
| `crawler/mm_parse_comments.js` | 文本 → 结构化帖子 + 评论 |

---

## 四十九、自写 expand 脚本的覆盖率陷阱（2026-11-18 实测，覆盖率 4.8%）

### 49.1 问题

抓了 448 个脉脉详情页，解析出 898 条评论，但声明评论总数是 18,650 —— **覆盖率只有 4.8%**。

| 指标 | 数值 |
|---|---:|
| 声明评论 | 18,650 |
| 实抓评论 | 898 |
| **覆盖率** | **4.8%** |
| 低于 50% 的帖子 | 401 / 441 |

对比 EXPERIENCE.md §二十八 记录的基线：引擎 `lib/comments.js` 在大帖上是 **40%~60%**。

**4.8% 远低于已知基线，说明不是「正常损耗」，是脚本有缺陷。**

### 49.2 根因：三条叠加

| # | 缺陷 | 表现 |
|---|---|---|
| 1 | **只点击不滚动** | 脉脉详情页评论是懒加载，不滚到底不触发加载；原 `EXPAND_FN` 只有 `click()` 没有 `scrollTo(0, scrollHeight)` |
| 2 | **idle 阈值太早** | 3 轮无增长就退出，实测第 6 轮仍在增长 |
| 3 | **没复用引擎实现** | 引擎 `expandComments` 有滚动 + 穿透 open shadow root + `textLen/blocks` 双指标 + `prevGrew` 时清标记重点；自写版全都没有 |

### 49.3 实测：只要滚 + 点，就能持续增长

单帖（声明 1189 条评论）逐轮观察：

| 轮次 | 正文长度 | 点击次数 | 页面高度 |
|---|---:|---:|---:|
| 初始 | 921 | 0 | — |
| 0 | 2,239 | 25 | 4,655 |
| 2 | 3,740 | 31 | 7,550 |
| 4 | 4,664 | 34 | 10,224 |
| 5 | 5,156 | 35 | 11,561 |

**每轮都在涨，说明只要不停滚 + 点就能继续加载。**

### 49.4 修法

```js
var last=0, idle=0;
for(var i=0;i<40;i++){                        // 轮数 20 → 40
  window.scrollTo(0, document.body.scrollHeight);   // ← 关键：必须滚
  await s(900);
  var clicked=0;
  document.querySelectorAll('span,div,a,button').forEach(function(e){
    var t=(e.innerText||'').trim();
    if(t.length<=25 && /查看全部|更多回复|展开|加载更多|点击查看/.test(t)){
      try{e.click();clicked++}catch(x){}
    }
  });
  await s(900);
  var n=document.body.innerText.length;
  if(n===last && clicked===0){ idle++; if(idle>=4) break; }  // 有按钮可点就不算 idle
  else { idle=0; }
  last=n;
}
```

详情页等待也从 2500ms 提到 3000ms，展开后从 600ms 提到 1500ms。

### 49.5 更好的做法：直接复用引擎

```js
const { expandComments } = require('<SKILL>/lib/comments.js');
const stats = await expandComments(page, { expandIdleRounds: 4, delayMs: 900 }, log);
// stats = { rounds, clicks, grewBy, stoppedBy, errors, clickFails }
```

引擎版已处理：
- 滚动触发懒加载
- 穿透 open shadow root 收集候选
- `textLen + blocks` 双指标判增长
- `prevGrew` 时清掉旧标记，允许无限加载型控件重复点
- 点击用捕获监听校验是否送达

**除非站点结构特殊到引擎跑不通，否则不要自己写 expand。**

### 49.6 纪律：抓完立刻算覆盖率，不要等解析完

这次的代价是：抓了 2 小时、解析完才发现 4.8%，然后全部重抓。

**正确流程**：

```
抓 5-10 帖 → 立刻算覆盖率 → 达标再放量
```

判据：

| 覆盖率 | 判断 |
|---|---|
| ≥ 70% | 正常，可以放量 |
| 40%~70% | 引擎的正常水平（大帖楼中楼限制），可接受但要标注 |
| **< 40%** | **脚本有缺陷，停止放量，先修 expand** |

### 49.7 相关文件

| 文件 | 说明 |
|---|---|
| `crawler/mm_cdp_harvest.js` | CDP 采集脚本（已修 expand） |
| `crawler/mm_parse_wide.js` | 解析 + 覆盖率统计 |
| `lib/comments.js` | **引擎的 expandComments，优先复用** |

---

## 五十、并行方案穷举：多实例互踢，多标签页可行（2026-11-18 实测）

### 50.1 结论先行

| 方案 | 可行 | 加速比 | 说明 |
|---|---|---|---|
| 多 Chrome 实例（不同 user-data-dir） | ❌ | — | 同账号登录互踢 |
| 多 Chrome 实例（同一 user-data-dir） | ❌ | — | Chrome 单实例锁，第二个进程直接退出 |
| **单实例 + 多标签页并发** | ✅ | **2.98x（3 并发）** | 共享 context，不互踢，不触发风控 |
| 单实例串行 | ✅ | 1x | 最稳但最慢 |

### 50.2 多实例互踢的实测

开 3 个 Chrome 实例（9222 / 9223 / 9224），各用独立 user-data-dir（`profiles/uni9223`、`profiles/uni9224`），分别登录同一脉脉账号。

**结果：在新实例登录后，9222 的会话立刻失效**，访问任何社区页都跳 `/platform/login`。

根因：脉脉 session 绑定在**账号**上，不绑设备。后登录的实例会使先前所有 token 失效。多实例比多设备更危险 —— 它们是同时活跃的。

### 50.3 多标签页并发的实测

同一 `browser.contexts()[0]` 下开 3 个 page，并发 goto + 展开：

| 组 | 3 帖耗时 | 正文长度 |
|---|---:|---|
| 串行 | 227.2s | — |
| 并发（3 tab） | **76.2s** | 4407 / 2984 / 3115 |
| **加速比** | **2.98x** | 全部完整抓到 |

**无风控拦截，无页面互相干扰。** 因为多标签页共享同一 browser context，cookie / session 完全一致，不存在互踢。

### 50.4 并发池写法

```js
const CONC = parseInt(process.env.CONC || '4', 10);
let idx = 0;
const todo = queue.filter(p => !fs.existsSync(htmlFile(p)));

const workers = Array.from({ length: Math.min(CONC, todo.length || 1) }, async () => {
  const wp = await ctx.newPage();
  wp.setDefaultTimeout(30000);
  while (true) {
    const my = idx++;
    if (my >= todo.length) break;
    const p = todo[my];
    await wp.goto(detailUrl(p), { waitUntil: 'domcontentloaded', timeout: 40000 });
    await sleep(2500);
    await wp.evaluate(EXPAND_FN).catch(() => { });
    await sleep(1000);
    fs.writeFileSync(htmlFile(p), JSON.stringify({ html: await wp.content() }));
    await sleep(800);          // 拟人间隔
  }
  await wp.close().catch(() => { });
});
await Promise.all(workers);
```

关键点：
- 每个 worker 一个 `page`，循环取任务（不是每个任务开一个 page）
- `idx++` 是同步的，JS 单线程保证不重复
- 每帖之间 `sleep(800)` 拟人

### 50.5 推理纪律：先穷举方案，再从成本最低的开始验证

**本次犯的错**：想到「多实例」→ 直接让用户登录 → 掉线 → 用户提醒才发现「多标签页」这个更简单、零成本的方案一直存在。

**正确顺序**：

```
1. 列全所有可行方案（不要抓住第一个想到的就执行）
2. 按「用户成本」从低到高排序：
   - 多标签页     → 零用户成本（不需要重新登录）
   - 多实例同 profile → 零成本但技术上不可行
   - 多实例不同 profile → 高成本（用户要重新登录，且可能互踢）
3. 从成本最低的开始验证
4. 验证通过就用，不通过再升级
```

**做任何「让用户操作」的动作前，先自问**：
- 这个操作有没有更便宜的替代？
- 如果失败，用户的损失是什么（重新扫码 / 掉线 / 数据丢失）？
- 能不能先做无损验证（比如开实例但不登录，看主实例是否受影响）？

### 50.6 判断某站是否可并行多实例

开第二个实例 → **先不登录** → 回第一个实例刷新页面：
- 仍在线 → 再试登录，登录后立刻回查第一个
- 跳登录页 → 单会话，只能串行或多标签页

**做之前先问用户**：互踢的代价是用户要重新扫码，不能擅自操作。

### 50.7 时间成本参考（脉脉，单实例）

| 任务 | 串行 | 4 并发 |
|---|---|---|
| 448 帖详情（含展开评论） | 约 3 小时 | 约 45 分钟 |
| 977 帖列表（只抓列表页） | 约 30 分钟 | 约 8 分钟 |

## 五十一、方案穷举与成本排序：本次任务的四条方法论教训

> 2026-11-18 用户连续追问三次，暴露出四类可复用的推理缺陷。这些不是技术问题，是流程问题。

### 51.1 教训一：方案穷举，不要抓住第一个想到的就执行

**反例（本次）**：

```
需求「加速抓取」→ 只想到「开多个浏览器实例」
→ 直接让用户登录新实例
→ 用户主实例掉线
→ 用户提醒「单浏览器多标签页不行吗」
→ 才发现这个零成本方案一直存在
```

**正确做法**：

| 步骤 | 内容 |
|---|---|
| 1 | 列出所有可行方案，写在纸上（多实例 / 多标签页 / 单线程） |
| 2 | 按**用户成本**排序（不需要用户操作的排前面） |
| 3 | 从成本最低的开始验证 |
| 4 | 通过就用，不通过再升级 |

**自检问题**（做任何让用户操作的动作前）：
- 有没有更便宜的替代方案？
- 如果失败，用户损失什么（重新扫码 / 掉线 / 数据丢失）？
- 能不能先做无损验证？

### 51.2 教训二：抓完立刻算覆盖率，不要等解析完

**反例（本次）**：抓了 2 小时、448 个详情页，解析完才发现评论覆盖率只有 4.8%（声明 18,650 / 实抓 898），然后全部重抓。

**正确流程**：

```
抓 5-10 帖 → 立刻算覆盖率 → 达标再放量
```

**判据**：

| 覆盖率 | 判断 | 动作 |
|---|---|---|
| ≥ 70% | 正常 | 放量 |
| 40%~70% | 引擎的正常水平（大帖楼中楼限制） | 可放量，报告标注 |
| **< 40%** | **脚本有缺陷** | **停止放量，先修 expand** |

### 51.3 教训三：先看引擎有没有现成实现，再自己写

**反例（本次）**：自己写 `EXPAND_FN`（只点击不滚动、无影子树穿透、单指标判增长），结果覆盖率 4.8%。引擎 `lib/comments.js` 的 `expandComments` 早就实现了全部能力。

**复用检查清单**（写任何采集逻辑前）：

| 能力 | 引擎是否已有 | 位置 |
|---|---|---|
| 展开评论 | ✅ `expandComments` | `lib/comments.js:309` |
| 滚动触发懒加载 | ✅ 同上 | 内置 |
| 穿透 open shadow root | ✅ 同上 | `walk(document)` |
| 增长度量 | ✅ `textLen + blocks` 双指标 | 同上 |
| 提取字段 | ✅ `extract.js` | `lib/extract.js` |
| 日期过滤 | ✅ `datefilter.js` | `lib/datefilter.js` |

**除非站点结构特殊到引擎跑不通，否则不要自己写。**

### 51.4 教训四：判断「这个结论能不能进 SKILL.md」

**反例（本次）**：把一次任务的临时结论（「CDP 优先于 lib/crawl.js」）写进 SKILL.md §0.3，并用了「必须」「绝对不要」这种措辞，推翻了用户 2026-10-29 定的规则。

**规则**：

| 内容类型 | 写哪里 | 判断依据 |
|---|---|---|
| 用户定的流程/偏好 | SKILL.md | **只有用户能改** |
| 一次任务的经验/坑 | EXPERIENCE.md | agent 可写，但要中性描述 |
| 站点特定配置 | `sites/<host>.md` / `playbooks/` | 实测可验证 |
| 项目进度 | 工作区 `PROGRESS.md` + `topics/LEDGER.json` | 每次任务更新 |

**写 EXPERIENCE.md 的措辞纪律**：
- ✅ 「实测 X 方式比 Y 快 8 倍」
- ✅ 「X 方式会触发 Z 问题，可改用 Y」
- ❌ 「必须用 X」「绝对不要用 Y」「Y 是错误做法」

**改 SKILL.md 前必须问用户。**

### 51.5 本次任务的完整决策复盘

| 阶段 | 我做的 | 应该做的 | 代价 |
|---|---|---|---|
| 选采集工具 | 引擎 profile 过期 → 直接改 bsk 全程 | 先穷举（引擎/CDP/bsk），按成本排序 | 慢 8-10 倍 + 3 次死锁 |
| 让用户登录 | 开 2 个新实例直接让登录 | 先开实例不登录，验证主实例是否受影响 | 用户扫码 2 次 + 掉线 1 次 |
| 并行方案 | 只想到多实例 | 列全（多实例/多标签页） | 多花 40 分钟 |
| 写 expand | 自己写简化版 | 先看 `lib/comments.js` | 抓 2 小时白费 |
| 验收 | 抓完 448 帖才看覆盖率 | 抓 5-10 帖先验收 | 全部重抓 |
| 改规则 | 擅自改 SKILL.md | 先问用户 | 用户质疑，已回滚 |

**共同点**：都是「跳过验证步骤，直接执行」。


---

## 五十二、本次任务的收工状态与未解问题（2026-11-18）

> 用户决定当天收工。以下记录**未解决的问题**，避免下次误以为已完成。

### 52.1 已完成

| 项 | 数量 | 可信度 |
|---|---:|---|
| 关键词搜索列表 | 58 个 / 977 帖（全部 2026 年） | ✅ 高 |
| 详情页快照 | 446 个 | ✅ 高 |
| 结构化评论 | 1,134 条有效 | ⚠️ **覆盖率仅 6.5%，不可用于分析** |

### 52.2 未解问题：覆盖率 6.5%

**已排除的原因**：

| 假设 | 验证方式 | 结果 |
|---|---|---|
| 后台标签页被 Chrome 限流 | 同一帖分别用后台/前台 tab 抓，对比字符数 | ❌ 排除：后台 10,223 vs 前台 12,569，差距不大 |
| expand 函数没滚动 | 读代码 | ❌ 排除：函数里有 `scrollTo(0, scrollHeight)` |
| 单帖本身评论少 | 单帖单独跑 | ❌ 排除：能到 10,000+ 字符 |

**未验证的假设**：

- **4 并发时 CPU/网络争抢**：每轮 900ms 等待不够，DOM 没渲染完就进入下一轮
- **idle 判定提前退出**：`idle>=4` 可能在 DOM 还在增长时触发

**验证方法**（下次第一件事）：单帖串行跑 10 轮，看每轮字符数增长曲线。

### 52.3 教训：并发加速会掩盖单次质量问题

**本次的因果链**：

```
为了提速 → 上 4 并发 → 覆盖率 6.5%
```

但单帖测试（串行）能到 10,000+ 字符，说明**串行是好的，并发把质量搞坏了**。

**如果一开始就串行跑 10 帖验证覆盖率，会在 5 分钟内发现问题。** 我直接上了 4 并发跑 446 帖，2 小时后才发现。

**纪律**：

> **并发加速前，先用串行跑 5-10 帖验证质量。质量达标再上并发，且上并发后要重新抽检。**

这条应该前置到任何「优化速度」的动作之前。

### 52.4 数据可用性说明

| 数据 | 能否用于分析 |
|---|---|
| `lists/*.json`（977 帖正文 + 元数据） | ✅ **可以**，正文完整 |
| `html/*.json`（446 个详情页） | ⚠️ 正文可用，评论不全 |
| `_wide_comments.json` | ❌ **不可用**，覆盖率 6.5% |

**如果急需分析**：可以用 `lists/` 里的 977 帖正文做「帖级」分析（发帖内容、时间分布、公司/岗位分布），不依赖评论。评论维度的分析要等覆盖率修复。

---

## 五十三、脉脉/小红书登录态持久化：cookie 备份 + 注入恢复（2026-11-18 实测）

### 53.1 结论：能持久化，不用每天扫码

| 站点 | cookie 总数 | 持久 | SESSION | 关键凭证有效期 |
|---|---:|---:|---:|---|
| 脉脉 | 32 | 19 | 13 | `access_token` 至 **2026-12-18** |
| 小红书 | 17 | 17 | 0 | `web_session` 至 **2027-11-18** |

**脉脉的 `session` 是 SESSION 类型（浏览器关闭即失效），但 `access_token` 是持久的，而它才是真正的凭证。**

### 53.2 实测：全新 profile + 注入备份 → 登录成功

```js
// 用全新临时 profile 模拟「明天新开浏览器」
const b = await chromium.launchPersistentContext(tmp, { headless: true });
await b.addCookies(backupCookies);
const p = await b.newPage();
await p.goto('https://maimai.cn/community/home/gossip');
// → URL 仍是 /community/home/gossip，未跳 /platform/login ✅
```

**结论：SESSION 类型的 cookie 丢了不影响恢复，`access_token` 足够。**

### 53.3 导出与恢复

**导出**（登录态有效时执行一次）：

```js
const cookies = await ctx.cookies();
fs.writeFileSync('cookies/maimai_cdp_backup.json',
  JSON.stringify(cookies.filter(c => /maimai/.test(c.domain)), null, 1));
```

**恢复**（浏览器重启后执行）：

```bash
node mm_restore_login.js          # 工作区根目录，默认端口 9222
```

脚本做三件事：
1. 读 `cookies/maimai_cdp_backup.json` + `xhs_cdp_backup.json`
2. `ctx.addCookies()` 注入（注意 `expires: -1` 表示 session cookie）
3. 访问社区页验证，输出 ✅/❌，退出码 0/1

**cookie 格式转换**（备份是 Chrome DevTools 格式，Playwright 要转换）：

```js
const toPw = c => ({
  name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
  expires: c.expires > 0 ? c.expires : -1,
  httpOnly: !!c.httpOnly, secure: !!c.secure,
  sameSite: c.sameSite === 'None' || c.sameSite === 'no_restriction' ? 'None'
    : (c.sameSite === 'Strict' ? 'Strict' : 'Lax'),
});
```

### 53.4 什么时候仍需重新扫码

| 情况 | 判断依据 |
|---|---|
| `access_token` 过期 | 看备份文件的 `expires`，脉脉是 2026-12-18 |
| 站点主动踢下线 | 在别处登录同一账号（脉脉单会话） |
| cookie 被站点作废 | 恢复后仍跳登录页 |

### 53.5 安全注意

`cookies/*.json` 含真实凭证：
- `.gitignore` 已忽略 `cookies/`
- 分享 skill 前必须删除
- 不要提交到公开仓库

### 53.6 文件

| 文件 | 用途 |
|---|---|
| `cookies/maimai_cdp_backup.json` | 脉脉 cookie 备份（32 条） |
| `cookies/xhs_cdp_backup.json` | 小红书 cookie 备份（17 条） |
| `crawler/mm_restore_login.js` | 恢复脚本（注入 + 验证） |

---

## 五十四、【已解决】覆盖率 6.5% 的真根因：解析器不认 `MM-DD` 日期（2026-11-19）

> §四十九 记录覆盖率 4.8%，§五十二 记录 6.5%，都归因于「expand 没展开」。
> **真根因是解析器的 `isTime` 只认 `YYYY-MM-DD`，而脉脉评论日期是 `MM-DD`（如 `08-24`）。**

### 54.1 现象对比

| 环节 | 数据 | 说明 |
|---|---|---|
| HTML 抓取 | 1.7MB / 17,671 字符 | ✅ **抓得完整** |
| 解析后评论数 | 极低 | ❌ 解析失败 |
| 修正后 | **95.7% 覆盖率** | ✅ |

**同一次抓取，只改解析器，覆盖率从 6.5% 跳到 95.7%。**

### 54.2 根因

```js
// 错的：只认完整日期
const isTime = s => /^\d{4}-\d{2}-\d{2}$/.test(s) || /^(\d+小时前|\d+天前|刚刚|\d+分钟前)$/.test(s);

// 对的：兼容 MM-DD
const isTime = s => /^(\d{4}-)?\d{2}-\d{2}$/.test(s)
  || /^(\d+小时前|\d+天前|\d+月前|\d+周前|刚刚|\d+分钟前|昨天|前天)$/.test(s);
```

**脉脉详情页评论区的日期格式**：

| 时间远近 | 格式 | 示例 |
|---|---|---|
| 今年内 | `MM-DD` | `08-24` |
| 跨年 | `YYYY-MM-DD` | `2024-12-15` |
| 近期 | 相对时间 | `3小时前`、`2天前` |

`isTime` 认不出 `MM-DD` → 评论块切分失败 → 所有评论被当成一条 → 解析出 0-1 条。

### 54.3 教训：先看抓到的 HTML，再看解析

**我之前的排查顺序错了**：

```
❌ 覆盖率低 → 猜 expand 没展开 → 改 expand → 重抓 2 小时 → 还是低
✅ 覆盖率低 → 打开一个 html 看内容 → 发现评论都在 → 定位到解析器
```

**正确流程**：

| 步骤 | 动作 | 判断 |
|---|---|---|
| 1 | 打开一个低覆盖帖的 html，数一下评论行 | HTML 里有评论 → 问题在解析 |
| 2 | 没有评论 → 问题在抓取（expand） | |
| 3 | 有评论但解析出 0 条 → 看解析器的切分规则 | |

**一条命令就能定位**：

```bash
node -e "
const j=JSON.parse(require('fs').readFileSync('<html文件>','utf8'));
const t=j.html.replace(/<[^>]+>/g,'\n');
const lines=t.split('\n').map(s=>s.trim()).filter(s=>s.length>1);
const ci=lines.findIndex(s=>s==='评论');
console.log('评论标记位置',ci,'| 评论后行数',lines.length-ci);
"
```

### 54.4 同时修正：`mm_parse_comments.js` 也有同样问题

两个解析器都要改，不能只改一个。

### 54.5 最终数据

| 项 | 数量 |
|---|---:|
| 帖子 | 447 |
| 有效评论 | **16,788** |
| 覆盖率 | **95.7%** |
| 低覆盖帖（<50%） | 7 / 447 |


---

## 五十五、同事圈（公司圈）无法通过公开搜索触达（2026-11-19）

### 55.1 入口

脉脉导航栏「同事圈」→ `/company/gossip_discuss?webcid=<id>`。

用户当前账号的公司圈 ID：`webcid=8ffuxL9L`（马上消费）。

### 55.2 四种访问方式全部失败

| 尝试 | 结果 |
|---|---|
| 直接访问 `/company/gossip_discuss?webcid=8ffuxL9L` | **406 暂无访问权限** |
| 加 `&fr=community_pc` | 406 |
| `/company/circle?webcid=` | 404 |
| `/company/gossip_discuss/8ffuxL9L` | 404 |
| 点击导航「同事圈」链接（带 referer） | SPA 拦截，URL 不变 |

### 55.3 结论

同事圈有**独立的鉴权逻辑**，不是简单的 cookie + URL 就能进。可能原因：
- 需要 App 端 token
- 需要额外的 header（如特定的 `x-` 头）
- 服务端校验 referer 来源

### 55.4 影响

**马上消费的真实员工评价主要在同事圈里，公开搜索抓不到。**

实测数据：2026 年公开语料中，提及马上消费的只有 4 帖 / 38 条评论。而用户能在同事圈看到「大量内容」。

**这是该类公司的结构性数据缺口**：员工规模小 + 有独立圈子 → 公开流声量极低。

### 55.5 下一步尝试方向

1. 用户在浏览器里手动点进同事圈，把**实际 URL** 和**网络请求的 headers** 发出来
2. 用 `bsk` 探路（它驱动的是用户主 Chrome，可能有不同的鉴权上下文）
3. 放弃同事圈，改用其他渠道（牛客/小红书/职友集）补马上消费的语料

---

## 五十六、小红书「软限流」是我自己的 bug：32 篇 31% → 35 篇 97%（2026-11-26 用户要求查清后定位）

> 这是 §四十「把现象当机制」的**第二次重犯**。区别是：上次错在推论（把 48 篇当配额），这次错在**根本没做归因实验就写进了报告**。

| 场景 | 现象 | 对策（下次直接这么做） |
|---|---|---|
| 连续抓小红书详情，大量正文/评论为空，但 HTTP 正常、未跳验证码 | 32 篇只有 10 篇有正文，且呈 **「隔一篇成功一篇」** 的交替规律，第 6 篇后全空。我当场判定为「静默软限流」并写进了给用户的报告 | **交替失败 ≠ 平台限流，那是本地脚本状态问题。** 平台限流是「从某一篇起连续失败」。看到交替，先怀疑自己的 DOM 操作 |
| 同样的笔记、同样的 profile、隔 1 小时重跑 | 不点「展开评论」直接读 DOM → 之前「空」的 3 篇全部拿到正文（24/511/611 字） | 归因第一步：**关掉可疑操作做单变量对照**。这一步只花 2 分钟，却能避免写错结论 |
| 逐动作记录 URL + desc 长度 | 点「展开」后 URL 从 `/explore/<id>?xsec_token=…` 变成 `/explore`，`#detail-desc` 归零。点击明细显示命中了 **`去首页，发现更多笔记`** | 展开按钮必须**双重过滤**：容器限定（`.comment-item`/`.parent-comment`）+ 文本黑名单（`去首页|发现更多|更多笔记|下载|登录|广告|相关推荐`）。全页 `document.querySelectorAll('span,div,a')` + `/更多/` 正则必踩 |
| 修复后连跑 | 35 篇 → 34 篇有正文（97%），1 篇纯图（评论照常拿 15 条）；81 次详情请求 **0 个 461** | 生产基线：`waitUntil:'commit'` + 等 4.2s + 6 轮安全展开，间隔 6–10s，约 4.5s/篇 |
| 坑 3「不要靠 DOM 取正文，要拦 feed API」 | 本次实测 `api/sns/web/v1/feed` 返回 **61 字节空壳**（`{"code":0,"msg":"成功"}`），`#detail-desc` 反而稳定 | 该结论已在 `sites/xiaohongshu.com.md` 标注作废。**旧结论要定期用新数据复核，不能一直挂着** |

### 56.1 三步归因法（写进 SOP，凡「抓不到」都先跑一遍）

```
1. 查 URL：page.url() 还在 /explore/<noteId> 吗？
   → 不在 = 脚本把页面点跑了（本站坑 7 型）
2. 查响应：有 461/471 或跳 captcha 吗？
   → 有 = 真风控，立即熔断
3. 查内容：URL 正常、desc=0，但评论有值？
   → 是 = 纯图片/视频笔记，本来没正文，不是失败
```

三问走完还空，才允许怀疑平台限流。**任何「软限流/静默限流」的结论，必须先给出「关掉可疑操作后症状消失」的对照实验。**

### 56.2 本次的元教训

给用户的报告里写「触发软限流」是**有代价的**——它会让用户以为「平台封了我们，只能少抓点」，从而接受一个本可以 100% 解决的数据缺口。
**凡是写进结论的「平台行为」，都要能指出是哪一行代码/哪一个响应得出的；指不出来的，只能写「疑似」，并且要标出验证方法。**

### 56.3 落地位置

- 规则正文：`sites/xiaohongshu.com.md` → 坑 7、详情页 DOM 安全操作规约、判据优先级、节流参数（已更新）
- 可复用脚本：`F:/despseekharness/crawler/xhs_fixed_crawl.js`（安全展开 + URL 守卫 + 逐篇落盘）
- 反例存档：`xhs_xqd_detail.js`（旧脚本，保留作为「不要这么写」的对照）

---

## 五十七、登录态「每天都要重登」的真正根因：profile 用错了，不是 token 过期（2026-11-27 实测，用户质疑后排查）

| 场景 | 现象 | 对策（已实现） |
|---|---|---|
| 脉脉/小红书「昨天刚登录，今天新窗口又要登录」 | 起的是 `profiles/unified`（空壳），登录态实际在 `profiles/maimai.cn` | 开工前读 `profiles/LEDGER.md` 按台账取 profile；`node lib/research.js --doctor` 30 秒定位 |
| 只看 `cookies/*.json` 判过期 | `seid`/`session` 天天过期 → 误报"每天要重登" | 登录判据只看 `access_token`（约 30 天）；`--doctor` 已内置此判据 |
| 小红书 CDP 模式搜索区空白 | cookie 在文件里、profile 里没有，引擎不注入 | `research.js` 已默认注入 `cookies/xiaohongshu.json`（`--no-xhs-inject` 可关） |
| 工具起不来 Chrome（旧结论） | 前台调用被 Job Object 回收 | 后台托管启动（`run_in_background`）+ 非默认 user-data-dir，已实测可行 |

### 57.1 症状与用户原话

> 「我昨天刚登录完脉脉，今天的新窗口又需要我登录……如果是你没有复用登录态导致我每次手动登录，则需要优化登录态保存和复用流程。」

第一反应很容易误判成「脉脉强制每日登录」。**实测证明不是。**

### 57.2 三层根因（按贡献度排序）

**第一层（真凶）：agent 用了一个空的 profile。**
- 登录态真实存放在 `profiles/maimai.cn/`（其 `Default/Network/Cookies` 最后写入时间 = 用户上次登录时间）。
- 而 SKILL.md §3.3.1 写着「统一 profile（`profiles/unified`）是多站点首选」，agent 照着启动了 `unified` —— 那是**新建的空库**，自然要求登录。
- 同一份登录态，切到 `maimai.cn` profile 后**立即恢复正常**（社区首页、用户菜单、可发动态全部在）。

**第二层（复发机制）：文档里两套方案并存且没有裁决。**
§3.3「每站点一个 profile」与 §3.3.1「统一 profile 多站点首选」同时存在，谁是真源没写。只要并存，下一次 agent 还会挑错。

**第三层（判断干扰）：`cookies/maimai.json` 里的短效字段是假线索。**
`seid`、`session`、`csrftoken`、`HWWAFSESID` 都是 SESSION / 24h 级，导出后往往已过期；**但真正决定登录的是 `access_token`，有效期约 30 天**。

### 57.3 脉脉 Cookie 生命周期（2026-11-27 实测，别再被 seid 骗）

| Cookie | 有效期 | 是否决定登录 | 说明 |
|---|---|---|---|
| `access_token` | **约 30 天** | ✅ 是 | 2026-11-27 查看：有效至 2026-12-26 |
| `u` / `u.sig` | 约 30 天 | ✅ 是 | 与 access_token 同批 |
| `channel` / `maimai_version` | 约 30 天 | 辅助 | — |
| `seid` | 24h | ❌ 否 | **过期也能正常浏览**（实测缺 seid 仍可用） |
| `session` | 24h | ❌ 否 | 同上 |
| `guid` | 约 5 天 | 辅助 | — |
| `_buuid` / `AGL_USER_ID` / `__snaker__id` | 1 年 | ❌ 否 | 设备指纹 |

**结论：脉脉登录态能撑 3~4 周，不是每日登录站。** 判断登录态**只看 `access_token` 是否存在且未过期**，不要看 seid/session。

### 57.4 30 秒判别法：是「用错 profile」还是「真过期」

```bash
# 1) 看登录态写在哪个 profile（谁最近被写过，登录就在哪）
for p in <引擎根>/profiles/*/; do
  echo -n "$p "; stat -c '%y' "$p/Default/Network/Cookies" 2>/dev/null || echo "(无 Cookies 库)"
done

# 2) 用该 profile 起浏览器后，直接读 cookie（不用打开页面，避免卡住）
#    access_token 在 → 登录态活着；不在 → 真过期，让用户扫一次
```

判别表：

| 现象 | 结论 |
|---|---|
| 目标 profile 的 Cookies 库是**几分钟前刚建的**、体积 ~20KB | **agent 用错了 profile**（用了空库） |
| Cookies 库是**上次登录时间**、且里面有 `access_token` | 登录态在，问题在参数/端口/profile 传错 |
| profile 里 `access_token` 缺失或已过期 | **真过期**，走 Phase 5 让用户扫一次 |

### 57.5 正解（已落机器层）

1. **单一真源 + 台账**：`profiles/LEDGER.md` 记录「站点 → profile / cookie 文件 → 最后验证时间」，agent 开工前先读台账，**禁止临场选 profile**。
2. **`--doctor` 登录态自检**：`node lib/research.js --doctor` 一次性报告各站登录态（profile 路径、access_token 是否存在与到期时间），不用打开页面、不烧风控配额。
3. **固定启动命令**：`tools/start-crawl-chrome.cmd`（固定端口 + 固定 profile，**不杀任何 Chrome 进程**）。

### 57.6 反例（不要这么干）

- ❌ 看到「要登录」就先让用户扫码 —— 先查 profile 对不对，80% 的情况根本不用重登。
- ❌ 只检查 `cookies/*.json` 的过期时间就判定「登录失效」—— seid/session 天天过期，会误报。
- ❌ 为图省事随手用 `profiles/unified` —— 那是空壳，除非台账里明确写着它装着该站登录态。
