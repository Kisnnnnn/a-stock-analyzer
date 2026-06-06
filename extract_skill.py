#!/usr/bin/env python3
"""Extract SKILL.md from the web_fetch JSON cache and save it."""

import json
import os

json_path = "/var/folders/2x/p1fvnjr53dl5vl13711td4_00000gn/T/claude-hostloop-plugins/0427e08ce97a0476/projects/-Users-kisn-Library-Application-Support-Claude-3p-local-agent-mode-sessions-6644b487-00000000-local-381b5e34-4fe6-4d32-beb8-ee7d4a4fd19c-outputs/60364011-4cfd-49f6-80d7-2977eb285a33/tool-results/call_00_2TnMNwCKV0TeNVA8Df1C6007.json"

with open(json_path, 'r') as f:
    data = json.load(f)

skill_md = data[0]['text']

# Save to project dir first
output_path = "/Users/kisn/Desktop/vitecode/chaogu/SKILL.md"
with open(output_path, 'w', encoding='utf-8') as f:
    f.write(skill_md)

print(f"SKILL.md saved ({len(skill_md)} chars) to {output_path}")
