#!/usr/bin/env bash
# Old name of report.sh (Indonesian "lapor" = report), kept so existing CLAUDE.md files keep working.
exec bash "$(dirname "$(readlink -f "$0")")/report.sh" "$@"
