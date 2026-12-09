#!/usr/bin/env bash
set -Eeuo pipefail

BASE_REF="${BASE_REF:-origin/main}"

echo "=== LVTRANSPORT SPEC AUDIT ==="

git diff --stat "$BASE_REF"...HEAD

FILES="$(git diff --name-only "$BASE_REF"...HEAD)"

printf '%s\n' "$FILES"

if grep -Eq '^(apps/api/|apps/admin/|\.github/)' <<<"$FILES"; then
    echo "::warning::Include sensitive changes in production audit."
fi

DIFF="$(git diff "$BASE_REF"...HEAD -- apps/web/src/pages/home/HeroSection.tsx)"

if grep -Eiq 'hardcoded|fake|demo|placeholder|localStorage|sessionStorage' <<<"$DIFF"; then
    echo "::warning::Review possible demonstration or local-only behavior."
fi

if grep -Eq 'preventDefault' <<<"$DIFF"; then
    echo "::warning::Review booking form behavior."
fi

echo "SPEC AUDIT COMPLETED"
