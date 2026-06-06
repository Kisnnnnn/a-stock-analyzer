/**
 * AI Agent 核心 — A股分析助手
 * 工具: 七层数据源 (行情/研报/信号/资金面/新闻/基础/公告)
 */

import "dotenv/config";
import { ChatOpenAI } from "@langchain/openai";
import { createReactAgent } from "@langchain/langgraph/prebuilt";
import { tool } from "@langchain/core/tools";
import { z } from "zod";
import {
  searchStock, getKLine, getRealtime, calcMA, calcStats,
  tencentQuote, baiduKLine,
  eastmoneyReports, thsEpsForecast,
  thsHotReason, hsgtRealtime, eastmoneyConceptBlocks,
  eastmoneyFundFlowMinute, dragonTigerBoard, dailyDragonTiger,
  lockupExpiry, industryComparison,
  marginTrading, blockTrade, holderNumChange,
  dividendHistory, stockFundFlow120d,
  eastmoneyStockNews, eastmoneyGlobalNews,
  eastmoneyStockInfo, sinaFinancialReport, cninfoAnnouncements,
  forwardPE, peDigestion, calcPEG,
  getLimitUpBoard, getLimitDownBoard, analyzeConsecutiveLimitUp,
  getMarketBreadth, getTickTransactions,
} from "./stock-data.mjs";

// ── 辅助函数 ──────────────────────────────────────────

function fmtNum(n, decimals = 2) {
  if (n == null || isNaN(n)) return "-";
  return Number(n).toFixed(decimals);
}

function formatStockList(stocks) {
  return stocks.map(s => `${s.code} — ${s.name}（${s.market}）`).join("\n");
}

// ── 工具定义 ──────────────────────────────────────────

const searchStockTool = tool(
  async ({ keyword }) => {
    try {
      const stocks = await searchStock(keyword);
      if (!stocks.length) return `未找到与"${keyword}"相关的A股`;
      return formatStockList(stocks);
    } catch (e) { return `搜索失败: ${e.message}`; }
  },
  { name: "search_stock", description: "根据名称或代码搜索A股股票，返回股票代码和名称",
    schema: z.object({ keyword: z.string().describe("股票名称关键字或代码，如'茅台'、'600519'") }) },
);

const getRealtimeTool = tool(
  async ({ code }) => {
    try {
      const q = await getRealtime(code);
      if (!q.name) return `未找到股票 ${code}`;
      const sign = q.changePct >= 0 ? "+" : "";
      return [
        `${q.name}（${q.code}）`,
        `价格: ${q.price} | ${sign}${q.changePct}% | ${sign}${q.changeAmt}`,
        `今开: ${q.open} | 最高: ${q.high} | 最低: ${q.low}`,
        `成交量: ${(q.volume / 10000).toFixed(0)}万手 | 成交额: ${(q.turnover / 1e8).toFixed(2)}亿`,
        `市盈率PE: ${q.pe} | 市净率PB: ${q.pb}`,
        `总市值: ${(q.totalValue / 1e8).toFixed(0)}亿 | 流通市值: ${(q.circValue / 1e8).toFixed(0)}亿`,
      ].join("\n");
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "get_realtime", description: "获取个股实时行情：价格、涨跌幅、PE、PB、市值等",
    schema: z.object({ code: z.string().describe("6位股票代码，如600519") }) },
);

const getKLineTool = tool(
  async ({ code, period, count }) => {
    try {
      const kline = await getKLine(code, period ?? "day", count ?? 30);
      if (!kline.length) return `未找到 ${code} 的K线数据`;
      const stats = calcStats(kline);
      const recent = kline.slice(-5);
      let result = `${code} K线（${period ?? "day"}，最近${count ?? 30}条）\n\n近期5日:\n`;
      for (const k of recent) {
        const sign = k.changePct >= 0 ? "+" : "";
        result += `  ${k.date} | ${k.close} | ${sign}${k.changePct}% | 量${(k.volume / 10000).toFixed(0)}万\n`;
      }
      result += "\n技术指标:\n";
      result += `  MA5: ${stats.ma5 ?? "-"} | MA10: ${stats.ma10 ?? "-"} | MA20: ${stats.ma20 ?? "-"}\n`;
      if (stats.ma60) result += `  MA60: ${stats.ma60}\n`;
      result += `  近5日: ${stats.weekChange}% | 近20日: ${stats.monthChange ?? "-"}%`;
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "get_kline", description: "获取K线数据及均线指标(MA5/10/20/60)、近期涨跌统计",
    schema: z.object({
      code: z.string().describe("6位股票代码"),
      period: z.string().optional().describe("周期: day/week/month，默认day"),
      count: z.number().optional().describe("获取条数，默认30，最多200"),
    }) },
);

const tencentQuoteTool = tool(
  async ({ codes }) => {
    try {
      const quotes = await tencentQuote(codes);
      if (!Object.keys(quotes).length) return "未获取到行情数据";
      return Object.entries(quotes).map(([code, q]) =>
        `${q.name}(${code}): ${q.price}元 | ${q.changePct >= 0 ? "+" : ""}${q.changePct}% | PE(TTM):${fmtNum(q.peTtm, 1)} | PB:${fmtNum(q.pb, 1)} | 市值:${fmtNum(q.mcapYi, 0)}亿 | 换手:${fmtNum(q.turnoverPct)}% | 涨停:${q.limitUp} 跌停:${q.limitDown}`
      ).join("\n");
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "tencent_quote", description: "批量获取腾讯财经实时行情（PE/PB/市值/换手率/涨跌停），支持个股/指数/ETF，不封IP",
    schema: z.object({ codes: z.array(z.string()).describe("股票代码数组，如['600519','000858']，也支持指数['000001']和ETF['510050']") }) },
);

const thsHotReasonTool = tool(
  async ({ date }) => {
    try {
      const rows = await thsHotReason(date || undefined);
      if (!rows.length) return "当日无强势股数据";
      let result = `当日强势股 ${rows.length} 只:\n`;
      for (const r of rows.slice(0, 15)) {
        result += `  ${r.code} ${r.name}: ${r.changePct}% | ${r.reason || "无标签"}\n`;
      }
      if (rows.length > 15) result += `  ... 共${rows.length}只\n`;

      // 题材热词统计
      const tagCount = {};
      for (const r of rows) {
        if (r.reason) {
          r.reason.split("+").map(t => t.trim()).filter(Boolean).forEach(t => {
            tagCount[t] = (tagCount[t] || 0) + 1;
          });
        }
      }
      const sorted = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 10);
      if (sorted.length) {
        result += "\n题材热度 TOP10:\n";
        sorted.forEach(([tag, n]) => { result += `  ${tag}: ${n}只\n`; });
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "ths_hot_reason", description: "获取同花顺当日强势股及题材归因标签，分析市场热点",
    schema: z.object({ date: z.string().optional().describe("日期YYYY-MM-DD，默认今天") }) },
);

const hsgtRealtimeTool = tool(
  async () => {
    try {
      const d = await hsgtRealtime();
      if (!d.times.length) return "未获取到北向资金数据";
      const hgtLast = d.hgt[d.hgt.length - 1] ?? d.hgt.findLast(v => v != null) ?? 0;
      const sgtLast = d.sgt[d.sgt.length - 1] ?? d.sgt.findLast(v => v != null) ?? 0;
      return `北向资金当日累计净买入:\n  沪股通: ${hgtLast} 亿\n  深股通: ${sgtLast} 亿\n  合计: ${(hgtLast + sgtLast).toFixed(2)} 亿\n\n分钟数据点: ${d.times.length} 个`;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "hsgt_realtime", description: "获取沪深股通当日实时分钟资金流向（北向资金）",
    schema: z.object({}) },
);

const conceptBlocksTool = tool(
  async ({ code }) => {
    try {
      const blocks = await eastmoneyConceptBlocks(code);
      if (!blocks.total) return `未找到 ${code} 的板块归属`;
      return [
        `${code} 共 ${blocks.total} 个板块归属:`,
        blocks.conceptTags.join("、"),
        "",
        "板块详情:",
        ...blocks.boards.map(b => `  ${b.name}(BK${b.code}): ${b.changePct >= 0 ? "+" : ""}${b.changePct}% 龙头:${b.leadStock || "-"}`),
      ].join("\n");
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "concept_blocks", description: "获取个股所属全部板块/概念归属（行业+概念+地域）",
    schema: z.object({ code: z.string().describe("6位股票代码") }) },
);

const fundFlowMinuteTool = tool(
  async ({ code }) => {
    try {
      const data = await eastmoneyFundFlowMinute(code);
      if (!data.length) return `未获取到 ${code} 的资金流数据`;
      const last = data[data.length - 1];
      const totalMain = data.reduce((s, r) => s + r.mainNet, 0);
      const signal = last.mainNet > 0 ? "偏多" : "偏空";
      return [
        `${code} 分钟级资金流:`,
        `  最新主力净流入: ${(last.mainNet / 1e4).toFixed(0)}万元 → ${signal}`,
        `  超大单: ${(last.superNet / 1e4).toFixed(0)}万 | 大单: ${(last.largeNet / 1e4).toFixed(0)}万`,
        `  中单: ${(last.midNet / 1e4).toFixed(0)}万 | 小单: ${(last.smallNet / 1e4).toFixed(0)}万`,
        `  全天主力累计: ${(totalMain / 1e4).toFixed(0)}万元`,
      ].join("\n");
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "fund_flow_minute", description: "获取个股盘中分钟级资金流向（主力/超大单/大单/中单/小单）",
    schema: z.object({ code: z.string().describe("6位股票代码") }) },
);

const dragonTigerBoardTool = tool(
  async ({ code, tradeDate }) => {
    try {
      const data = await dragonTigerBoard(code, tradeDate, 30);
      if (!data.records.length) return `${code} 近30日无龙虎榜记录`;
      let result = `${code} 近30日上榜 ${data.records.length} 次:\n`;
      for (const r of data.records.slice(0, 10)) {
        result += `  ${r.date}: ${r.reason} | 净买${r.netBuy}万 | 换手${r.turnover}%\n`;
      }
      if (data.seats.buy.length) {
        result += "\n买入席位 TOP5:\n";
        for (const s of data.seats.buy) {
          result += `  ${s.name}: 买${s.buyAmt}万 卖${s.sellAmt}万 净${s.net}万\n`;
        }
      }
      if (data.institution.netAmt !== 0) {
        result += `\n机构动向: 买${data.institution.buyAmt}万 卖${data.institution.sellAmt}万 净${data.institution.netAmt}万`;
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "dragon_tiger_board", description: "查询个股龙虎榜上榜记录及买卖席位",
    schema: z.object({
      code: z.string().describe("6位股票代码"),
      tradeDate: z.string().describe("查询截止日期 YYYY-MM-DD"),
    }) },
);

const dailyDragonTigerTool = tool(
  async ({ date, minNetBuy }) => {
    try {
      const data = await dailyDragonTiger(date || undefined, minNetBuy ?? null);
      if (!data.totalRecords) return `${data.date} 无龙虎榜数据（可能非交易日）`;
      let result = `${data.date} 全市场龙虎榜 ${data.totalRecords} 条:\n`;
      for (const s of data.stocks.slice(0, 15)) {
        result += `  ${s.code} ${s.name}: ${s.reason} | 净买${s.netBuyWan}万 | ${s.changePct >= 0 ? "+" : ""}${s.changePct}% | 换手${s.turnoverPct}%\n`;
      }
      if (data.stocks.length > 15) result += `  ... 共${data.totalRecords}条\n`;
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "daily_dragon_tiger", description: "获取全市场每日龙虎榜汇总，可按最小净买入额筛选",
    schema: z.object({
      date: z.string().optional().describe("日期 YYYY-MM-DD，默认今天"),
      minNetBuy: z.number().optional().describe("最小净买入额(万元)，如5000"),
    }) },
);

const lockupExpiryTool = tool(
  async ({ code, date }) => {
    try {
      const data = await lockupExpiry(code, date || new Date().toISOString().slice(0, 10));
      let result = "";
      if (data.upcoming.length) {
        result += `未来待解禁 ${data.upcoming.length} 批:\n`;
        for (const u of data.upcoming) {
          result += `  ${u.date}: ${u.type} | ${(u.shares / 1e8).toFixed(2)}亿股 | 占比${u.ratio}%\n`;
        }
      } else {
        result += "未来90天无待解禁\n";
      }
      if (data.history.length) {
        result += `\n历史解禁 ${data.history.length} 批（最近）:\n`;
        for (const h of data.history.slice(0, 5)) {
          result += `  ${h.date}: ${h.type} | ${(h.shares / 1e8).toFixed(2)}亿股\n`;
        }
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "lockup_expiry", description: "查询个股限售解禁日历（历史+未来90天）",
    schema: z.object({
      code: z.string().describe("6位股票代码"),
      date: z.string().optional().describe("参考日期 YYYY-MM-DD，默认今天"),
    }) },
);

const industryComparisonTool = tool(
  async ({ topN }) => {
    try {
      const data = await industryComparison(topN ?? 15);
      if (!data.total) return "未获取到行业排名数据";
      let result = `全行业排名（共${data.total}个行业）\n\n涨幅 TOP${topN ?? 15}:\n`;
      for (const r of data.top) {
        result += `  ${r.rank}. ${r.name}: ${r.changePct >= 0 ? "+" : ""}${r.changePct}% | 涨${r.upCount}跌${r.downCount} | 领涨:${r.leader}\n`;
      }
      result += `\n跌幅 BOTTOM5:\n`;
      for (const r of data.bottom.slice(-5)) {
        result += `  ${r.rank}. ${r.name}: ${r.changePct >= 0 ? "+" : ""}${r.changePct}%\n`;
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "industry_comparison", description: "获取全市场行业板块涨跌幅排名，判断行业轮动",
    schema: z.object({ topN: z.number().optional().describe("取前N名，默认15") }) },
);

const marginTradingTool = tool(
  async ({ code }) => {
    try {
      const data = await marginTrading(code, 10);
      if (!data.length) return `未获取到 ${code} 的融资融券数据`;
      let result = `${code} 融资融券（最近10日）:\n`;
      for (const d of data) {
        result += `  ${d.date}: 融资余额${(d.rzye / 1e8).toFixed(2)}亿 | 融资买入${(d.rzmre / 1e8).toFixed(2)}亿 | 融券${(d.rqye / 1e8).toFixed(2)}亿\n`;
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "margin_trading", description: "获取个股融资融券明细（融资余额/买入/融券余额）",
    schema: z.object({ code: z.string().describe("6位股票代码") }) },
);

const blockTradeTool = tool(
  async ({ code }) => {
    try {
      const data = await blockTrade(code, 10);
      if (!data.length) return `${code} 无近期大宗交易记录`;
      let result = `${code} 大宗交易（最近10笔）:\n`;
      for (const d of data) {
        const preSign = d.premiumPct >= 0 ? "溢价" : "折价";
        result += `  ${d.date}: ${d.price}元 | ${preSign}${Math.abs(d.premiumPct)}% | ${(d.amount / 1e8).toFixed(2)}亿 | 买方:${d.buyer}\n`;
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "block_trade", description: "获取个股大宗交易记录（成交价/量/买卖方/溢价率）",
    schema: z.object({ code: z.string().describe("6位股票代码") }) },
);

const holderNumChangeTool = tool(
  async ({ code }) => {
    try {
      const data = await holderNumChange(code, 8);
      if (!data.length) return `未获取到 ${code} 的股东户数数据`;
      let result = `${code} 股东户数变化（筹码集中度）:\n`;
      for (const d of data) {
        const dir = d.changeRatio > 0 ? "分散" : "集中";
        result += `  ${d.date}: ${(d.holderNum / 10000).toFixed(1)}万户 | ${dir}${Math.abs(d.changeRatio)}% | 户均${(d.avgShares / 10000).toFixed(1)}万股\n`;
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "holder_num_change", description: "获取个股股东户数变化趋势，判断筹码集中度",
    schema: z.object({ code: z.string().describe("6位股票代码") }) },
);

const dividendHistoryTool = tool(
  async ({ code }) => {
    try {
      const data = await dividendHistory(code, 10);
      if (!data.length) return `${code} 无分红记录`;
      let result = `${code} 分红送转历史:\n`;
      for (const d of data) {
        result += `  ${d.date}: 每股派息${d.bonusRmb}元`;
        if (d.transferRatio) result += ` | 转增${d.transferRatio}`;
        if (d.bonusRatio) result += ` | 送股${d.bonusRatio}`;
        result += ` | ${d.plan}\n`;
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "dividend_history", description: "获取个股分红送转历史记录",
    schema: z.object({ code: z.string().describe("6位股票代码") }) },
);

const fundFlow120dTool = tool(
  async ({ code }) => {
    try {
      const data = await stockFundFlow120d(code);
      if (!data.length) return `未获取到 ${code} 的120日资金流数据`;
      const recent20 = data.slice(-20);
      const totalMain = recent20.reduce((s, d) => s + d.mainNet, 0);
      const totalSuper = recent20.reduce((s, d) => s + d.superNet, 0);
      let result = [
        `${code} 近20日资金流统计:`,
        `  主力累计净流入: ${(totalMain / 1e8).toFixed(2)}亿`,
        `  超大单累计: ${(totalSuper / 1e8).toFixed(2)}亿`,
        "",
        "近5日:",
        ...recent20.slice(-5).map(d =>
          `  ${d.date}: 主力${(d.mainNet / 1e4).toFixed(0)}万 | 超大单${(d.superNet / 1e4).toFixed(0)}万`
        ),
      ].join("\n");
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "fund_flow_120d", description: "获取个股近120日资金流向（主力/大单/中单/小单/超大单）",
    schema: z.object({ code: z.string().describe("6位股票代码") }) },
);

const stockNewsTool = tool(
  async ({ code }) => {
    try {
      const news = await eastmoneyStockNews(code, 10);
      if (!news.length) return `${code} 无相关新闻`;
      let result = `${code} 相关新闻:\n`;
      for (const n of news) {
        result += `  ${n.time} | ${n.source} | ${n.title}\n`;
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "stock_news", description: "获取个股相关新闻资讯",
    schema: z.object({ code: z.string().describe("6位股票代码") }) },
);

const globalNewsTool = tool(
  async () => {
    try {
      const news = await eastmoneyGlobalNews(15);
      if (!news.length) return "未获取到全球资讯";
      let result = "7×24全球财经快讯:\n";
      for (const n of news) {
        result += `  ${n.time} | ${n.title}\n`;
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "global_news", description: "获取7×24全球财经快讯",
    schema: z.object({}) },
);

const stockInfoTool = tool(
  async ({ code }) => {
    try {
      const info = await eastmoneyStockInfo(code);
      if (!info.name) return `未找到 ${code} 的基本信息`;
      return [
        `${info.name}（${info.code}）`,
        `行业: ${info.industry}`,
        `总股本: ${(info.totalShares / 1e8).toFixed(2)}亿股 | 流通股: ${(info.floatShares / 1e8).toFixed(2)}亿股`,
        `总市值: ${(info.mcap / 1e8).toFixed(0)}亿 | 流通市值: ${(info.floatMcap / 1e8).toFixed(0)}亿`,
        `现价: ${info.price}元 | 上市日期: ${info.listDate}`,
      ].join("\n");
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "stock_info", description: "获取个股基本信息（行业/股本/市值/上市日期）",
    schema: z.object({ code: z.string().describe("6位股票代码") }) },
);

const sinaReportTool = tool(
  async ({ code, type }) => {
    try {
      const typeMap = { 利润表: "lrb", 资产负债表: "fzb", 现金流量表: "llb" };
      const rt = typeMap[type] || "lrb";
      const data = await sinaFinancialReport(code, rt, 4);
      if (!data.length) return `${code} 未获取到财报数据`;
      let result = `${code} ${type || "利润表"}（最近${data.length}期）:\n`;
      for (const period of data) {
        result += `\n${period.period}:\n`;
        const keys = Object.keys(period).filter(k => k !== "period" && !k.endsWith("_同比"));
        for (const k of keys.slice(0, 8)) {
          const同比 = period[k + "_同比"];
          result += `  ${k}: ${period[k]}`;
          if (同比 != null) result += ` (同比${同比})`;
          result += "\n";
        }
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "sina_financial_report", description: "获取新浪财报三表（利润表/资产负债表/现金流量表）",
    schema: z.object({
      code: z.string().describe("6位股票代码"),
      type: z.string().optional().describe("报表类型: 利润表/资产负债表/现金流量表，默认利润表"),
    }) },
);

const cninfoAnnouncementsTool = tool(
  async ({ code }) => {
    try {
      const anns = await cninfoAnnouncements(code, 15);
      if (!anns.length) return `${code} 未找到公告`;
      let result = `${code} 公告（最近15条）:\n`;
      for (const a of anns) {
        result += `  ${a.date} | ${a.type} | ${a.title}\n`;
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "cninfo_announcements", description: "查询巨潮资讯网个股公告",
    schema: z.object({ code: z.string().describe("6位股票代码") }) },
);

const reportsTool = tool(
  async ({ code }) => {
    try {
      const reports = await eastmoneyReports(code, 3);
      if (!reports.length) return `${code} 未找到研报`;
      let result = `${code} 研报（最近${Math.min(reports.length, 15)}篇）:\n`;
      for (const r of reports.slice(0, 15)) {
        const eps = [];
        if (r.predictThisYearEps) eps.push(`今年EPS:${r.predictThisYearEps}`);
        if (r.predictNextYearEps) eps.push(`明年EPS:${r.predictNextYearEps}`);
        result += `  ${(r.publishDate ?? "").slice(0, 10)} | ${r.orgSName} | ${r.emRatingName || "-"} | ${r.title?.slice(0, 50)}`;
        if (eps.length) result += ` | ${eps.join(" ")}`;
        result += "\n";
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "research_reports", description: "获取东财个股研报列表（含评级+EPS预测）",
    schema: z.object({ code: z.string().describe("6位股票代码") }) },
);

const getCurrentTime = tool(
  () => new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }),
  { name: "get_current_time", description: "获取当前日期和时间" },
);

// ── 短线核心指标 ──────────────────────────────────────

const limitUpBoardTool = tool(
  async ({ topN }) => {
    try {
      const data = await getLimitUpBoard(topN ?? 30);
      if (!data.total) return "今日无涨停股（可能非交易日或盘后数据未更新）";
      let result = `今日涨停板 ${data.total} 只（展示前${data.stocks.length}只）:\n`;
      for (const s of data.stocks.slice(0, topN ?? 30)) {
        const mcapStr = s.mcap > 1e8 ? `${(s.mcap / 1e8).toFixed(1)}亿` : "-";
        result += `  ${s.code} ${s.name}: ${s.changePct > 0 ? "+" : ""}${s.changePct}% | 封单${(s.limitAmt / 1e8).toFixed(2)}亿 | 换手${s.turnoverPct}% | 市值${mcapStr}`;
        if (s.consecutiveDays > 1) result += ` | 🔥${s.consecutiveDays}连板`;
        result += "\n";
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "limit_up_board", description: "获取今日涨停板股票列表，查看封单量/换手率/市值等核心打板指标",
    schema: z.object({ topN: z.number().optional().describe("展示前N只，默认30") }) },
);

const limitDownBoardTool = tool(
  async ({ topN }) => {
    try {
      const data = await getLimitDownBoard(topN ?? 20);
      if (!data.total) return "今日无跌停股";
      let result = `今日跌停板 ${data.total} 只:\n`;
      for (const s of data.stocks.slice(0, topN ?? 20)) {
        result += `  ${s.code} ${s.name}: ${s.changePct}% | 换手${s.turnoverPct}% | 成交${(s.amount / 1e8).toFixed(2)}亿\n`;
      }
      return result;
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "limit_down_board", description: "获取今日跌停板股票列表，用于判断市场恐慌情绪",
    schema: z.object({ topN: z.number().optional().describe("展示前N只，默认20") }) },
);

const marketBreadthTool = tool(
  async () => {
    try {
      const data = await getMarketBreadth();
      return [
        `今日市场宽度:`,
        `  上涨: ${data.advancing}家 (${data.advancingPct}%) | 下跌: ${data.declining}家 (${data.decliningPct}%) | 平盘: ${data.flat}家`,
        `  涨跌比: ${data.advDecRatio}`,
        `  涨停: ${data.limitUp}家 | 跌停: ${data.limitDown}家`,
        `  涨停/跌停比: ${data.limitRatio}`,
        `  市场情绪: ${data.sentiment}`,
        `  总股票数: ${data.totalStocks}`,
        "",
        `分市场:`,
        ...data.exchangeDetail.map(e =>
          `  ${e.name}: ${e.total}只 | 涨${e.advancing}跌${e.declining}平${e.flat}`
        ),
      ].join("\n");
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "market_breadth", description: "获取全市场涨跌家数/涨跌比/涨停跌停比/市场情绪，判断市场热度",
    schema: z.object({}) },
);

const tickTransactionsTool = tool(
  async ({ code, date }) => {
    try {
      const ticks = await getTickTransactions(code, date, 50);
      if (!Array.isArray(ticks) || !ticks.length) return `${code} 无逐笔成交数据（非交易时间或盘后）`;
      // 统计买卖
      let buyVol = 0, sellVol = 0, neutralVol = 0;
      const bigTrades = [];
      for (const t of ticks) {
        if (t.buyorsell === 0) buyVol += t.vol;
        else if (t.buyorsell === 1) sellVol += t.vol;
        else neutralVol += t.vol;
        if (t.vol > 1000) bigTrades.push(t); // 大单>10手
      }
      const totalVol = buyVol + sellVol + neutralVol;
      const buyRatio = totalVol > 0 ? (buyVol / totalVol * 100).toFixed(1) : 0;
      let result = [
        `${code} 逐笔成交（最近${ticks.length}笔）:`,
        `  主动买: ${(buyVol / 100).toFixed(0)}手 (${buyRatio}%) | 主动卖: ${(sellVol / 100).toFixed(0)}手`,
        `  大单(${bigTrades.length}笔>10手):`,
      ];
      for (const t of bigTrades.slice(0, 10)) {
        const side = t.buyorsell === 0 ? "买" : t.buyorsell === 1 ? "卖" : "中";
        result.push(`  ${t.time} ${t.price}元 ${(t.vol / 100).toFixed(0)}手 ${side}`);
      }
      return result.join("\n");
    } catch (e) { return `查询失败: ${e.message}`; }
  },
  { name: "tick_transactions", description: "获取个股逐笔成交明细（通过mootdx TCP），分析主动买卖盘",
    schema: z.object({
      code: z.string().describe("6位股票代码"),
      date: z.string().optional().describe("日期 YYYYMMDD，默认今天"),
    }) },
);

// ── 创建 Agent ────────────────────────────────────────

const llm = new ChatOpenAI({
  model: "deepseek-chat",
  temperature: 0,
  configuration: {
    baseURL: "https://api.deepseek.com",
    apiKey: process.env.DEEPSEEK_API_KEY,
  },
});

const tools = [
  searchStockTool, getRealtimeTool, getKLineTool, getCurrentTime,
  tencentQuoteTool, thsHotReasonTool, hsgtRealtimeTool,
  conceptBlocksTool, fundFlowMinuteTool, dragonTigerBoardTool,
  dailyDragonTigerTool, lockupExpiryTool, industryComparisonTool,
  marginTradingTool, blockTradeTool, holderNumChangeTool,
  dividendHistoryTool, fundFlow120dTool,
  stockNewsTool, globalNewsTool,
  stockInfoTool, sinaReportTool, cninfoAnnouncementsTool,
  reportsTool,
  limitUpBoardTool, limitDownBoardTool, marketBreadthTool, tickTransactionsTool,
];
const agent = createReactAgent({ llm, tools });

// ── 导出 createSession ────────────────────────────────

export function createSession() {
  const history = [];

  async function* ask(question) {
    history.push({ role: "user", content: question });

    const stream = await agent.stream(
      { messages: [...history] },
      { streamMode: "values" },
    );

    let answerText = "";

    for await (const step of stream) {
      const msg = step.messages.at(-1);

      if (msg.tool_calls?.length) {
        for (const call of msg.tool_calls) {
          yield { type: "tool_call", name: call.name, args: call.args };
        }
      } else if (msg.constructor.name === "ToolMessage") {
        yield { type: "tool_result", content: String(msg.content).slice(0, 800) };
      } else if (msg.content) {
        answerText = msg.content;
        yield { type: "answer", content: msg.content };
      }
    }

    if (answerText) {
      history.push({ role: "assistant", content: answerText });
    }
  }

  return ask;
}
