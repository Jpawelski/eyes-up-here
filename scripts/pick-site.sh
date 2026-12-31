#!/usr/bin/env bash
# On the karaoke Netlify project, replace public/ with just the karaoke page. Elsewhere, change nothing.
set -euo pipefail
case "${SITE_NAME:-}" in
  *karaoke*) mv public public-all; cp -r public-all/karaoke public ;;
esac
