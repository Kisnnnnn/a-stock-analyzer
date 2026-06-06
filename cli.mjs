/**
 * 终端聊天模式
 * 运行: node cli.mjs
 */

import readline from "node:readline";
import { createSession } from "./agent.mjs";

const ask = createSession();

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

console.log(`
  ╔══════════════════════════════════════╗
  ║   📈 AI A股分析助手 — 终端模式      ║
  ║   短线/波段/基本面，只分析不交易     ║
  ║   输入 exit 退出                    ║
  ╚══════════════════════════════════════╝
`);

function chat() {
  rl.question("\n🙋 你: ", async (input) => {
    if (!input.trim()) {
      chat();
      return;
    }
    if (input.toLowerCase() === "exit") {
      console.log("👋 再见！\n");
      rl.close();
      return;
    }

    process.stdout.write("\n🤖 Agent: ");
    let firstAnswer = true;

    for await (const step of ask(input)) {
      if (step.type === "tool_call") {
        process.stdout.write(`\n  🔧 ${step.name}(${JSON.stringify(step.args)})`);
      } else if (step.type === "tool_result") {
        process.stdout.write(`\n  📦 ${step.content.slice(0, 80)}`);
      } else if (step.type === "answer") {
        if (firstAnswer) {
          process.stdout.write(`\n\n💬 ${step.content}\n`);
          firstAnswer = false;
        }
      }
    }

    chat();
  });
}

chat();
