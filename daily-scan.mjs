/**
 * 每日双策略选股扫描脚本
 *
 * 策略一：普通波段回调 — 趋势股缩量回踩20日线
 * 策略二：龙回头(二次启动) — 龙头首波大涨后缩量回调企稳
 *
 * 用法: node daily-scan.mjs
 *
 * 配置项在下方 CONFIG 中调整
 */

import("./stock-data.mjs").then(async (m) => {

  // ═══════════════════════════════════════════
  //  CONFIG — 按自己的风险偏好调整
  // ═══════════════════════════════════════════

  const CONFIG = {
    // 策略一：波段回调
    band: {
      minTurnover: 1.5,        // 最小换手率(%)
      maxDistMA20: 5,          // 离20日线最大距离(%)
      maxPE: 100,              // 最大PE(排除亏损和极端高估)
      minMcap: 20,             // 最小市值(亿)
      minPrice: 4,             // 最低股价(排除垃圾股)
      requireVolShrink: false,  // 是否必须缩量(设true会大幅减少结果)
    },

    // 策略二：龙回头
    dragon: {
      minFirstWave: 25,        // 首波最小涨幅(%)
      minRetrace: 8,           // 最小回调幅度(%)
      maxRetrace: 35,          // 最大回调幅度(%)
      maxRetraceDays: 15,      // 最大回调天数
      maxVolRatio: 0.6,        // 当前量/峰值量 最大比例(越小越缩量)
      minMcap: 30,             // 最小市值(亿)
    },

    // 输出
    maxResults: 15,            // 每个策略最多显示几只
  };

  // ═══════════════════════════════════════════
  //  工具函数
  // ═══════════════════════════════════════════

  const now = () => new Date().toLocaleString("zh-CN", { hour12: false });
  const fmt = (n, d = 2) => (typeof n === "number" ? n.toFixed(d) : n);

  function getTrendLabel(curr, m5, m10, m20) {
    if (curr > m5 && m5 > m10 && m10 > m20) return "大多头";
    if (curr > m5 && curr > m10 && curr > m20 && m5 > m10) return "多头排列";
    if (curr > m10 && curr > m20) return "多头";
    if (curr > m20) return "震荡偏多";
    return "弱势";
  }

  // ═══════════════════════════════════════════
  //  第一步：全市场活跃股筛选
  // ═══════════════════════════════════════════

  console.log(`\n${"=".repeat(60)}`);
  console.log(`  每日双策略选股扫描 — ${now()}`);
  console.log(`${"=".repeat(60)}\n`);

  console.log(">>> 生成全市场代码池...");
  const allCodes = [];
  for (let i = 600000; i <= 605999; i++) allCodes.push(i.toString());
  for (let i = 1; i <= 3999; i++) allCodes.push(i.toString().padStart(6, "0"));
  for (let i = 300001; i <= 301999; i++) allCodes.push(i.toString());
  for (let i = 688001; i <= 689999; i++) allCodes.push(i.toString());

  // 批量腾讯行情
  console.log(">>> 批量查询腾讯行情...");
  const active = [];
  const QB = 60;
  for (let i = 0; i < allCodes.length; i += QB) {
    try {
      const q = await m.tencentQuote(allCodes.slice(i, i + QB));
      if (q) {
        Object.entries(q).forEach(([code, d]) => {
          if (
            d && d.name &&
            !d.name.includes("ST") && !d.name.includes("*ST") &&
            d.turnoverPct >= CONFIG.band.minTurnover
          ) {
            active.push({
              code, name: d.name,
              price: d.price, chg: d.changePct,
              turn: d.turnoverPct, vr: d.volRatio,
              pe: d.peTtm, pb: d.pb,
              mcap: d.mcapYi, amp: d.amplitudePct,
            });
          }
        });
      }
    } catch (e) { /* skip */ }
    if (i % 2400 === 0) process.stderr.write(".");
  }
  console.log(`\n活跃股(换手≥${CONFIG.band.minTurnover}%): ${active.length} 只\n`);

  // ═══════════════════════════════════════════
  //  第二步：逐股拉K线，执行双策略
  // ═══════════════════════════════════════════

  console.log(">>> 逐股拉K线分析...");
  const bandResults = [];
  const dragonResults = [];

  const KB = 6;
  let scanned = 0;
  for (let i = 0; i < active.length; i += KB) {
    const batch = active.slice(i, i + KB);
    const ps = batch.map(async (s) => {
      try {
        const d = await m.baiduKLine(s.code);
        if (!d?.rows || d.rows.length < 40) return;
        const rows = d.rows;
        const len = rows.length;

        const last = rows[len - 1];
        const curr = +last.close;
        const prev = +rows[len - 2].close;

        const m5 = last.ma5avgprice === "--" ? null : +last.ma5avgprice;
        const m10 = last.ma10avgprice === "--" ? null : +last.ma10avgprice;
        const m20 = last.ma20avgprice === "--" ? null : +last.ma20avgprice;
        if (!m5 || !m10 || !m20) return;

        const closes = rows.map((r) => +r.close);
        const highs = rows.map((r) => +r.high);
        const vols = rows.map((r) => +r.volume);

        const curVol = vols[len - 1];
        const avg5Vol = vols.slice(-6, -1).reduce((a, b) => a + b, 0) / 5;
        const avg20Vol = vols.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;

        const distMA20 = ((curr - m20) / m20) * 100;
        const distMA5 = ((curr - m5) / m5) * 100;
        const trendLabel = getTrendLabel(curr, m5, m10, m20);

        const wChg = len >= 6 ? ((curr - closes[len - 6]) / closes[len - 6]) * 100 : 0;
        const mChg = len >= 21 ? ((curr - closes[len - 21]) / closes[len - 21]) * 100 : 0;

        const volRatioToAvg = avg5Vol > 0 ? curVol / avg5Vol : 1;
        const volShrinking = volRatioToAvg < 0.8;

        // ── 策略一：波段回调 ──
        const m20Rising = m20 > (+rows[len - 5]?.ma20avgprice || m20);
        const nearMA20 = Math.abs(distMA20) <= CONFIG.band.maxDistMA20;
        const trendOK = (curr > m20 || (curr > m10 && m20Rising));

        if (
          trendOK && nearMA20 &&
          s.pe > 0 && s.pe < CONFIG.band.maxPE &&
          s.mcap >= CONFIG.band.minMcap &&
          s.price >= CONFIG.band.minPrice
        ) {
          const volOK = !CONFIG.band.requireVolShrink || volShrinking;
          if (volOK) {
            let quality = "B";
            if (curr > m5 && m5 > m10 && m10 > m20) quality = "S";
            else if (curr > m10 && curr > m20 && curr > m5) quality = "A";

            const signals = [];
            if (volShrinking) signals.push("缩量");
            if (curr > prev) signals.push("收阳");
            if (distMA20 > -2 && distMA20 < 3) signals.push("贴20线");
            if (volRatioToAvg > 1.2) signals.push("放量");
            if (m5 > m10 && m10 > m20) signals.push("多排");

            const score = (quality === "S" ? 4 : quality === "A" ? 3 : 1) +
              (volShrinking ? 2 : 0) + (Math.abs(distMA20) < 3 ? 2 : 0) +
              (curr > prev ? 1 : 0) + (trendLabel.includes("多头") ? 2 : 0);

            bandResults.push({
              code: s.code, name: s.name, price: s.price,
              quality, score, trendLabel,
              m5: fmt(m5), m10: fmt(m10), m20: fmt(m20),
              distMA20: distMA20.toFixed(1) + "%",
              distMA5: distMA5.toFixed(1) + "%",
              volShrink: volShrinking ? "是" : "否",
              volRatio: volRatioToAvg.toFixed(1) + "x",
              signals: signals.join("·"),
              wChg: wChg.toFixed(1) + "%", mChg: mChg.toFixed(1) + "%",
              turn: s.turn, vr: s.vr, pe: s.pe, mcap: s.mcap,
            });
          }
        }

        // ── 策略二：龙回头 ──
        const max60d = Math.max(...highs.slice(-61, -1));
        let bestWave = { peak: 0, start: -1, peakIdx: -1, waveHigh: 0 };

        for (let j = len - 15; j < len; j++) {
          for (let k = j - 15; k < j - 5; k++) {
            if (k < 0) continue;
            const waveChg = ((closes[j] - closes[k]) / closes[k]) * 100;
            const waveHigh = Math.max(...highs.slice(k, j + 1));
            const retrace = ((waveHigh - curr) / waveHigh) * 100;
            if (
              waveChg >= CONFIG.dragon.minFirstWave &&
              retrace >= CONFIG.dragon.minRetrace &&
              retrace <= CONFIG.dragon.maxRetrace &&
              waveHigh >= max60d * 0.85
            ) {
              if (waveChg > bestWave.peak) {
                bestWave = { peak: waveChg, start: k, peakIdx: j, waveHigh };
              }
            }
          }
        }

        if (bestWave.peak >= CONFIG.dragon.minFirstWave && bestWave.peakIdx > 0) {
          const retracePct = ((bestWave.waveHigh - curr) / bestWave.waveHigh) * 100;
          const retraceDays = len - 1 - bestWave.peakIdx;
          const peakVol = Math.max(...vols.slice(bestWave.start, bestWave.peakIdx + 1));
          const volRatio = peakVol > 0 ? curVol / peakVol : 1;

          if (
            retracePct >= CONFIG.dragon.minRetrace &&
            retracePct <= CONFIG.dragon.maxRetrace &&
            retraceDays >= 2 &&
            retraceDays <= CONFIG.dragon.maxRetraceDays &&
            volRatio < CONFIG.dragon.maxVolRatio &&
            s.pe > 0 &&
            s.mcap >= CONFIG.dragon.minMcap
          ) {
            const dailyChgs = rows.slice(bestWave.start, bestWave.peakIdx + 1)
              .map((r) => ((+r.close - +r.open) / +r.open) * 100);
            const strongDays = dailyChgs.filter((c) => c > 5).length;
            const stabilizing = curr > prev || Math.abs((curr - prev) / prev) < 0.02;

            let dScore = 0;
            if (bestWave.peak > 40) dScore += 3;
            else if (bestWave.peak > 30) dScore += 2;
            else dScore += 1;

            if (strongDays >= 3) dScore += 3;
            else if (strongDays >= 2) dScore += 2;
            else dScore += 1;

            if (volRatio < 0.35) dScore += 3;
            else if (volRatio < 0.5) dScore += 2;
            else dScore += 1;

            if (retraceDays >= 3 && retraceDays <= 10) dScore += 2;
            if (retracePct >= 15 && retracePct <= 28) dScore += 2;
            if (stabilizing && curr > m20) dScore += 2;
            if (curr > m10) dScore += 1;

            const level = dScore >= 14 ? "S" : dScore >= 10 ? "A" : "B";

            dragonResults.push({
              code: s.code, name: s.name, price: s.price,
              dragonScore: dScore, level,
              firstWave: bestWave.peak.toFixed(1) + "%",
              retrace: retracePct.toFixed(1) + "%",
              retraceDays,
              waveHigh: bestWave.waveHigh.toFixed(2),
              volRatio: "峰值" + (volRatio * 100).toFixed(0) + "%",
              strongDays,
              trendLabel: getTrendLabel(curr, m5, m10, m20),
              m5: fmt(m5), m10: fmt(m10), m20: fmt(m20),
              stabilizing: stabilizing ? "企稳中" : "待确认",
              wChg: wChg.toFixed(1) + "%",
              mChg: mChg.toFixed(1) + "%",
              turn: s.turn, pe: s.pe, mcap: s.mcap,
            });
          }
        }
      } catch (e) { /* skip single stock errors */ }
    });
    await Promise.all(ps);
    scanned += batch.length;
    if (scanned % 300 === 0) process.stderr.write(`.${scanned}`);
  }

  // 去重
  const dedup = (list) => {
    const seen = new Set();
    return list.filter((r) => { if (seen.has(r.code)) return false; seen.add(r.code); return true; });
  };

  const bandFinal = dedup(bandResults).sort((a, b) => b.score - a.score);
  const dragonFinal = dedup(dragonResults).sort((a, b) => b.dragonScore - a.dragonScore);

  console.log(`\n扫描完成: ${scanned}/${active.length} 只`);
  console.log(`波段回调: ${bandFinal.length} 只 | 龙回头: ${dragonFinal.length} 只\n`);

  // ═══════════════════════════════════════════
  //  第三步：大盘情绪概览
  // ═══════════════════════════════════════════

  try {
    const breadth = await m.getMarketBreadth();
    console.log("── 大盘情绪 ──");
    console.log(`  涨跌比: ${breadth.advDecRatio?.toFixed?.(2) || breadth.advDecRatio} | 情绪: ${breadth.sentiment}`);
    console.log(`  上涨 ${breadth.advancing} / 下跌 ${breadth.declining} / 平 ${breadth.flat}\n`);
  } catch (e) { /* skip */ }

  // ═══════════════════════════════════════════
  //  第四步：输出结果
  // ═══════════════════════════════════════════

  console.log(`${"=".repeat(60)}`);
  console.log(`  策略一：普通波段回调 (${bandFinal.length}只)`);
  console.log(`  规则: 趋势偏多 + 离20日线≤${CONFIG.band.maxDistMA20}% + PE>0`);
  console.log(`${"=".repeat(60)}\n`);

  if (bandFinal.length === 0) {
    console.log("  无符合条件标的。弱势市场下这是正常现象，不要强行交易。\n");
  } else {
    bandFinal.slice(0, CONFIG.maxResults).forEach((r, i) => {
      const icon = r.quality === "S" ? "⭐" : r.quality === "A" ? "★" : "  ";
      console.log(`${String(i + 1).padStart(2)}. ${icon} ${r.code} ${r.name.padEnd(8)} 得分${r.score} | ${r.trendLabel}`);
      console.log(`    现价${r.price} | MA5:${r.m5} MA10:${r.m10} MA20:${r.m20}`);
      console.log(`    离20线:${r.distMA20} | 离MA5:${r.distMA5} | 缩量:${r.volShrink} | 量比:${r.volRatio}`);
      console.log(`    信号: ${r.signals}`);
      console.log(`    5d ${r.wChg} | 20d ${r.mChg} | 换手${r.turn}% | PE:${r.pe} | 市值${r.mcap}亿`);
      console.log();
    });
  }

  console.log(`${"=".repeat(60)}`);
  console.log(`  策略二：龙回头·二次启动 (${dragonFinal.length}只)`);
  console.log(`  规则: 首波≥${CONFIG.dragon.minFirstWave}% + 回调${CONFIG.dragon.minRetrace}-${CONFIG.dragon.maxRetrace}% + 缩量`);
  console.log(`  ⚠️ 量化时代此策略胜率已大幅下降，仅供观察验证`);
  console.log(`${"=".repeat(60)}\n`);

  if (dragonFinal.length === 0) {
    console.log("  无符合条件标的。当前可能无主线龙头或龙头已A杀。\n");
  } else {
    dragonFinal.slice(0, CONFIG.maxResults).forEach((r, i) => {
      const icon = r.level === "S" ? "🔥" : r.level === "A" ? "★" : "  ";
      console.log(`${String(i + 1).padStart(2)}. ${icon} ${r.code} ${r.name.padEnd(8)} 龙性${r.dragonScore}分 | ${r.trendLabel}`);
      console.log(`    现价${r.price} | 首波:${r.firstWave} | 回调:${r.retrace} | ${r.retraceDays}天 | 量${r.volRatio}`);
      console.log(`    强势日:${r.strongDays}天 | 高点:${r.waveHigh} | ${r.stabilizing}`);
      console.log(`    MA5:${r.m5} MA10:${r.m10} MA20:${r.m20}`);
      console.log(`    5d ${r.wChg} | 20d ${r.mChg} | PE:${r.pe} | 市值${r.mcap}亿`);
      console.log();
    });
  }

  // ═══════════════════════════════════════════
  //  第五步：总结
  // ═══════════════════════════════════════════

  console.log(`${"=".repeat(60)}`);
  console.log(`  扫描完成 — ${now()}`);
  console.log(`  活跃股 ${active.length} → 波段 ${bandFinal.length} | 龙回头 ${dragonFinal.length}`);
  console.log(`${"=".repeat(60)}\n`);

  console.log("使用提示:");
  console.log("  1. 结果仅供参考验证，不构成投资建议");
  console.log("  2. 弱势市场(涨跌比<1)下信号稀缺是正常的，不要强行交易");
  console.log("  3. 波段策略等'缩量回踩20日线+收阳'再考虑");
  console.log("  4. 龙回头策略等'止跌K线+放量启动'双重确认");
  console.log("  5. 修改上方 CONFIG 对象可调整筛选参数\n");

  process.exit(0);
});
