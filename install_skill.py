#!/usr/bin/env python3
"""安装 a-stock-data skill：提取 SKILL.md 并复制到 ~/.claude/skills/a-stock-data/"""
import json, os, shutil

json_path = "/var/folders/2x/p1fvnjr53dl5vl13711td4_00000gn/T/claude-hostloop-plugins/0427e08ce97a0476/projects/-Users-kisn-Library-Application-Support-Claude-3p-local-agent-mode-sessions-6644b487-00000000-local-381b5e34-4fe6-4d32-beb8-ee7d4a4fd19c-outputs/60364011-4cfd-49f6-80d7-2977eb285a33/tool-results/call_00_2TnMNwCKV0TeNVA8Df1C6007.json"

# Read the JSON cache
with open(json_path) as f:
    data = json.load(f)
skill_md = data[0]["text"]

# Create skill dir
skill_dir = os.path.expanduser("~/.claude/skills/a-stock-data")
os.makedirs(skill_dir, exist_ok=True)

# Save SKILL.md
out = os.path.join(skill_dir, "SKILL.md")
with open(out, "w", encoding="utf-8") as f:
    f.write(skill_md)
print(f"SKILL.md saved: {out} ({len(skill_md):,} chars)")
