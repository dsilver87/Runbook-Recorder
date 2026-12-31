#!/usr/bin/env python3
"""Build the Firefox (AMO) package from this folder. Usage: python3 tools/build-firefox.py [out.zip]
Only manifest.json differs from the Chrome/Edge package; all other files are copied unchanged."""
import json, os, sys, zipfile
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, '..', 'runbook-recorder-2.0.0-alpha.1-firefox.zip')
EXCLUDE_DIRS = {'.git', 'store', 'tools'}
EXCLUDE_FILES = {'STORE.md', 'FIREFOX.md', 'PRIVACY.md', 'README.md', 'ROADMAP.md', '.gitignore', '.DS_Store', 'manifest.json'}
m = json.load(open(os.path.join(root, 'manifest.json')))
m['background'] = {'scripts': ['background.js'], 'type': 'module'}  # Firefox uses event pages, not service workers
m.pop('version_name', None)
m['browser_specific_settings'] = {'gecko': {
    'id': 'runbook-recorder@dsilver87.github.io',
    'strict_min_version': '142.0',
    'data_collection_permissions': {'required': ['none']}}}
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('manifest.json', json.dumps(m, indent=2) + '\n')
    for d, dirs, files in os.walk(root):
        dirs[:] = [x for x in dirs if x not in EXCLUDE_DIRS]
        for f in files:
            if f in EXCLUDE_FILES: continue
            p = os.path.join(d, f); z.write(p, os.path.relpath(p, root))
print('wrote', os.path.abspath(out))
