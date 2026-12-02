#!/usr/bin/env bash
# Paste into the cloud environment's setup script and adjust.
# It runs before the session starts and its result is cached, so keep
# it fast and limited to installing tools.
set -euo pipefail

# Tools the scripts in this repo need.
command -v jq >/dev/null 2>&1 || { apt-get update && apt-get install -y jq; }

# Project toolchain and dependencies, for example:
#   pip install -r requirements.txt
#   npm ci
