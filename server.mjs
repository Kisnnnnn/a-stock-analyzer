/**
 * Web 聊天服务 — A股分析助手浏览器版
 *
 * 运行: node server.mjs
 * 打开: http://localhost:3001
 */

import express from "express";
import cors from "cors";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createSession } from "./agent.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ask = createSession();

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(join(__dirname, "public")));

app.post("/api/chat", async (req, res) => {
  const { message } = req.body;
  if (!message) return res.status(400).json({ error: "message is required" });

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  try {
    for await (const step of ask(message)) {
      res.write(`data: ${JSON.stringify(step)}\n\n`);
    }
    res.write(`data: ${JSON.stringify({ type: "done" })}\n\n`);
  } catch (e) {
    res.write(`data: ${JSON.stringify({ type: "error", content: e.message })}\n\n`);
  }

  res.end();
});

app.listen(3001, () => {
  console.log(`
  ╔══════════════════════════════════════╗
  ║   📈 A股分析助手 Web 服务已启动     ║
  ║   打开 http://localhost:3001         ║
  ╚══════════════════════════════════════╝
  `);
});
