#!/usr/bin/env bash
# On the karaoke Netlify project, replace public/ with just the karaoke page. Elsewhere, change nothing.
set -euo pipefail
# Matched by project ID, so renaming either project is safe.
case "${SITE_ID:-}" in
  b49a2075-0c8e-4f9e-8570-1d8fa2967f8a) mv public public-all; cp -r public-all/karaoke public ;;
esac
