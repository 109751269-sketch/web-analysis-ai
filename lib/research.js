'use strict';
/**
 * research.js — 职场口碑调研单入口
 *
 * 一条命令跑完所有渠道：脉脉专题 + 脉脉评论 + 牛客评价 + 牛客评论 + 小红书笔记/评论
 *
 * 用法:
 *   node lib/research.js --company=携程 [--out=output/xxx] [--cdp=http://127.0.0.1:9222]
 *   node lib/research.js --company=携程 --sites=maimai,nowcoder    # 只跑指定渠道
 *   node lib/research.js --company=携程 --skip-comments            # 不抓评论
 *
 * 前置:
 *   1. 启动 CDP 浏览器（统一 profile，所有站点登录一次即可）:
 *      chrome.exe --remote-debugging-port=9222 \\
 *        --user-data-dir=C:\Users\sun\.agents\skills\web-analysis-ai\profiles\unified
 *   2. 在该浏览器里登录 脉脉 / 小红书（牛客不需要）
 */

const fs = require('fs');
const path = require('path');
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('C:/Users/sun/.agents/skills/web-analysis-ai/node_modules/playwright')); }

const maimai = require('./sites/maimai.js');
const nowcoder = require('./sites/nowcoder.js');
const xhs = require('./sites/xiaohongshu.js');
const { loadPlaybook } = require('./playbook.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 分站点节流（2026-11-10 新增）----------
// 从 playbooks/<host>.json 读 riskLevel + antiBot.throttle。
// 设计原则：风控严的站放慢，无风控的站快抓 —— 不要一刀切。
const SITE_HOSTS = {
  maimai: 'maimai.cn',
  nowcoder: 'nowcoder.com',
  xiaohongshu: 'xiaohongshu.com',
};
// 兜底值：playbook 缺失时用，宁可慢不可封
const FALLBACK_THROTTLE = {
  maimai: { firstScreenMs: 5000, scrollMs: 1800, commentMs: 3000 },
  nowcoder: { evalPageMs: 280, commentPageMs: 260, postMs: 200 },
  xiaohongshu: { searchMs: 10000, detailMs: 9000 },
};

function throttleFor(site) {
  const host = SITE_HOSTS[site];
  let pb = null;
  try { pb = host ? loadPlaybook('https://' + host + '/') : null; } catch (e) { }
  const t = (pb && pb.antiBot && pb.antiBot.throttle) || {};
  return {
    ...FALLBACK_THROTTLE[site],
    ...t,
    riskLevel: (pb && pb.riskLevel) || 'unknown',
  };
}

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const p = argv.find(a => a.startsWith(`--${k}=`));
  return p ? p.slice(k.length + 3) : d;
};
const flag = k => argv.includes(`--${k}`);

const company = arg('company');
const DOCTOR = flag('doctor');
if (!company && !DOCTOR) {
  console.error('usage: node lib/research.js --company=携程 | --doctor [--cdp=URL]');
  console.error('       node lib/research.js --doctor        # 只做登录态自检，不抓数据');
  process.exit(1);
}

const OUT = arg('out', path.join(process.cwd(), 'output', `research_${company}_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`));
// 每站点可用独立 CDP 端口（不同 profile 各占一个），默认全用 --cdp
// 例：--cdp-maimai=http://127.0.0.1:9222 --cdp-xhs=http://127.0.0.1:9223
const CDP = arg('cdp', 'http://127.0.0.1:9222');
const cdpFor = site => {
  const key = site === 'xiaohongshu' ? 'cdp-xhs' : site === 'maimai' ? 'cdp-maimai' : `cdp-${site}`;
  return arg(key, CDP);
};
const sites = (arg('sites', 'maimai,nowcoder,xiaohongshu')).split(',').map(s => s.trim());

// ---------- 登录态单一真源（2026-11-27 定版，见 SKILL.md §3.3.0 / profiles/LEDGER.md）----------
// 铁律：按台账取 profile，禁止临场猜。judge 登录态只看 authKey，不看 seid/session（24h 级干扰项）。
const ENGINE_ROOT = path.resolve(__dirname, '..');
const PROFILE_LEDGER = {
  maimai: { profile: 'profiles/maimai.cn', cookieFile: 'cookies/maimai.json', authKey: 'access_token', label: '脉脉' },
  xiaohongshu: { profile: null, cookieFile: 'cookies/xiaohongshu.json', authKey: 'web_session', label: '小红书' },
  nowcoder: { profile: null, cookieFile: null, authKey: null, label: '牛客' },
  // X 不在 research.js 的渠道里（走 crawl.js），但 profile 存在台账中，登记以消除 doctor 的"未登记"告警
  x: { profile: 'profiles/x.com', cookieFile: 'cookies/x.com.json', authKey: 'auth_token', label: 'X' },
};
const ledgerOf = site => PROFILE_LEDGER[site] || {};
const profilePath = site => (ledgerOf(site).profile ? path.join(ENGINE_ROOT, ledgerOf(site).profile) : null);
const cookiePath = site => (ledgerOf(site).cookieFile ? path.join(ENGINE_ROOT, ledgerOf(site).cookieFile) : null);

function cookiesDbInfo(prof) {
  const db = path.join(prof, 'Default', 'Network', 'Cookies');
  if (!fs.existsSync(db)) return null;
  const st = fs.statSync(db);
  return { mtime: st.mtime.toISOString().slice(0, 16).replace('T', ' '), kb: Math.round(st.size / 1024) };
}

/** 把 cookies/<host>.json 注入到已挂载的 context（CDP 模式下脉脉禁止注入，小红书必须注入） */
async function injectCookieFile(ctx, site) {
  const cf = cookiePath(site);
  if (!cf || !fs.existsSync(cf)) return 0;
  let arr;
  try {
    const j = JSON.parse(fs.readFileSync(cf, 'utf8'));
    arr = Array.isArray(j) ? j : (j.cookies || []);
  } catch (e) { return 0; }
  const host = SITE_HOSTS[site] || '';
  const cs = arr.filter(c => (c.domain || '').includes(host)).map(c => ({
    name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
    secure: !!c.secure, httpOnly: !!c.httpOnly,
    expires: typeof c.expirationDate === 'number' ? c.expirationDate : -1,
  }));
  if (!cs.length) return 0;
  await ctx.addCookies(cs).catch(() => { });
  return cs.length;
}

/** 登录态自检：不打开页面、不烧风控配额 */
async function doctor() {
  log('=== 登录态自检（--doctor）===');
  log(`引擎根: ${ENGINE_ROOT}`);
  // 台账一致性：profiles/ 下应只保留台账登记的那几个 profile（2026-11-27 定：只维护一份，多余的一律归档）
  try {
    const pdir = path.join(ENGINE_ROOT, 'profiles');
    const dirs = fs.existsSync(pdir)
      ? fs.readdirSync(pdir, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('_')).map(d => d.name)
      : [];
    const declared = new Set(Object.values(PROFILE_LEDGER).map(e => (e.profile || '').replace(/^profiles\//, '')).filter(Boolean));
    const extra = dirs.filter(d => !declared.has(d));
    log(`profiles/ 现存: ${dirs.join(', ') || '(空)'}｜台账登记: ${[...declared].join(', ') || '(无)'}`);
    if (extra.length) log(`   ⚠ 有未登记的 profile：${extra.join(', ')} → 不是台账真源，别用它抓数；多余请移到 profiles/_archive/`);
  } catch (e) { /* 读不到目录不影响判定 */ }
  const cdpDefault = arg('cdp', 'http://127.0.0.1:9222');
  const targets = sites.length ? sites : Object.keys(PROFILE_LEDGER);
  for (const site of targets) {
    const e = ledgerOf(site);
    let line = `[${site}] ${e.label || ''}`;
    const pp = profilePath(site);
    if (pp) {
      const info = cookiesDbInfo(pp);
      line += info
        ? ` profile=${e.profile} Cookies库改写=${info.mtime} (${info.kb}KB)`
        : ` profile=${e.profile} ⚠ 无 Default/Network/Cookies`;
    } else {
      line += ' profile=（无，靠 cookie 文件注入）';
    }
    const cf = cookiePath(site);
    if (cf) line += fs.existsSync(cf) ? ' cookieFile=✓' : ' cookieFile=✗缺失';
    log(line);

    if (!e.authKey) { log(`   └ 无需登录`); continue; }
    // 无 profile 的站（靠 cookie 文件注入）：直接读文件里的 authKey 有效期，不连浏览器
    if (!pp) {
      try {
        const j = JSON.parse(fs.readFileSync(cf, 'utf8'));
        const arr = Array.isArray(j) ? j : (j.cookies || []);
        const hit = arr.find(c => c.name === e.authKey);
        const exp = hit && (hit.expirationDate || hit.expires);
        if (!hit) log(`   └ cookie 文件内无 ${e.authKey} → 需重新登录并导出`);
        else if (exp > 0 && exp < Date.now() / 1000) log(`   └ cookie 文件内 ${e.authKey} 已过期 (${new Date(exp * 1000).toISOString().slice(0, 10)}) → 需重登`);
        else log(`   └ cookie 文件内 ${e.authKey} 存在，到期 ${exp > 0 ? new Date(exp * 1000).toISOString().slice(0, 10) : 'SESSION'}（抓取时注入）`);
      } catch (err) { log(`   └ cookie 文件不可读: ${err.message}`); }
      continue;
    }
    // CDP 实读（浏览器没起就跳过，不算失败）
    const url = arg(site === 'xiaohongshu' ? 'cdp-xhs' : site === 'maimai' ? 'cdp-maimai' : `cdp-${site}`, cdpDefault);
    let b = null;
    try {
      b = await chromium.connectOverCDP(url, { timeout: 4000 });
      const ctx0 = b.contexts()[0];
      const cks = ctx0 ? await ctx0.cookies() : [];
      const hit = cks.find(c => c.name === e.authKey);
      const now = Date.now() / 1000;
      if (!hit) log(`   └ CDP ${url}: ✗ 该 context 内无 ${e.authKey} → 登录态不在这里`);
      else if (hit.expires > 0 && hit.expires < now) log(`   └ CDP ${url}: ✗ ${e.authKey} 已过期 (${new Date(hit.expires * 1000).toISOString().slice(0, 10)})`);
      else log(`   └ CDP ${url}: ✓ ${e.authKey} 存在，到期 ${hit.expires > 0 ? new Date(hit.expires * 1000).toISOString().slice(0, 10) : 'SESSION'}`);
    } catch (err) {
      log(`   └ CDP ${url}: 未连接（浏览器没起，跳过实读）`);
    } finally {
      try { if (b) await b.close(); } catch (e) { /* CDP 断连不影响结论 */ }
    }
  }
  log('判据：Cookies 库是"几分钟前刚建/约 20KB"= 用错空 profile，别让用户扫码；authKey 缺失或过期 = 真过期。');
}

const skipComments = flag('skip-comments');
const XHS_KEYWORDS = arg('xhs-keywords', `${company} 工作体验,${company} 加班,${company} 值得去吗`).split(',').map(s => s.trim());
const MM_SCROLLS = parseInt(arg('mm-scrolls', '30'), 10);
const XHS_DETAIL_N = parseInt(arg('xhs-detail', '15'), 10);

fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log('[research]', ...a);

// 启动时打印各站节流档位，便于确认风控策略已生效
for (const s of sites) {
  const t = throttleFor(s);
  log(`节流[${s}] riskLevel=${t.riskLevel}`, JSON.stringify(
    Object.fromEntries(Object.entries(t).filter(([k]) => k !== 'riskLevel'))));
}

(async () => {
  if (DOCTOR) { await doctor(); return; }
  const report = {
    company,
    generatedAt: new Date().toISOString(),
    config: { sites, cdp: CDP, skipComments, xhsKeywords: XHS_KEYWORDS },
    data: { maimai: null, nowcoder: null, xiaohongshu: null },
    errors: [],
  };

  // ---------- 牛客（不需要浏览器）----------
  if (sites.includes('nowcoder')) {
    try {
      log('牛客: 搜索公司…');
      const co = await nowcoder.findCompany(company);
      if (!co) {
        report.errors.push('nowcoder: 未找到公司');
      } else {
        log(`牛客: ${co.companyName} (id=${co.companyId})，抓评价…`);
        const evals = await nowcoder.collectEvaluations(co.companyId);
        log(`牛客: ${evals.length} 条评价`);
        let cmts = [];
        if (!skipComments) {
          const targets = evals.slice(0, 90).filter(r => (r.frequencyData || {}).commentCnt > 0);
          log(`牛客: 抓 ${targets.length} 帖评论…`);
          const ncThrottle = throttleFor('nowcoder');
          for (const r of targets) {
            try {
              const c = await nowcoder.collectComments(r.contentId);
              if (c.length) cmts.push({ contentId: r.contentId, title: (r.contentData || {}).title || '', comments: c });
            } catch (e) { }
            // 牛客无风控，按分册可快抓
            await sleep(ncThrottle.postMs || 200);
          }
          log(`牛客: ${cmts.reduce((a, b) => a + b.comments.length, 0)} 条评论`);
        }
        report.data.nowcoder = { companyId: co.companyId, companyName: co.companyName, evaluations: evals, commentPosts: cmts };
        fs.writeFileSync(path.join(OUT, 'nowcoder.json'), JSON.stringify(report.data.nowcoder, null, 1), 'utf8');
      }
    } catch (e) {
      report.errors.push('nowcoder: ' + e.message);
      log('牛客失败:', e.message);
    }
  }

  // ---------- 需要浏览器的渠道：每站点独立 CDP 连接 ----------
  const conns = new Map();   // site -> { browser, page }
  async function conn(site) {
    if (conns.has(site)) return conns.get(site);
    const url = cdpFor(site);
    log(`连接 CDP[${site}]: ${url}`);
    const browser = await chromium.connectOverCDP(url, { timeout: 20000 });
    const ctx = browser.contexts()[0] || await browser.newContext();
    const page = await ctx.newPage();
    const c = { browser, page };
    conns.set(site, c);
    return c;
  }

  // ---------- 脉脉 ----------
  if (sites.includes('maimai')) {
    let page = null;
    try { page = (await conn('maimai')).page; }
    catch (e) {
      report.errors.push('maimai CDP 失败: ' + e.message);
      log('脉脉 CDP 失败:', e.message);
    }
    try {
      report.data.maimai = { topics: {}, comments: [] };
      for (const [key, url] of Object.entries(maimai.TOPICS)) {
        log(`脉脉: ${key}…`);
        const posts = await maimai.collectPosts(page, url, { scrolls: MM_SCROLLS });
        const hit = posts.filter(p => p.text.includes(company));
        log(`脉脉 ${key}: ${posts.length} 帖，含「${company}」${hit.length} 帖`);
        report.data.maimai.topics[key] = { url, total: posts.length, hit: hit.length, posts: hit };
        fs.writeFileSync(path.join(OUT, `maimai_${key}.json`), JSON.stringify(report.data.maimai.topics[key], null, 1), 'utf8');
      }

      if (!skipComments && report.data.maimai) {
        const withCmts = [];
        for (const t of Object.values(report.data.maimai.topics)) {
          for (const p of t.posts) if (p.cmts > 0) withCmts.push(p);
        }
        const uniq = [...new Map(withCmts.map(p => [p.id, p])).values()].slice(0, 40);
        log(`脉脉: 抓 ${uniq.length} 帖评论…`);
        const mmThrottle = throttleFor('maimai');
        for (const p of uniq) {
          try {
            const c = await maimai.collectComments(page, p);
            if (c.comments.length) report.data.maimai.comments.push(c);
            log(`  [${report.data.maimai.comments.length}/${uniq.length}] ${c.comments.length} 评论`);
          } catch (e) { }
          await sleep(mmThrottle.commentMs || 3000);
        }
        fs.writeFileSync(path.join(OUT, 'maimai_comments.json'), JSON.stringify(report.data.maimai.comments, null, 1), 'utf8');
      }
    } catch (e) {
      report.errors.push('maimai: ' + e.message);
      log('脉脉失败:', e.message);
    }
  }

  // ---------- 小红书 ----------
  if (sites.includes('xiaohongshu')) {
    const xhsThrottle = throttleFor('xiaohongshu');
    let page = null;
    try {
      const c = await conn('xiaohongshu');
      page = c.page;
      // 小红书登录态存在 cookies/xiaohongshu.json（不在 profile 里）→ CDP 模式必须注入，
      // 否则搜索区静默空白（2026-11-27 实测）。脉脉相反：单会话站，禁止注入。
      if (!flag('no-xhs-inject')) {
        const n = await injectCookieFile(page.context(), 'xiaohongshu');
        if (n) log(`小红书: 已注入 ${n} 条 cookie（来自 ${ledgerOf('xiaohongshu').cookieFile}）`);
        else log('小红书: 未注入 cookie（文件缺失或无匹配域名）→ 可能搜索区空白');
      }
    } catch (e) {
      report.errors.push('xiaohongshu CDP 失败: ' + e.message);
      log('小红书 CDP 失败:', e.message);
    }
    if (page) try {
      report.data.xiaohongshu = { keywords: {} };
      // 并入 xiaohongshu-grab 的 B 路线能力（2026-11-27）：
      //   多关键词矩阵 → 按 note id 去重扩量（搜索页滚动不续拉，滚循环无效）
      //   → 低质帖过滤 → 近 N 天新鲜度过滤 → 可选导出 CSV/JSONL
      const freshDays = parseInt(arg('xhs-fresh', '0'), 10);
      const perKw = parseInt(arg('xhs-per-kw', '30'), 10);
      log(`小红书: 关键词 ${XHS_KEYWORDS.length} 个 × 每词 ${perKw} 条｜新鲜度 ${freshDays ? '近 ' + freshDays + ' 天' : '不限'}`);
      const pool = await xhs.collectNotes(page, XHS_KEYWORDS, {
        perKw, freshDays, gapMs: xhsThrottle.searchMs || 10000,
        keepUnknownFresh: flag('xhs-fresh-keep-null'),
        log: m => log(m),
      });
      log(`小红书: 去重 + 过滤后 ${pool.length} 篇，按热度取前 ${XHS_DETAIL_N} 篇读详情`);

      // 详情：按点赞数降序，避免把配额浪费在 0 赞帖上
      const num = v => { const s = String(v || '').replace(/[^\d.万]/g, ''); return /万/.test(v) ? parseFloat(s) * 10000 : (parseFloat(s) || 0); };
      const take = pool.slice().sort((a, b) => num(b.likes) - num(a.likes)).slice(0, XHS_DETAIL_N);
      const details = [];
      for (let i = 0; i < take.length; i++) {
        try {
          const d = await xhs.noteDetail(page, take[i]);
          details.push({ ...take[i], ...d });
          log(`  [${i + 1}/${take.length}] ${(take[i].title || '').slice(0, 24)} 评论${(d.comments || []).length}`);
        } catch (e) {
          if (e.name === 'RiskControlError') {
            report.errors.push('xiaohongshu 风控中断: ' + e.message);
            log('⛔ 风控中断，停止小红书采集:', e.message);
            throw e;
          }
        }
        await sleep(xhsThrottle.detailMs || 9000);
      }

      report.data.xiaohongshu = { keywords: { all: { count: pool.length, notes: pool, details } }, freshDays, perKw };
      fs.writeFileSync(path.join(OUT, 'xhs_all.json'), JSON.stringify({ freshDays, perKw, notes: pool, details }, null, 1), 'utf8');

      // 导出（对齐 xhs-grab 的 notes.csv / notes.jsonl）
      const exp = (arg('xhs-export', 'csv,jsonl') || '').split(',').map(s => s.trim()).filter(Boolean);
      if (exp.includes('csv')) fs.writeFileSync(path.join(OUT, 'notes.csv'), '\uFEFF' + xhs.toCsv(pool), 'utf8');
      if (exp.includes('jsonl')) fs.writeFileSync(path.join(OUT, 'notes.jsonl'), xhs.toJsonl(pool), 'utf8');
      if (exp.length) log(`小红书: 已导出 ${exp.join(' / ')} → ${OUT}`);
    } catch (e) {
      report.errors.push('xiaohongshu: ' + e.message);
      log('小红书失败:', e.message);
    }
  }

  // 关闭所有站点的连接（只关自己开的 page 与连接，不杀用户浏览器）
  for (const [site, c] of conns) {
    try { await c.page.close(); } catch (e) { }
    try { await c.browser.close(); } catch (e) { }
    log(`已断开 CDP[${site}]`);
  }

  fs.writeFileSync(path.join(OUT, 'research.json'), JSON.stringify(report, null, 1), 'utf8');
  log('完成 ->', OUT);
  if (report.errors.length) log('错误:', report.errors.join(' | '));
})().catch(e => { console.error('ERR', e.message, e.stack); process.exit(1); });
