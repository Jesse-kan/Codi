#!/usr/bin/env bash
# Vendor shared/money.mjs into the Edge Functions folder (functions deploy cannot import ../../shared).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p supabase/functions/_shared
cp shared/money.mjs supabase/functions/_shared/money.mjs
cp supabase/functions/_shared/studio_social.mjs studio-staging/social.mjs
