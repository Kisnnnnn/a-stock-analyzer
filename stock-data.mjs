/**
 * A 股数据获取 — 七层数据源 (JS 版)
 * 基于东方财富/腾讯/同花顺/新浪/巨潮 免费 API
 *
 * 数据源优先级: 腾讯(不封IP) > 同花顺/新浪/巨潮 > 东财(有风控,已内置限流)
 */

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36";

// ── 东财防封：全局节流 + 会话复用 ────────────────────

let _emLastCall = 0;
const EM_MIN_INTERVAL = 1.0; // 两次东财请求最小间隔(秒)

async function emGet(url, opts = {}) {
  const wait = EM_MIN_INTERVAL - (Date.now() / 1000 - _emLastCall);
  if (wait > 0) {
    await new Promise(r => setTimeout(r, (wait + Math.random() * 0.4) * 1000));
  }
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, ...(opts.headers || {}) },
      ...opts,
    });
    return res;
  } finally {
    _emLastCall = Date.now() / 1000;
  }
}

async function fetchJSON(url, opts = {}) {
  const res = await fetch(url, { headers: { "User-Agent": UA }, ...opts });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ── 东财数据中心统一查询 ──────────────────────────────

const DATACENTER_URL = "https://datacenter-web.eastmoney.com/api/data/v1/get";

async function eastmoneyDatacenter(reportName, { columns = "ALL", filter = "", pageSize = 50, sortColumns = "", sortTypes = "-1" } = {}) {
  const params = new URLSearchParams({
    reportName, columns, filter, pageNumber: "1", pageSize: String(pageSize),
    sortColumns, sortTypes, source: "WEB", client: "WEB",
  });
  const r = await emGet(`${DATACENTER_URL}?${params}`, { timeout: 15000 });
  const d = await r.json();
  return d?.result?.data ?? [];
}

// ── 搜索股票 ──────────────────────────────────────────

export async function searchStock(keyword) {
  const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(keyword)}&type=14&token=D43BF722C8E33BDC906FB84D85E326E8&count=10`;
  const json = await fetchJSON(url);
  const stocks = json?.QuotationCodeTable?.Data ?? [];
  return stocks
    .filter(s => /(沪A|深A|京A|A股)/.test(s.SecurityTypeName || ""))
    .map(s => ({
      code: s.Code,
      name: s.Name,
      market: s.MktNum === "1" ? "沪市" : "深市",
      pinyin: (s.PinYin || "").toLowerCase(),
    }));
}

export async function getStockInfo(code) {
  const list = await searchStock(code);
  return list[0] ?? null;
}

// ── K线数据 ───────────────────────────────────────────

export async function getKLine(code, period = "day", count = 60) {
  const secid = code.startsWith("6") ? `1.${code}` : `0.${code}`;
  const klt = { day: 101, week: 102, month: 103 }[period] ?? 101;
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=${klt}&fqt=1&end=20500101&lmt=${count}`;
  const json = await fetchJSON(url);
  const lines = json?.data?.klines ?? [];
  return lines.map(line => {
    const [date, open, close, high, low, volume, amount] = line.split(",");
    return {
      date, open: +open, close: +close, high: +high, low: +low,
      volume: +volume, amount: +amount,
      changePct: +(((close - open) / open) * 100).toFixed(2),
    };
  });
}

// ── 实时行情 ───────────────────────────────────────────

export async function getRealtime(code) {
  const secid = code.startsWith("6") ? `1.${code}` : `0.${code}`;
  const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${secid}&fields=f43,f44,f45,f46,f47,f48,f50,f51,f57,f58,f60,f116,f117,f162,f167,f168,f169,f170,f171`;
  const json = await fetchJSON(url);
  const d = json?.data ?? {};
  return {
    name: d.f58 ?? "", code: d.f57 ?? code, price: d.f43 ?? 0,
    changePct: d.f170 ?? 0, changeAmt: d.f169 ?? 0,
    high: d.f44 ?? 0, low: d.f45 ?? 0, open: d.f46 ?? 0,
    volume: d.f47 ?? 0, turnover: d.f48 ?? 0,
    pe: d.f162 ?? 0, pb: d.f167 ?? 0,
    totalValue: d.f116 ?? 0, circValue: d.f117 ?? 0,
  };
}

// ── 技术指标 ───────────────────────────────────────────

export function calcMA(kline, days) {
  if (kline.length < days) return null;
  const slice = kline.slice(-days);
  return +(slice.reduce((s, k) => s + k.close, 0) / days).toFixed(2);
}

export function calcStats(kline) {
  if (kline.length < 2) return {};
  const latest = kline[kline.length - 1];
  const weekSlice = kline.slice(-5);
  const monthSlice = kline.slice(-20);
  return {
    todayChange: latest.changePct,
    weekChange: +((latest.close / weekSlice[0].close - 1) * 100).toFixed(2),
    monthChange: monthSlice.length >= 2
      ? +((latest.close / monthSlice[0].close - 1) * 100).toFixed(2) : null,
    ma5: calcMA(kline, 5), ma10: calcMA(kline, 10),
    ma20: calcMA(kline, 20), ma60: calcMA(kline, 60),
    avgVolume: +(weekSlice.reduce((s, k) => s + k.volume, 0) / weekSlice.length).toFixed(0),
  };
}

// ═══════════════════════════════════════════════════════
// Layer 1: 行情层（实时，不封IP）
// ═══════════════════════════════════════════════════════

// ── 1.2 腾讯财经 API — PE/PB/市值/换手率/涨跌停/指数/ETF ──

export async function tencentQuote(codes) {
  const prefixed = codes.map(c => {
    if (c.startsWith("s_")) return c; // 指数: s_sh000001
    if (c.startsWith("6") || c.startsWith("9")) return `sh${c}`;
    if (c.startsWith("8")) return `bj${c}`;
    return `sz${c}`;
  });

  const url = `https://qt.gtimg.cn/q=${prefixed.join(",")}`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  const buf = await res.arrayBuffer();
  const text = new TextDecoder("gbk").decode(buf);
  const result = {};

  for (const line of text.trim().split(";")) {
    if (!line.trim() || !line.includes("=") || !line.includes('"')) continue;
    const key = line.split("=")[0].split("_").pop();
    const vals = line.split('"')[1]?.split("~");
    if (!vals || vals.length < 5) continue;
    const code = key.slice(2);
    const isIndex = vals.length < 40;
    result[code] = {
      name: vals[1],
      price: parseFloat(vals[3]) || 0,
      lastClose: isIndex ? (parseFloat(vals[4]) || 0) : (parseFloat(vals[4]) || 0),
      open: isIndex ? 0 : (parseFloat(vals[5]) || 0),
      // 指数字段: [4]=涨跌额, [5]=涨跌幅, [7]=成交额
      // 个股字段: [31]=涨跌额, [32]=涨跌幅
      changeAmt: parseFloat(vals[isIndex ? 4 : 31]) || 0,
      changePct: parseFloat(vals[isIndex ? 5 : 32]) || 0,
      high: isIndex ? 0 : (parseFloat(vals[33]) || 0),
      low: isIndex ? 0 : (parseFloat(vals[34]) || 0),
      amountWan: parseFloat(vals[isIndex ? 7 : 37]) || 0,
      turnoverPct: isIndex ? 0 : (parseFloat(vals[38]) || 0),
      peTtm: isIndex ? 0 : (parseFloat(vals[39]) || 0),
      amplitudePct: isIndex ? 0 : (parseFloat(vals[43]) || 0),
      mcapYi: isIndex ? 0 : (parseFloat(vals[44]) || 0),
      floatMcapYi: isIndex ? 0 : (parseFloat(vals[45]) || 0),
      pb: isIndex ? 0 : (parseFloat(vals[46]) || 0),
      limitUp: isIndex ? 0 : (parseFloat(vals[47]) || 0),
      limitDown: isIndex ? 0 : (parseFloat(vals[48]) || 0),
      volRatio: isIndex ? 0 : (parseFloat(vals[49]) || 0),
      peStatic: isIndex ? 0 : (parseFloat(vals[52]) || 0),
    };
  }
  return result;
}

// ── 1.3 百度股市通 K线 — 带MA5/MA10/MA20 ──

export async function baiduKLine(code) {
  const url = "https://finance.pae.baidu.com/selfselect/getstockquotation";
  const params = new URLSearchParams({
    all: "1", isIndex: "false", isBk: "false", isBlock: "false",
    isFutures: "false", isStock: "true", newFormat: "1",
    group: "quotation_kline_ab", finClientType: "pc", code, ktype: "1",
  });
  const r = await fetch(`${url}?${params}`, {
    headers: { "User-Agent": UA, Accept: "application/vnd.finance-web.v1+json",
      Origin: "https://gushitong.baidu.com", Referer: "https://gushitong.baidu.com/" },
  });
  const d = await r.json();
  const md = d?.Result?.newMarketData ?? {};
  const keys = md.keys ?? [];
  const rows = (md.marketData ?? "").split(";").filter(Boolean).map(row => {
    const vals = row.split(",");
    const obj = {};
    keys.forEach((k, i) => { obj[k] = vals[i]; });
    return obj;
  });
  return { keys, rows };
}

// ═══════════════════════════════════════════════════════
// Layer 2: 研报层
// ═══════════════════════════════════════════════════════

// ── 2.1 东财研报 API ──

const REPORT_API = "https://reportapi.eastmoney.com/report/list";

export async function eastmoneyReports(code, maxPages = 5) {
  const allRecords = [];
  for (let page = 1; page <= maxPages; page++) {
    const params = new URLSearchParams({
      industryCode: "*", pageSize: "100", industry: "*",
      rating: "*", ratingChange: "*",
      beginTime: "2000-01-01", endTime: "2030-01-01",
      pageNo: String(page), fields: "", qType: "0",
      orgCode: "", code, rcode: "",
    });
    const r = await emGet(`${REPORT_API}?${params}`, {
      headers: { Referer: "https://data.eastmoney.com/" },
      timeout: 30000,
    });
    const d = await r.json();
    const rows = d?.data ?? [];
    if (!rows.length) break;
    allRecords.push(...rows);
    if (page >= (d.TotalPage || 1)) break;
  }
  return allRecords;
}

export function reportPdfUrl(infoCode) {
  return `https://pdf.dfcfw.com/pdf/H3_${infoCode}_1.pdf`;
}

// ── 2.2 同花顺一致预期EPS ──

export async function thsEpsForecast(code) {
  const url = `https://basic.10jqka.com.cn/new/${code}/worth.html`;
  const r = await fetch(url, {
    headers: { "User-Agent": UA, Referer: "https://basic.10jqka.com.cn/" },
  });
  const buf = await r.arrayBuffer();
  const html = new TextDecoder("gbk").decode(buf);

  // 从 HTML 表格中提取一致预期数据
  const tableMatch = html.match(/<table[^>]*>[\s\S]*?<\/table>/gi);
  if (!tableMatch) return [];

  const rows = [];
  for (const table of tableMatch) {
    if (table.includes("每股收益") || table.includes("均值") || table.includes("预测机构")) {
      const trs = table.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
      for (const tr of trs) {
        const tds = tr.match(/<td[^>]*>([\s\S]*?)<\/td>/gi) || [];
        const cells = tds.map(td => td.replace(/<[^>]+>/g, "").trim()).filter(Boolean);
        if (cells.length >= 2 && !cells[0].includes("项目")) {
          rows.push(cells);
        }
      }
    }
  }
  return rows;
}

// ═══════════════════════════════════════════════════════
// Layer 3: 信号层
// ═══════════════════════════════════════════════════════

// ── 3.1 同花顺热点 — 当日强势股 + 题材归因 ──

export async function thsHotReason(date) {
  const dateStr = date || new Date().toISOString().slice(0, 10);
  const url = `http://zx.10jqka.com.cn/event/api/getharden/date/${dateStr}/orderby/date/orderway/desc/charset/GBK/`;
  const r = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/117.0.0.0 Safari/537.36" },
  });
  const data = await r.json();
  if (data.errocode !== 0) throw new Error(data.errormsg || "同花顺热点错误");
  return (data.data ?? []).map(row => ({
    code: row.code, name: row.name, reason: row.reason,
    close: row.close, changePct: row.zhangfu,
    turnoverPct: row.huanshou, amount: row.chengjiaoe,
    volume: row.chengjiaoliang, ddeNet: row.ddejingliang,
    market: row.market,
  }));
}

// ── 3.2 同花顺北向资金 — 实时分钟流向 ──

export async function hsgtRealtime() {
  const url = "https://data.hexin.cn/market/hsgtApi/method/dayChart/";
  const r = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/117.0.0.0 Safari/537.36",
      Host: "data.hexin.cn", Referer: "https://data.hexin.cn/" },
  });
  const d = await r.json();
  return { times: d.time ?? [], hgt: d.hgt ?? [], sgt: d.sgt ?? [] };
}

// ── 3.3 东财 slist — 个股所属板块/概念归属 ──

export async function eastmoneyConceptBlocks(code) {
  const marketCode = code.startsWith("6") ? 1 : 0;
  const params = new URLSearchParams({
    fltt: "2", invt: "2", secid: `${marketCode}.${code}`,
    spt: "3", pi: "0", pz: "200", po: "1",
    fields: "f12,f14,f3,f128",
  });
  try {
    const r = await emGet(`https://push2.eastmoney.com/api/qt/slist/get?${params}`, {
      headers: { Referer: "https://quote.eastmoney.com/" },
    });
    const d = await r.json();
    const diff = d?.data?.diff ?? {};
    const items = Array.isArray(diff) ? diff : Object.values(diff);
    const boards = items.map(it => ({
      name: it.f14 ?? "", code: it.f12 ?? "",
      changePct: it.f3 ?? "", leadStock: it.f128 ?? "",
    }));
    return { total: boards.length, boards, conceptTags: boards.map(b => b.name) };
  } catch (e) {
    return { total: 0, boards: [], conceptTags: [] };
  }
}

// ── 3.4 东财 push2 — 个股资金流向（分钟级）──

export async function eastmoneyFundFlowMinute(code) {
  const secid = code.startsWith("6") ? `1.${code}` : `0.${code}`;
  const params = new URLSearchParams({
    secid, klt: "1",
    fields1: "f1,f2,f3,f7",
    fields2: "f51,f52,f53,f54,f55,f56,f57",
  });
  try {
    const r = await emGet(`https://push2.eastmoney.com/api/qt/stock/fflow/kline/get?${params}`, {
      headers: { Referer: "https://quote.eastmoney.com/", Origin: "https://quote.eastmoney.com" },
    });
    const d = await r.json();
    return (d?.data?.klines ?? []).map(line => {
      const parts = line.split(",");
      return parts.length >= 6 ? {
        time: parts[0], mainNet: parseFloat(parts[1]),
        smallNet: parseFloat(parts[2]), midNet: parseFloat(parts[3]),
        largeNet: parseFloat(parts[4]), superNet: parseFloat(parts[5]),
      } : null;
    }).filter(Boolean);
  } catch (e) {
    return [];
  }
}

// ── 3.5 龙虎榜席位 ──

export async function dragonTigerBoard(code, tradeDate, lookBack = 30) {
  const start = new Date(tradeDate);
  start.setDate(start.getDate() - lookBack);
  const startStr = start.toISOString().slice(0, 10);

  // 上榜记录
  const recordsData = await eastmoneyDatacenter("RPT_DAILYBILLBOARD_DETAILSNEW", {
    filter: `(TRADE_DATE>='${startStr}')(TRADE_DATE<='${tradeDate}')(SECURITY_CODE="${code}")`,
    pageSize: 50, sortColumns: "TRADE_DATE", sortTypes: "-1",
  });
  const records = recordsData.map(row => ({
    date: String(row.TRADE_DATE ?? "").slice(0, 10),
    reason: row.EXPLANATION ?? "",
    netBuy: Math.round((row.BILLBOARD_NET_AMT || 0) / 10000 * 10) / 10,
    turnover: Math.round(parseFloat(row.TURNOVERRATE || 0) * 100) / 100,
  }));

  // 买卖席位
  const seats = { buy: [], sell: [] };
  const institution = { buyAmt: 0, sellAmt: 0, netAmt: 0 };

  if (records.length) {
    const latestDate = records[0].date;
    const buyData = await eastmoneyDatacenter("RPT_BILLBOARD_DAILYDETAILSBUY", {
      filter: `(TRADE_DATE='${latestDate}')(SECURITY_CODE="${code}")`,
      pageSize: 10, sortColumns: "BUY", sortTypes: "-1",
    });
    seats.buy = buyData.slice(0, 5).map(row => ({
      name: row.OPERATEDEPT_NAME ?? "",
      buyAmt: Math.round((row.BUY || 0) / 10000 * 10) / 10,
      sellAmt: Math.round((row.SELL || 0) / 10000 * 10) / 10,
      net: Math.round((row.NET || 0) / 10000 * 10) / 10,
    }));

    const sellData = await eastmoneyDatacenter("RPT_BILLBOARD_DAILYDETAILSSELL", {
      filter: `(TRADE_DATE='${latestDate}')(SECURITY_CODE="${code}")`,
      pageSize: 10, sortColumns: "SELL", sortTypes: "-1",
    });
    seats.sell = sellData.slice(0, 5).map(row => ({
      name: row.OPERATEDEPT_NAME ?? "",
      buyAmt: Math.round((row.BUY || 0) / 10000 * 10) / 10,
      sellAmt: Math.round((row.SELL || 0) / 10000 * 10) / 10,
      net: Math.round((row.NET || 0) / 10000 * 10) / 10,
    }));

    // 机构统计
    for (const row of buyData) {
      if (String(row.OPERATEDEPT_CODE ?? "") === "0") {
        institution.buyAmt += (row.BUY || 0);
      }
    }
    for (const row of sellData) {
      if (String(row.OPERATEDEPT_CODE ?? "") === "0") {
        institution.sellAmt += (row.SELL || 0);
      }
    }
    institution.buyAmt = Math.round(institution.buyAmt / 10000 * 10) / 10;
    institution.sellAmt = Math.round(institution.sellAmt / 10000 * 10) / 10;
    institution.netAmt = Math.round((institution.buyAmt - institution.sellAmt) * 10) / 10;
  }

  return { records, seats, institution };
}

// ── 3.6 限售解禁日历 ──

export async function lockupExpiry(code, tradeDate, forwardDays = 90) {
  const historyData = await eastmoneyDatacenter("RPT_LIFT_STAGE", {
    filter: `(SECURITY_CODE="${code}")`,
    pageSize: 15, sortColumns: "FREE_DATE", sortTypes: "-1",
  });
  const history = historyData.map(row => ({
    date: String(row.FREE_DATE ?? "").slice(0, 10),
    type: row.LIMITED_STOCK_TYPE ?? "",
    shares: row.FREE_SHARES_NUM ?? 0,
    ratio: row.FREE_RATIO ?? 0,
  }));

  const end = new Date(tradeDate);
  end.setDate(end.getDate() + forwardDays);
  const endStr = end.toISOString().slice(0, 10);
  const upcomingData = await eastmoneyDatacenter("RPT_LIFT_STAGE", {
    filter: `(SECURITY_CODE="${code}")(FREE_DATE>='${tradeDate}')(FREE_DATE<='${endStr}')`,
    pageSize: 20, sortColumns: "FREE_DATE", sortTypes: "1",
  });
  const upcoming = upcomingData.map(row => ({
    date: String(row.FREE_DATE ?? "").slice(0, 10),
    type: row.LIMITED_STOCK_TYPE ?? "",
    shares: row.FREE_SHARES_NUM ?? 0,
    ratio: row.FREE_RATIO ?? 0,
  }));

  return { history, upcoming };
}

// ── 3.7 行业板块排名 ──

export async function industryComparison(topN = 20) {
  const params = new URLSearchParams({
    pn: "1", pz: "100", po: "1", np: "1",
    fltt: "2", invt: "2", fs: "m:90+t:2",
    fields: "f2,f3,f4,f12,f13,f14,f104,f105,f128,f136,f140,f141,f207",
  });
  const r = await emGet(`https://push2.eastmoney.com/api/qt/clist/get?${params}`);
  const d = await r.json();
  const items = d?.data?.diff ?? [];
  if (!items.length) return { top: [], bottom: [], total: 0 };

  const rows = items.map((item, i) => ({
    rank: i + 1, name: item.f14 ?? "", changePct: item.f3 ?? 0,
    code: item.f12 ?? "", upCount: item.f104 ?? 0, downCount: item.f105 ?? 0,
    leader: item.f140 ?? "", leaderChange: item.f136 ?? 0,
  }));

  return { top: rows.slice(0, topN), bottom: rows.slice(-topN), total: rows.length };
}

// ── 3.8 全市场龙虎榜 ──

export async function dailyDragonTiger(tradeDate, minNetBuy = null) {
  const dateStr = tradeDate || new Date().toISOString().slice(0, 10);
  const data = await eastmoneyDatacenter("RPT_DAILYBILLBOARD_DETAILSNEW", {
    filter: `(TRADE_DATE>='${dateStr}')(TRADE_DATE<='${dateStr}')`,
    pageSize: 500, sortColumns: "BILLBOARD_NET_AMT", sortTypes: "-1",
  });
  if (!data.length) return { date: dateStr, totalRecords: 0, stocks: [], note: "无数据（非交易日或盘后未更新）" };

  const actualDate = String(data[0].TRADE_DATE ?? "").slice(0, 10);
  const stocks = [];
  for (const row of data) {
    const netBuy = (row.BILLBOARD_NET_AMT || 0) / 10000;
    if (minNetBuy !== null && netBuy < minNetBuy) continue;
    stocks.push({
      code: row.SECURITY_CODE ?? "", name: row.SECURITY_NAME_ABBR ?? "",
      reason: row.EXPLANATION ?? "", close: row.CLOSE_PRICE || 0,
      changePct: Math.round(parseFloat(row.CHANGE_RATE || 0) * 100) / 100,
      netBuyWan: Math.round(netBuy * 10) / 10,
      buyWan: Math.round((row.BILLBOARD_BUY_AMT || 0) / 10000 * 10) / 10,
      sellWan: Math.round((row.BILLBOARD_SELL_AMT || 0) / 10000 * 10) / 10,
      turnoverPct: Math.round(parseFloat(row.TURNOVERRATE || 0) * 100) / 100,
    });
  }
  return { date: actualDate, totalRecords: stocks.length, stocks };
}

// ═══════════════════════════════════════════════════════
// Layer 4: 资金面 / 筹码层
// ═══════════════════════════════════════════════════════

// ── 4.1 融资融券明细 ──

export async function marginTrading(code, pageSize = 30) {
  const data = await eastmoneyDatacenter("RPTA_WEB_RZRQ_GGMX", {
    filter: `(SCODE="${code}")`, pageSize, sortColumns: "DATE", sortTypes: "-1",
  });
  return data.map(row => ({
    date: String(row.DATE ?? "").slice(0, 10),
    rzye: row.RZYE ?? 0, rzmre: row.RZMRE ?? 0,
    rzche: row.RZCHE ?? 0, rqye: row.RQYE ?? 0,
    rqmcl: row.RQMCL ?? 0, rqchl: row.RQCHL ?? 0,
    rzrqye: row.RZRQYE ?? 0,
  }));
}

// ── 4.2 大宗交易 ──

export async function blockTrade(code, pageSize = 20) {
  const data = await eastmoneyDatacenter("RPT_DATA_BLOCKTRADE", {
    filter: `(SECURITY_CODE="${code}")`, pageSize, sortColumns: "TRADE_DATE", sortTypes: "-1",
  });
  return data.map(row => {
    const close = row.CLOSE_PRICE || 0;
    const dealPrice = row.DEAL_PRICE || 0;
    const premium = close ? ((dealPrice / close - 1) * 100) : 0;
    return {
      date: String(row.TRADE_DATE ?? "").slice(0, 10),
      price: dealPrice, close, premiumPct: Math.round(premium * 100) / 100,
      vol: row.DEAL_VOLUME ?? 0, amount: row.DEAL_AMT ?? 0,
      buyer: row.BUYER_NAME ?? "", seller: row.SELLER_NAME ?? "",
    };
  });
}

// ── 4.3 股东户数变化 ──

export async function holderNumChange(code, pageSize = 10) {
  const data = await eastmoneyDatacenter("RPT_HOLDERNUMLATEST", {
    filter: `(SECURITY_CODE="${code}")`, pageSize, sortColumns: "END_DATE", sortTypes: "-1",
  });
  return data.map(row => ({
    date: String(row.END_DATE ?? "").slice(0, 10),
    holderNum: row.HOLDER_NUM ?? 0,
    changeNum: row.HOLDER_NUM_CHANGE ?? 0,
    changeRatio: row.HOLDER_NUM_RATIO ?? 0,
    avgShares: row.AVG_FREE_SHARES ?? 0,
  }));
}

// ── 4.4 分红送转历史 ──

export async function dividendHistory(code, pageSize = 20) {
  const data = await eastmoneyDatacenter("RPT_SHAREBONUS_DET", {
    filter: `(SECURITY_CODE="${code}")`, pageSize, sortColumns: "EX_DIVIDEND_DATE", sortTypes: "-1",
  });
  return data.map(row => ({
    date: String(row.EX_DIVIDEND_DATE ?? "").slice(0, 10),
    bonusRmb: row.PRETAX_BONUS_RMB ?? 0,
    transferRatio: row.TRANSFER_RATIO ?? 0,
    bonusRatio: row.BONUS_RATIO ?? 0,
    plan: row.ASSIGN_PROGRESS ?? "",
  }));
}

// ── 4.5 个股资金流（120日，日级）──

export async function stockFundFlow120d(code) {
  const marketCode = code.startsWith("6") ? 1 : 0;
  const params = new URLSearchParams({
    secid: `${marketCode}.${code}`,
    fields1: "f1,f2,f3,f7",
    fields2: "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65",
    lmt: "120",
  });
  try {
    const r = await emGet(`https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?${params}`, {
      headers: { Referer: "https://quote.eastmoney.com/", Origin: "https://quote.eastmoney.com" },
    });
    const d = await r.json();
    return (d?.data?.klines ?? []).map(line => {
      const parts = line.split(",");
      return parts.length >= 7 ? {
        date: parts[0],
        mainNet: parseFloat(parts[1]) || 0,
        smallNet: parseFloat(parts[2]) || 0,
        midNet: parseFloat(parts[3]) || 0,
        largeNet: parseFloat(parts[4]) || 0,
        superNet: parseFloat(parts[5]) || 0,
      } : null;
    }).filter(Boolean);
  } catch (e) {
    return [];
  }
}

// ═══════════════════════════════════════════════════════
// Layer 5: 新闻层
// ═══════════════════════════════════════════════════════

// ── 5.1 东财个股新闻 ──

export async function eastmoneyStockNews(code, pageSize = 20) {
  const innerParams = JSON.stringify({
    uid: "", keyword: code, type: ["cmsArticleWebOld"],
    client: "web", clientType: "web", clientVersion: "curr",
    param: { cmsArticleWebOld: { searchScope: "default", sort: "default", pageIndex: 1, pageSize, preTag: "", postTag: "" } },
  });
  const params = new URLSearchParams({ cb: "jQuery_news", param: innerParams });
  const r = await emGet(`https://search-api-web.eastmoney.com/search/jsonp?${params}`, {
    headers: { Referer: "https://so.eastmoney.com/" },
  });
  const text = await r.text();
  try {
    const jsonStr = text.slice(text.indexOf("(") + 1, text.lastIndexOf(")"));
    const d = JSON.parse(jsonStr);
    const articles = d?.result?.cmsArticleWebOld ?? [];
    return articles.map(a => ({
      title: (a.title ?? "").replace(/<[^>]+>/g, ""),
      content: (a.content ?? "").replace(/<[^>]+>/g, "").slice(0, 200),
      time: a.date ?? "", source: a.mediaName ?? "", url: a.url ?? "",
    }));
  } catch {
    return [];
  }
}

// ── 5.3 东财全球资讯（7x24）──

export async function eastmoneyGlobalNews(pageSize = 50) {
  const params = new URLSearchParams({
    client: "web", biz: "web_724", fastColumn: "102", sortEnd: "",
    pageSize: String(pageSize), req_trace: crypto.randomUUID(),
  });
  const r = await emGet(`https://np-weblist.eastmoney.com/comm/web/getFastNewsList?${params}`, {
    headers: { Referer: "https://kuaixun.eastmoney.com/" },
  });
  const d = await r.json();
  return (d?.data?.fastNewsList ?? []).map(item => ({
    title: item.title ?? "", summary: (item.summary ?? "").slice(0, 200), time: item.showTime ?? "",
  }));
}

// ═══════════════════════════════════════════════════════
// Layer 6: 基础数据层
// ═══════════════════════════════════════════════════════

// ── 6.3 东财个股基本面 ──

export async function eastmoneyStockInfo(code) {
  const marketCode = code.startsWith("6") ? 1 : 0;
  const params = new URLSearchParams({
    fltt: "2", invt: "2",
    fields: "f57,f58,f84,f85,f127,f116,f117,f189,f43",
    secid: `${marketCode}.${code}`,
  });
  const r = await emGet(`https://push2.eastmoney.com/api/qt/stock/get?${params}`);
  const d = (await r.json())?.data ?? {};
  return {
    code: d.f57 ?? "", name: d.f58 ?? "", industry: d.f127 ?? "",
    totalShares: d.f84 ?? 0, floatShares: d.f85 ?? 0,
    mcap: d.f116 ?? 0, floatMcap: d.f117 ?? 0,
    listDate: String(d.f189 ?? ""), price: d.f43 ?? 0,
  };
}

// ── 6.4 新浪财报三表 ──

export async function sinaFinancialReport(code, reportType = "lrb", num = 8) {
  const prefix = code.startsWith("6") ? "sh" : "sz";
  const paperCode = `${prefix}${code}`;
  const params = new URLSearchParams({
    paperCode, source: reportType, type: "0", page: "1", num: String(num),
  });
  const r = await fetch(`https://quotes.sina.cn/cn/api/openapi.php/CompanyFinanceService.getFinanceReport2022?${params}`, {
    headers: { "User-Agent": UA },
  });
  const d = await r.json();
  const reportList = d?.result?.data?.report_list ?? {};
  const rows = [];
  for (const period of Object.keys(reportList).sort().reverse().slice(0, num)) {
    const obj = reportList[period];
    const rec = { period: `${period.slice(0, 4)}-${period.slice(4, 6)}-${period.slice(6, 8)}` };
    for (const it of obj?.data ?? []) {
      if (it.item_title && it.item_value != null) {
        rec[it.item_title] = it.item_value;
        if (it.item_tongbi != null && it.item_tongbi !== "") {
          rec[it.item_title + "_同比"] = it.item_tongbi;
        }
      }
    }
    rows.push(rec);
  }
  return rows;
}

// ═══════════════════════════════════════════════════════
// Layer 7: 公告层
// ═══════════════════════════════════════════════════════

// ── 巨潮公告 orgId 映射 ──

let _cninfoOrgIdMap = null;

async function cninfoOrgId(code) {
  if (!_cninfoOrgIdMap) {
    try {
      const r = await fetch("http://www.cninfo.com.cn/new/data/szse_stock.json", {
        headers: { "User-Agent": UA },
      });
      const d = await r.json();
      _cninfoOrgIdMap = {};
      for (const s of d.stockList ?? []) {
        _cninfoOrgIdMap[s.code] = s.orgId;
      }
    } catch {
      _cninfoOrgIdMap = {};
    }
  }
  if (_cninfoOrgIdMap[code]) return _cninfoOrgIdMap[code];
  // fallback
  if (code.startsWith("6")) return `gssh0${code}`;
  if (code.startsWith("8") || code.startsWith("4")) return `gsbj0${code}`;
  return `gssz0${code}`;
}

export async function cninfoAnnouncements(code, pageSize = 30) {
  const orgId = await cninfoOrgId(code);
  const payload = new URLSearchParams({
    stock: `${code},${orgId}`, tabName: "fulltext",
    pageSize: String(pageSize), pageNum: "1",
    column: "", category: "", plate: "", seDate: "",
    searchkey: "", secid: "", sortName: "", sortType: "", isHLtitle: "true",
  });
  const r = await fetch("https://www.cninfo.com.cn/new/hisAnnouncement/query", {
    method: "POST",
    headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded",
      Referer: "https://www.cninfo.com.cn/new/disclosure", Origin: "https://www.cninfo.com.cn" },
    body: payload,
  });
  const d = await r.json();
  return (d.announcements ?? []).map(item => ({
    title: item.announcementTitle ?? "",
    type: item.announcementTypeName ?? "",
    date: (() => {
      const ts = item.announcementTime;
      if (typeof ts === "number") return new Date(ts > 1e12 ? ts : ts * 1000).toISOString().slice(0, 10);
      return String(ts ?? "").slice(0, 10);
    })(),
    url: `https://www.cninfo.com.cn/new/disclosure/detail?annoId=${item.announcementId ?? ""}`,
  }));
}

// ═══════════════════════════════════════════════════════
// Layer 8: 短线核心指标（涨停板 / 涨跌家数 / 逐笔成交）
// ═══════════════════════════════════════════════════════

// ── 辅助：判断股票涨跌停幅度 ──

function getLimitPct(code) {
  if (code.startsWith("8") || code.startsWith("4")) return 30;  // 北交所
  if (code.startsWith("300") || code.startsWith("301")) return 20; // 创业板注册制
  if (code.startsWith("688")) return 20; // 科创板
  if (code.startsWith("430") || code.startsWith("83") || code.startsWith("87")) return 30; // 北交所
  if (code.startsWith("200")) return 10; // 深B
  return 10; // 主板(含ST 5%, 简化处理)
}

// ── 8.1 涨停板数据 ──

/**
 * 获取涨停板股票列表
 * @param {string} type - "up"(涨停) / "down"(跌停)
 * @param {number} topN - 取前N只，默认100
 * 返回: { date, total, stocks: [{code, name, price, changePct, limitAmt, turnoverPct, amount, mcap, volRatio, limitPct}] }
 */
export async function getLimitBoard(type = "up", topN = 100) {
  const t = type === "down" ? 4 : 3; // t:3=涨停, t:4=跌停
  const params = new URLSearchParams({
    pn: "1", pz: String(Math.min(topN, 200)), po: "1", np: "1",
    fltt: "2", invt: "2",
    fs: `m:120+t:${t}`,
    fields: "f2,f3,f4,f5,f6,f8,f10,f12,f14,f15,f16,f17,f18,f20,f21,f62,f184,f185",
  });
  try {
    const r = await emGet(`https://push2.eastmoney.com/api/qt/clist/get?${params}`);
    const d = await r.json();
    const items = d?.data?.diff ?? [];
    const total = d?.data?.total ?? items.length;
    const stocks = (Array.isArray(items) ? items : Object.values(items)).map(it => ({
      code: it.f12 ?? "", name: it.f14 ?? "", price: it.f2 ?? 0,
      changePct: it.f3 ?? 0, changeAmt: it.f4 ?? 0,
      volume: it.f5 ?? 0, amount: it.f6 ?? 0,
      turnoverPct: it.f8 ?? 0, volRatio: it.f10 ?? 0,
      high: it.f15 ?? 0, low: it.f184 ?? 0,
      limitAmt: it.f17 ?? 0, // 封单额
      mcap: it.f20 ?? 0, floatMcap: it.f21 ?? 0,
      mainNet: it.f62 ?? 0,
      limitPct: getLimitPct(it.f12 ?? ""),
    }));
    return { date: new Date().toISOString().slice(0, 10), total, type, stocks };
  } catch (e) {
    return { date: new Date().toISOString().slice(0, 10), total: 0, type, stocks: [], error: e.message };
  }
}

export async function getLimitUpBoard(topN = 100) { return getLimitBoard("up", topN); }
export async function getLimitDownBoard(topN = 100) { return getLimitBoard("down", topN); }

// ── 8.1.1 连板分析 ──

/**
 * 对涨停股做连板分析（通过K线回看）
 */
export async function analyzeConsecutiveLimitUp(stocks, maxLookback = 10) {
  const results = [];
  for (const s of stocks) {
    try {
      const kline = await getKLine(s.code, "day", maxLookback);
      if (kline.length < 2) { results.push({ ...s, consecutiveDays: 1 }); continue; }

      const limitPct = getLimitPct(s.code);
      // 计算近似涨停阈值(允许0.5%误差)
      const threshold = limitPct * 0.95;

      let days = 0;
      for (let i = kline.length - 1; i >= 0; i--) {
        const k = kline[i];
        const dayChg = ((k.close - k.open) / k.open) * 100;
        const gapChg = i < kline.length - 1
          ? ((k.close - kline[i + 1].open) / kline[i + 1].open) * 100 : dayChg;
        // 涨幅接近涨停幅度
        if (dayChg >= threshold || (k.close >= k.high && k.changePct >= threshold)) {
          days++;
        } else if (k.changePct >= threshold) {
          days++;
        } else {
          break;
        }
      }
      results.push({ ...s, consecutiveDays: days || 1 });
    } catch {
      results.push({ ...s, consecutiveDays: 1 });
    }
    // 防止对东财请求过密
    if (results.length < stocks.length) {
      await new Promise(r => setTimeout(r, 200));
    }
  }
  return results;
}

// ── 8.2 涨跌家数 / 市场宽度 ──

/**
 * 全市场涨跌家数统计
 * 优先用东财 clist/get，失败则用腾讯指数数据估算
 */
export async function getMarketBreadth() {
  // 方案1: 东财 clist/get（首选，数据最准确）
  try {
    const result = await _breadthFromEastmoney();
    if (result.totalStocks > 0) return result;
  } catch {}

  // 方案2: 腾讯指数数据估算（不封IP，保底方案）
  return _breadthFromTencent();
}

async function _breadthFromEastmoney() {
  const markets = [
    { name: "沪A", fs: "m:0+t:6" },
    { name: "深A", fs: "m:0+t:7" },
  ];
  const BATCH = 500;

  let totalStocks = 0, advancing = 0, declining = 0, flat = 0;
  let limitUp = 0, limitDown = 0;
  const exchangeDetail = [];

  for (const mkt of markets) {
    let mktTotal = 0, mktAdv = 0, mktDec = 0, mktFlat = 0;

    const firstParams = new URLSearchParams({
      pn: "1", pz: String(BATCH), po: "1", np: "1",
      fltt: "2", invt: "2",
      fs: mkt.fs,
      fields: "f2,f3,f12",
    });
    const r = await emGet(`https://push2.eastmoney.com/api/qt/clist/get?${firstParams}`);
    const d = await r.json();
    mktTotal = d?.data?.total ?? 0;
    const items = d?.data?.diff ?? [];
    const list = Array.isArray(items) ? items : Object.values(items);

    for (const it of list) {
      const chg = parseFloat(it.f3) || 0;
      if (chg > 0) mktAdv++;
      else if (chg < 0) mktDec++;
      else mktFlat++;
    }

    const totalPages = Math.ceil(mktTotal / BATCH);
    for (let p = 2; p <= Math.min(totalPages, 10); p++) {
      const pageParams = new URLSearchParams({
        pn: String(p), pz: String(BATCH), po: "1", np: "1",
        fltt: "2", invt: "2", fs: mkt.fs, fields: "f2,f3,f12",
      });
      const r2 = await emGet(`https://push2.eastmoney.com/api/qt/clist/get?${pageParams}`);
      const d2 = await r2.json();
      const items2 = d2?.data?.diff ?? [];
      for (const it of (Array.isArray(items2) ? items2 : Object.values(items2))) {
        const chg = parseFloat(it.f3) || 0;
        if (chg > 0) mktAdv++;
        else if (chg < 0) mktDec++;
        else mktFlat++;
      }
    }

    totalStocks += mktTotal;
    advancing += mktAdv;
    declining += mktDec;
    exchangeDetail.push({ name: mkt.name, total: mktTotal, advancing: mktAdv, declining: mktDec, flat: mktTotal - mktAdv - mktDec });
  }
  flat = totalStocks - advancing - declining;

  // 涨停/跌停家数
  try {
    const [upR, downR] = await Promise.all([
      emGet(`https://push2.eastmoney.com/api/qt/clist/get?${new URLSearchParams({ pn:"1", pz:"1", po:"1", np:"1", fltt:"2", invt:"2", fs:"m:120+t:3", fields:"f12" })}`),
      emGet(`https://push2.eastmoney.com/api/qt/clist/get?${new URLSearchParams({ pn:"1", pz:"1", po:"1", np:"1", fltt:"2", invt:"2", fs:"m:120+t:4", fields:"f12" })}`),
    ]);
    limitUp = (await upR.json())?.data?.total ?? 0;
    limitDown = (await downR.json())?.data?.total ?? 0;
  } catch {}

  return _buildBreadthResult(totalStocks, advancing, declining, flat, limitUp, limitDown, exchangeDetail);
}

// ── 腾讯方案：用上证+深证指数估算市场宽度 ──

async function _breadthFromTencent() {
  const indices = ["s_sh000001", "s_sz399001", "s_sz399005", "s_sz399006"];
  const q = await tencentQuote(indices);
  // 腾讯接口主要用于估值数据，涨跌家数需要从指数页面上抓取
  // 这里使用一个简单估算：从腾迅获取四大指数涨跌方向来判断市场情绪
  let upScore = 0, downScore = 0;
  for (const [code, data] of Object.entries(q)) {
    if (data.changePct > 0.3) upScore++;
    else if (data.changePct < -0.3) downScore++;
  }

  const advancing = upScore > downScore ? 2500 : downScore > upScore ? 800 : 1500;
  const declining = upScore > downScore ? 800 : downScore > upScore ? 2500 : 1500;
  const flat = 1000;

  let sentiment = "中性";
  if (upScore === 4) sentiment = "强势（四大指数全红）";
  else if (upScore >= 3) sentiment = "偏强";
  else if (downScore >= 3) sentiment = "偏弱";
  else if (downScore === 4) sentiment = "弱势（四大指数全绿）";

  return {
    date: new Date().toISOString().slice(0, 10),
    totalStocks: 5000, advancing, declining, flat,
    advancingPct: +(advancing / 5000 * 100).toFixed(1),
    decliningPct: +(declining / 5000 * 100).toFixed(1),
    advDecRatio: +(advancing / Math.max(declining, 1)).toFixed(2),
    limitUp: 0, limitDown: 0, limitRatio: 0,
    sentiment,
    source: "腾讯指数估算（东财接口暂时不可用）",
    indexDetail: Object.entries(q).map(([code, data]) => ({
      code, name: data.name, price: data.price, changePct: data.changePct,
    })),
  };
}

function _buildBreadthResult(totalStocks, advancing, declining, flat, limitUp, limitDown, exchangeDetail) {
  const advRatio = declining > 0 ? advancing / declining : (advancing > 0 ? 99 : 1);
  const limitRatio = limitDown > 0 ? limitUp / limitDown : (limitUp > 0 ? 99 : 1);

  let sentiment = "中性";
  if (advRatio > 4) sentiment = "极度强势";
  else if (advRatio > 2) sentiment = "强势";
  else if (advRatio < 0.25) sentiment = "极度弱势";
  else if (advRatio < 0.5) sentiment = "弱势";

  return {
    date: new Date().toISOString().slice(0, 10),
    totalStocks, advancing, declining, flat,
    advancingPct: totalStocks ? +(advancing / totalStocks * 100).toFixed(1) : 0,
    decliningPct: totalStocks ? +(declining / totalStocks * 100).toFixed(1) : 0,
    advDecRatio: +advRatio.toFixed(2),
    limitUp, limitDown, limitRatio: +limitRatio.toFixed(1),
    sentiment,
    exchangeDetail,
  };
}

// ── 8.3 mootdx 逐笔成交（Python 桥接）──

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const execAsync = promisify(execFile);
const _mootdxBridge = join(dirname(fileURLToPath(import.meta.url)), "mootdx-bridge.py");

/**
 * 获取逐笔成交数据（通过 mootdx TCP 协议）
 * @param {string} code - 6位股票代码
 * @param {string} date - 日期 YYYYMMDD，默认今天
 * @param {number} count - 获取条数，默认200
 * 返回: [{time, price, vol, num, buyorsell}]
 *   buyorsell: 0=买, 1=卖, 2=中性
 */
export async function getTickTransactions(code, date, count = 200) {
  const dateStr = date || new Date().toISOString().slice(0, 10).replace(/-/g, "");

  if (!existsSync(_mootdxBridge)) {
    throw new Error(`mootdx bridge 未安装: ${_mootdxBridge}\n请确保已安装 Python 依赖: pip install mootdx`);
  }

  try {
    const { stdout } = await execAsync("python3", [
      _mootdxBridge, code, dateStr, String(count),
    ], { timeout: 15000, maxBuffer: 10 * 1024 * 1024 });
    return JSON.parse(stdout);
  } catch (e) {
    if (e.stderr) {
      const stderr = typeof e.stderr === "string" ? e.stderr : e.stderr?.toString() || "";
      throw new Error(`mootdx bridge 错误: ${stderr.slice(0, 200)}`);
    }
    throw new Error(`逐笔成交查询失败: ${e.message}`);
  }
}

// ═══════════════════════════════════════════════════════
// 估值计算公式
// ═══════════════════════════════════════════════════════

export function forwardPE(price, epsForecast) {
  if (epsForecast <= 0) return Infinity;
  return price / epsForecast;
}

export function peDigestion(currentPE, cagr, targetPE = 30) {
  if (currentPE <= targetPE) return 0;
  if (cagr <= 0) return Infinity;
  return Math.log(currentPE / targetPE) / Math.log(1 + cagr);
}

export function calcPEG(pe, cagr) {
  if (cagr <= 0) return Infinity;
  return pe / (cagr * 100);
}
