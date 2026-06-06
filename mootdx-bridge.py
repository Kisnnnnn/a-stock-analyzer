#!/usr/bin/env python3
"""
mootdx 桥接 — 为 Node.js 策略系统提供 TCP K线 + 逐笔成交数据
用法:
  python3 mootdx-bridge.py klines <code1> <code2> ...    # 批量拉日K（最近60根）
  python3 mootdx-bridge.py tick <code> <date> [count]     # 逐笔成交

K线返回格式: {"code": "...", "klines": [{date, open, close, high, low, volume, amount}, ...]}
"""

import sys
import json
from concurrent.futures import ThreadPoolExecutor, as_completed

MAX_WORKERS = 4   # TCP 并发数，不宜太高

def _fetch_kline(client, code):
    """拉取单只个股日K（最近80根，足够40日均线预热）"""
    try:
        market = 1 if code.startswith("6") else 0
        bars = client.bars(symbol=code, category=4, offset=80)
        if not bars:
            return {"code": code, "klines": []}

        klines = []
        for b in bars:
            try:
                dt = b.get("datetime")
                if isinstance(dt, str):
                    date = dt[:10]
                else:
                    date = str(dt)[:10]
            except Exception:
                date = ""
            klines.append({
                "date": date,
                "open":  float(b.get("open", 0) or 0),
                "close": float(b.get("close", 0) or 0),
                "high":  float(b.get("high", 0) or 0),
                "low":   float(b.get("low", 0) or 0),
                "volume":float(b.get("vol", 0) or 0),
                "amount":float(b.get("amount", 0) or 0),
            })
        # mootdx 返回顺序是最新在最后，确保按时间升序
        klines.sort(key=lambda k: k["date"])
        return {"code": code, "klines": klines}
    except Exception as e:
        return {"code": code, "klines": [], "error": str(e)}


def _get_client():
    """获取mootdx客户端，处理empty BESTIP问题"""
    from mootdx.quotes import Quotes
    from mootdx import config
    # 如果BESTIP为空，直接使用SERVER列表第一个服务器
    bestip = config.get('BESTIP', {}).get('HQ', '')
    if not bestip:
        servers = config.get('SERVER', {}).get('HQ', [])
        if servers:
            server = (servers[0][1], servers[0][2])
            return Quotes.factory(market="std", server=server, timeout=15)
    return Quotes.factory(market="std", timeout=15)

def cmd_klines(codes):
    """批量拉K线 — 用线程池并发（mootdx TCP 不封IP）"""
    from mootdx.quotes import Quotes
    client = _get_client()

    results = {}
    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
        futures = {pool.submit(_fetch_kline, client, code): code for code in codes if code}
        for f in as_completed(futures):
            r = f.result()
            results[r["code"]] = r
    print(json.dumps(results, ensure_ascii=False))


def cmd_tick(code, date, count):
    """逐笔成交"""
    from mootdx.quotes import Quotes
    client = Quotes.factory(market="std")
    market = 1 if code.startswith("6") else 0
    transactions = client.transaction(symbol=code, date=date)

    if not transactions:
        print(json.dumps([]))
        return

    result = []
    for i, t in enumerate(transactions[:count]):
        result.append({
            "time": str(t.get("time", "")),
            "price": float(t.get("price", 0)),
            "vol": int(t.get("vol", 0)),
            "num": int(t.get("num", 0)),
            "buyorsell": int(t.get("buyorsell", 2)),
        })
    print(json.dumps(result, ensure_ascii=False))


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "用法: mootdx-bridge.py klines <codes...> | tick <code> <date>"}))
        sys.exit(1)

    try:
        cmd = sys.argv[1]

        if cmd == "klines":
            codes = sys.argv[2:]
            codes = [c.strip() for c in " ".join(codes).split(",") if c.strip()]
            codes = [c for c in codes if c.isdigit() and len(c) == 6]
            if not codes:
                print(json.dumps({}))
                return
            cmd_klines(codes)

        elif cmd == "tick":
            if len(sys.argv) < 4:
                print(json.dumps({"error": "用法: mootdx-bridge.py tick <code> <date> [count]"}))
                sys.exit(1)
            code = sys.argv[2]
            date = sys.argv[3]
            count = int(sys.argv[4]) if len(sys.argv) > 4 else 200
            cmd_tick(code, date, count)

        else:
            print(json.dumps({"error": f"未知命令: {cmd}"}))

    except ImportError:
        print(json.dumps({"error": "mootdx 未安装，请运行: pip install mootdx"}))
        sys.exit(1)
    except Exception as e:
        print(json.dumps({"error": str(e)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
