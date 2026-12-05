#!/usr/bin/env bash
# The fleet's CI calls this name; the selection is computed next to stryker.config.json's list.
exec node "$(dirname "$0")/mutation-targets.mjs" "$@"
