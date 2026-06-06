# AI A股分析助手

基于 LangChain/LangGraph + DeepSeek 的 A 股分析助手，覆盖七层数据源，**只做分析，不做交易**。

## 获取 API Key

1. 打开 [platform.deepseek.com](https://platform.deepseek.com)，注册/登录
2. 进入 **API Keys** 页面，点击「创建 API Key」
3. 复制生成的 key（格式为 `sk-xxxx`）

## 运行方式

```bash
# 1. 安装依赖
npm install

# 2. 配置 API Key
cp .env.example .env
# 编辑 .env，将 sk-your-key-here 替换为你的 DeepSeek API Key
# 即: DEEPSEEK_API_KEY=sk-你的真实key

# 3. 终端模式
npm run cli

# 4. Web 模式
npm run web
# 浏览器打开 http://localhost:3001
```

## 功能

| 模式 | 说明 |
|------|------|
| `npm run cli` | 终端交互式对话，输入问题实时分析 |
| `npm run web` | 浏览器聊天界面，支持流式输出 |
| `node daily-scan.mjs` | 每日双策略选股扫描（波段回调 + 龙回头） |

## 数据源

七层数据，全部来自公开免费 API：

- **行情** — 腾讯 K 线、百度 K 线、mootdx TCP 实时数据、分笔成交
- **研报** — 东方财富研报、同花顺 EPS 预测
- **信号** — 涨停板/跌停板、同花顺热点归因、龙虎榜、解禁提醒、行业比较
- **资金面** — 北向资金实时、融资融券、大宗交易、股东户数变化、分红历史、资金流向（分钟级/120日）
- **新闻** — 东方财富个股新闻、全球资讯
- **基础数据** — 公司信息、新浪三表、巨潮公告、PE/PEG/估值消化
- **市场广度** — 涨跌家数统计、市场情绪判断

## 技术栈

- **Agent 框架**: LangChain + LangGraph (ReAct agent)
- **LLM**: DeepSeek (via OpenAI 兼容接口)
- **后端**: Express (Web 服务)
- **前端**: 原生 HTML/CSS/JS (流式 SSE)

## 免责声明

本工具仅供学习研究，所有数据来自公开接口，不构成任何投资建议。股市有风险，投资须谨慎。
