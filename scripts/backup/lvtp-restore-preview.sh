#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <snapshot-tar.gz> <target-dir>"
  exit 1
fi

ARCHIVE="$1"
TARGET_DIR="$2"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Validate in isolation before exposing the restored snapshot. Never run scripts
# from the archive or overwrite an existing working directory.
python3 - "$ARCHIVE" "$TARGET_DIR" "$SCRIPT_DIR/lvtp-verify-backup.sh" <<'PY'
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tarfile
import tempfile

archive, target_arg, verifier = sys.argv[1:]
target = Path(os.path.abspath(target_arg))
if target.is_symlink() or (target.exists() and (not target.is_dir() or any(target.iterdir()))):
    raise SystemExit("Restore target must be an absent or empty directory")
target.parent.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(prefix=".lvtp-restore-", dir=target.parent) as scratch:
    prepared = Path(scratch) / "verified"
    prepared.mkdir(mode=0o700)
    with tarfile.open(archive, "r:gz") as source:
        members = source.getmembers()
        roots = {PurePosixPath(member.name).parts[0] for member in members if member.name}
        if len(roots) != 1 or not re.fullmatch(r"snapshot-\d{8}T\d{6}Z", next(iter(roots), "")):
            raise SystemExit("Archive must contain exactly one dated snapshot directory")
        if any(PurePosixPath(member.name).is_absolute() or ".." in PurePosixPath(member.name).parts
               for member in members):
            raise SystemExit("Archive contains an unsafe path")
        source.extractall(prepared, members=members, filter="data")
    snapshot = prepared / next(iter(roots))
    subprocess.run(["bash", verifier, str(snapshot)], check=True)
    os.replace(prepared, target)
    print(f"[LVTP] Verified restore preview: {target / snapshot.name}")
PY
