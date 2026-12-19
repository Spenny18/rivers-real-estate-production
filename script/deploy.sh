#!/usr/bin/env bash
# Dispatch the checked production workflow. Never deploy a local checkout.
set -euo pipefail
if (( $# )); then
  echo "Production only deploys protected main through GitHub Actions. No overrides are supported." >&2
  exit 1
fi
exec gh workflow run fly-deploy.yml --repo Spenny18/rivers-real-estate-production --ref main
