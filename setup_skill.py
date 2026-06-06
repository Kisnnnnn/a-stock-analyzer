#!/usr/bin/env python3
"""Extract SKILL.md from JSON cache and save to ~/.claude/skills/a-stock-data/"""

import json
import os

json_path = "/sessions/funny-friendly-ptolemy/mnt/outputs/60364011-4cfd-49f6-80d7-2977eb285a33/tool-results/call_00_WXlTJ8Mfy0iP6srI0zur7524.json"
skills_dir = os.path.expanduser("~/.claude/skills/a-stock-data")
os.makedirs(skills_dir, exist_ok=True)

with open(json_path, 'r') as f:
    data = json.load(f)

# Extract text content from the persisted web_fetch result
skill_md = data[0]['text']

output_path = os.path.join(skills_dir, "SKILL.md")
with open(output_path, 'w', encoding='utf-8') as f:
    f.write(skill_md)

print(f"SKILL.md saved to {output_path} ({len(skill_md)} chars)")
