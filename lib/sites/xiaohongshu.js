'use strict';
/**
 * 小红书采集器（关键词驱动，需登录态）
 * 关键：笔记链接必须带 xsec_token，否则 404。token 只能从搜索 API 拿。
 * API: POST so.xiaohongshu.com/api/sns/web/v2/search/notes
 */

const sleep = ms => new Promise(r => setTimeout(r, ms));
const SEARCH_API = /so\.xiaohongshu\.com\/api\/sns\/web\/v2\/search\/notes/;

// ---------- 风控熔断（2026-11-10 新增）----------
// 依据：headless + 高频请求触发账号级风控后，搜索 API 返回 461，首页 302 到验证码页。
// 原则：风控是终止信号，不是重试信号（借 agent-reach 的 PLATFORM_BLOCKED 语义）。
const RISK = {
  blockedStatus: [461],
  captchaUrl: /website-login\/captcha/,
  rateLimitCode: 40006,
};
const THROTTLE = { searchMs: 10000, detailMs: 9000 };

class RiskControlError extends Error {
  constructor(msg, evidence) {
    super(msg);
    this.name = 'RiskControlError';
    this.evidence = evidence;
    this.requiresHuman = true; // 需要用户在官方页面处理，agent 不得绕过
  }
}

// 统一风控检查：URL 跳验证码 / 响应状态码 461
function attachRiskWatch(page) {
  const hits = [];
  const onResp = r => {
    if (RISK.blockedStatus.includes(r.status()) && /xiaohongshu\.com/.test(r.url())) {
      hits.push({ status: r.status(), url: r.url().slice(0, 120) });
    }
  };
  page.on('response', onResp);
  return {
    hits,
    async assertClean(stage) {
      const cur = page.url();
      if (RISK.captchaUrl.test(cur)) {
        throw new RiskControlError(
          `小红书风控（${stage}）：页面跳转到验证码，需要本人用小红书 APP 扫码`,
          { stage, url: cur.slice(0, 160) });
      }
      if (hits.length) {
        throw new RiskControlError(
          `小红书风控（${stage}）：接口返回 ${hits[0].status}，账号已被标记为机器流量`,
          { stage, hits: hits.slice(0, 3) });
      }
    },
    detach() { page.off('response', onResp); },
  };
}

async function searchKeyword(page, kw, { scrolls = 8, waitMs = 2000 } = {}) {
  const captured = [];
  const handler = async r => {
    if (!SEARCH_API.test(r.url())) return;
    try {
      const j = JSON.parse(await r.text());
      if (j.data && j.data.items) captured.push(...j.data.items);
    } catch (e) { }
  };
  const watch = attachRiskWatch(page);
  page.on('response', handler);

  await page.goto(`https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(kw)}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(5500);
  await watch.assertClean('search');
  if (await page.evaluate(() => /登录后查看/.test(document.body.innerText))) {
    watch.detach();
    page.off('response', handler);
    throw new Error('小红书未登录：请先在 CDP 浏览器里登录 xiaohongshu.com');
  }
  for (let i = 0; i < scrolls; i++) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => { });
    await sleep(waitMs);
  }
  page.off('response', handler);
  await watch.assertClean('search-scroll');
  watch.detach();

  // 卡片时间文案：搜索 API 不返回发布时间，新鲜度过滤只能从 DOM 取（2026-11-27 并入 xhs-grab 能力）
  // 真实结构（2026-11-27 实测）：DIV.time 在 DIV.name-time-wrapper 内，再上 A.author → DIV.card-bottom-wrapper；
  // 而卡片链接 a[href*="/search_result/"] 在另一支。所以必须「从 .time 向上找包含笔记链接的祖先」，
  // 不能「从链接向下找 .time」——后者在网格布局里会命中错误的兄弟节点或取到空。
  const domCards = await page.evaluate(() => {
    const out = [];
    const re = /(?:search_result|explore)\/([0-9a-f]{16,})/;
    for (const t of document.querySelectorAll('.time')) {
      const txt = (t.innerText || '').trim();
      if (!txt) continue;
      let el = t, id = null;
      for (let i = 0; i < 9 && el && el.querySelector; i++) {
        const a = el.querySelector('a[href*="/search_result/"], a[href*="/explore/"]');
        if (a) {
          const m = (a.getAttribute('href') || '').match(re);
          if (m) { id = m[1]; break; }
        }
        el = el.parentElement;
      }
      if (id) out.push({ id, timeText: txt });
    }
    return out;
  }).catch(() => []);
  const timeById = new Map(domCards.map(c => [c.id, c.timeText]));

  const byId = new Map();
  for (const it of captured) {
    if (!it.id) continue;
    const nc = it.note_card || {};
    const u = nc.user || {};
    const ii = nc.interact_info || {};
    const timeText = timeById.get(it.id) || '';
    byId.set(it.id, {
      id: it.id,
      xsec_token: it.xsec_token || '',
      title: nc.display_title || '',
      author: u.nickname || u.nick_name || '',
      likes: ii.liked_count || '',
      timeText,
      ageDays: parseAgeDays(timeText),
      url: `https://www.xiaohongshu.com/explore/${it.id}?xsec_token=${it.xsec_token || ''}`,
    });
  }
  const list = [...byId.values()];
  // DOM 里只渲染了约 30 张可见卡片，而 API 会返回 80+ 条 → 未被渲染的帖子没有时间字段。
  // 两者都是「按展示顺序」排列，所以用位置兜底补齐（id 命中优先，位置仅作 fallback，且不覆盖已有值）。
  if (domCards.length) {
    list.forEach((n, i) => {
      if (!n.timeText && domCards[i] && (!domCards[i].id || domCards[i].id === n.id || i < domCards.length)) {
        n.timeText = domCards[i].timeText || '';
        n.ageDays = parseAgeDays(n.timeText);
        n.timeFrom = 'position';
      }
    });
  }
  return list;
}

// ============ 以下四项并入自 xiaohongshu-grab（2026-11-27），补齐其 B 路线能力 ============

/** 把「刚刚 / 12分钟前 / 3小时前 / 4天前 / 昨天 / 08-24 / 2026-08-24」解析成「距今多少天」；解析不出返回 null */
function parseAgeDays(text) {
  if (!text) return null;
  const s = String(text).trim();
  if (/刚刚|秒前/.test(s)) return 0;
  let m = s.match(/(\d+)\s*分钟前/); if (m) return +m[1] / 1440;
  m = s.match(/(\d+)\s*小时前/); if (m) return +m[1] / 24;
  m = s.match(/(\d+)\s*天前/); if (m) return +m[1];
  if (/昨天/.test(s)) return 1;
  if (/前天/.test(s)) return 2;
  m = s.match(/(\d{1,2})-(\d{1,2})$/);
  if (m) {
    const now = new Date();
    let d = new Date(now.getFullYear(), +m[1] - 1, +m[2]);
    if (d > now) d = new Date(now.getFullYear() - 1, +m[1] - 1, +m[2]); // 跨年：08-24 出现在 1 月
    return Math.round((now - d) / 864e5);
  }
  m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return Math.round((Date.now() - new Date(+m[1], +m[2] - 1, +m[3])) / 864e5);
  return null;
}

/**
 * 按新鲜度过滤。
 * 默认【严格】：解析不出时间的（DOM 未渲染的卡片）一律丢弃，并回报丢弃数——
 * 否则「近 7 天」里混进 30 篇无时间的帖子，过滤等于没做（2026-11-27 实测踩过）。
 * 需要「宁多勿少」时传 keepUnknown=true。
 */
function filterFresh(notes, freshDays, { keepUnknown = false } = {}) {
  if (!freshDays || freshDays <= 0) return notes;
  const unknown = notes.filter(n => n.ageDays == null).length;
  const kept = notes.filter(n => n.ageDays != null && n.ageDays <= freshDays);
  kept.droppedUnknown = keepUnknown ? 0 : unknown;
  if (keepUnknown) kept.push(...notes.filter(n => n.ageDays == null));
  return kept;
}

/** 低质帖过滤：标题 <4 字、纯符号、无实义样板帖（关键词搜索会灌进大量「好价分享」） */
function filterLowQuality(notes) {
  return notes.filter(n => {
    const t = (n.title || '').trim();
    if (t.length < 4) return false;
    if (/^[\p{P}\p{S}\s]+$/u.test(t)) return false;
    if (/^(好价|分享好价|好价分享|优惠|优惠分享|省钱)/.test(t)) return false;
    return true;
  });
}

/**
 * 多关键词 + 去重扩量。
 * 为什么必须这么做：小红书搜索页滚动不续拉（反复滚只返回同一批 ~30 条），
 * 扩量只能靠「多关键词矩阵 → 按 note id 去重」，写滚动循环没有用。
 */
async function collectNotes(page, keywords, { perKw = 30, freshDays = 0, fresh = true, keepUnknownFresh = false, quality = true, gapMs = 10000, log = () => { } } = {}) {
  const seen = new Map();
  for (let i = 0; i < keywords.length; i++) {
    const kw = keywords[i];
    if (i > 0) await sleep(gapMs); // 同平台两次搜索至少隔 10 秒
    let got = [];
    try { got = await searchKeyword(page, kw, { scrolls: 3, waitMs: 1800 }); } catch (e) { log(`  ✗ 「${kw}」${e.message}`); continue; }
    let added = 0;
    for (const n of got.slice(0, perKw)) {
      if (!seen.has(n.id)) { seen.set(n.id, { ...n, keyword: kw }); added++; }
    }
    log(`  「${kw}」抓到 ${got.length}，新增 ${added}`);
  }
  let list = [...seen.values()];
  if (quality) { const b = list.length; list = filterLowQuality(list); log(`低质过滤 ${b} → ${list.length}`); }
  if (fresh && freshDays) {
    const b = list.length;
    list = filterFresh(list, freshDays, { keepUnknown: keepUnknownFresh });
    const dropped = list.droppedUnknown || 0;
    log(`近 ${freshDays} 天过滤 ${b} → ${list.length}` + (dropped ? `（丢弃 ${dropped} 篇无时间字段：DOM 未渲染）` : ''));
  }
  return list;
}

const csvCell = v => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
function toCsv(notes) {
  const cols = ['id', 'keyword', 'title', 'author', 'likes', 'timeText', 'ageDays', 'url'];
  return [cols.join(',')].concat(notes.map(n => cols.map(c => csvCell(n[c])).join(','))).join('\n');
}
function toJsonl(notes) {
  return notes.map(n => JSON.stringify(n)).join('\n');
}

async function noteDetail(page, note) {
  const watch = attachRiskWatch(page);
  await page.goto(note.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(5000);
  await watch.assertClean('detail');
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => {
      const t = [...document.querySelectorAll('div,span,button')].find(e => {
        const s = (e.innerText || '').trim();
        return /^(展开\d*条?评论|查看更多评论|加载更多|点击展开)/.test(s) && s.length < 25;
      });
      if (t) t.click();
      window.scrollTo(0, document.body.scrollHeight);
    }).catch(() => { });
    await sleep(1500);
  }
  return page.evaluate(() => {
    const g = s => { const e = document.querySelector(s); return e ? (e.innerText || '').trim() : ''; };
    const timeRe = /(\d+\s*天前|\d+\s*小时前|\d+\s*分钟前|\d+\s*秒前|刚刚|昨天|前天|\d{1,2}-\d{1,2})/;
    let best = null, bestN = 0;
    for (const el of document.querySelectorAll('div')) {
      const kids = Array.from(el.children);
      if (kids.length < 2 || kids.length > 300) continue;
      const n = kids.filter(k => timeRe.test(k.innerText || '')).length;
      if (n > bestN) { bestN = n; best = el; }
    }
    const comments = [];
    if (best && bestN >= 1) {
      for (const k of Array.from(best.children)) {
        const t = (k.innerText || '').replace(/\s+/g, ' ').trim();
        if (t.length > 3 && t.length < 800) comments.push(t);
      }
    }
    return {
      content: g('#detail-desc') || g('.note-content') || g('[class*=note-text]') || '',
      comments,
    };
  });
}

module.exports = {
  name: 'xiaohongshu',
  searchKeyword, noteDetail,
  // 并入自 xiaohongshu-grab（2026-11-27）：多关键词扩量 / 新鲜度 / 低质过滤 / 导出
  parseAgeDays, filterFresh, filterLowQuality, collectNotes, toCsv, toJsonl,
};
