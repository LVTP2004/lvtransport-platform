#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKUP_ROOT="${BACKUP_ROOT:-$ROOT_DIR/backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
SNAPSHOT_DIR="$BACKUP_ROOT/snapshot-$STAMP"
MANIFEST_FILE="$SNAPSHOT_DIR/manifest.txt"
CHECKSUM_FILE="$SNAPSHOT_DIR/checksums.sha256"
ARCHIVE="$BACKUP_ROOT/lvtp-snapshot-$STAMP.tar.gz"

mkdir -p "$BACKUP_ROOT"
# Do not mix a retry with a snapshot created in the same second.
mkdir "$SNAPSHOT_DIR"

echo "[LVTP] Creating source snapshot in $SNAPSHOT_DIR"
echo "LVTP backup snapshot: $STAMP" > "$MANIFEST_FILE"
echo "repo_root=$ROOT_DIR" >> "$MANIFEST_FILE"

INCLUDE_PATHS=(
  "apps"
  "packages"
  "scripts"
  "docs"
  "assets"
  "branding"
  "nginx"
  "infra"
  ".github"
)

OPTIONAL_FILES=(
  ".env.example"
  "pnpm-workspace.yaml"
  "package.json"
  "pnpm-lock.yaml"
  "ecosystem.config.cjs"
  "deploy.sh"
)

for path in "${INCLUDE_PATHS[@]}"; do
  if [[ -e "$ROOT_DIR/$path" ]]; then
    rsync -a --exclude=node_modules --exclude=dist --exclude=build --exclude=__pycache__ \
      "$ROOT_DIR/$path" "$SNAPSHOT_DIR/"
    echo "$path" >> "$MANIFEST_FILE"
  fi
done

for file in "${OPTIONAL_FILES[@]}"; do
  if [[ -f "$ROOT_DIR/$file" ]]; then
    cp "$ROOT_DIR/$file" "$SNAPSHOT_DIR/"
    echo "$file" >> "$MANIFEST_FILE"
  fi
done

if git -C "$ROOT_DIR" rev-parse --git-dir >/dev/null 2>&1; then
  git -C "$ROOT_DIR" bundle create "$SNAPSHOT_DIR/lvtp-repo.bundle" --all
  git -C "$ROOT_DIR" rev-parse HEAD > "$SNAPSHOT_DIR/git-head.txt"
  echo "git-bundle" >> "$MANIFEST_FILE"
fi

tar --exclude='.git' --exclude='node_modules' --exclude='dist' --exclude='build' --exclude='backups' --exclude='__pycache__' \
  -czf "$SNAPSHOT_DIR/source-code.tar.gz" -C "$ROOT_DIR" .

if [[ -d "$ROOT_DIR/docs" ]]; then
  tar -czf "$SNAPSHOT_DIR/docs.tar.gz" -C "$ROOT_DIR" docs
fi

echo "snapshot_dir=$SNAPSHOT_DIR" >> "$MANIFEST_FILE"
(
  cd "$SNAPSHOT_DIR"
  find . -type f ! -name "checksums.sha256" -print0 | sort -z | xargs -0 sha256sum > checksums.sha256
)

# Seal the manifest before hashing, then package exactly the verified snapshot.
bash "$ROOT_DIR/scripts/backup/lvtp-verify-backup.sh" "$SNAPSHOT_DIR" >/dev/null
tar -czf "$ARCHIVE" -C "$BACKUP_ROOT" "$(basename "$SNAPSHOT_DIR")"
echo "[LVTP] Manifest: $MANIFEST_FILE"
echo "[LVTP] Checksums: $CHECKSUM_FILE"
echo "[LVTP] Restore archive: $ARCHIVE"
echo "Backup complete."
