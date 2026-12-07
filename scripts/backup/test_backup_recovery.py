"""Exercise the real backup scripts using disposable repositories, never live data."""

import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest


SCRIPTS = Path(__file__).resolve().parent


class BackupRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="lvtp-backup-test-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.repo = self.root / "source with spaces"
        shutil.copytree(SCRIPTS, self.repo / "scripts/backup")
        for directory in ("apps/web", "packages/auth", "docs"):
            (self.repo / directory).mkdir(parents=True)
        (self.repo / "README.md").write_text("Synthetic restore fixture\n")
        (self.repo / "package.json").write_text('{"name":"synthetic-backup"}\n')
        (self.repo / "apps/web/index.html").write_text("Synthetic source\n")
        (self.repo / "docs/fixture.md").write_text("Synthetic documentation\n")
        self.output = self.root / "private backups"

    def run_script(self, name, *arguments, repo=None):
        return subprocess.run(
            ["bash", str((repo or self.repo) / "scripts/backup" / name), *map(str, arguments)],
            env={**os.environ, "BACKUP_ROOT": str(self.output)},
            capture_output=True, text=True, timeout=30,
        )

    def backup(self, repo=None):
        result = self.run_script("lvtp-backup.sh", repo=repo)
        self.assertEqual(result.returncode, 0, result.stderr)
        snapshots = list(self.output.glob("snapshot-*"))
        self.assertEqual(len(snapshots), 1)
        return snapshots[0]

    def test_completed_snapshot_passes_its_own_integrity_check(self):
        snapshot = self.backup()
        result = self.run_script("lvtp-verify-backup.sh", snapshot)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(snapshot.stat().st_mode & 0o077, 0)
        self.assertIn(f"snapshot_dir={snapshot}", (snapshot / "manifest.txt").read_text())

    def test_archive_round_trip_and_tamper_detection(self):
        snapshot = self.backup()
        archive = self.output / ("lvtp-" + snapshot.name + ".tar.gz")
        self.assertTrue(archive.is_file(), "The documented restore archive was not produced")
        target = self.root / "restore preview"
        result = self.run_script("lvtp-restore-preview.sh", archive, target)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        restored = target / snapshot.name
        self.assertEqual((restored / "apps/web/index.html").read_bytes(),
                         (self.repo / "apps/web/index.html").read_bytes())
        result = self.run_script("lvtp-restore-check.sh", restored)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        # A structurally valid but changed source archive must not pass recovery.
        with tarfile.open(restored / "source-code.tar.gz", "w:gz") as changed:
            changed.add(self.repo / "README.md", arcname="README.md")
        result = self.run_script("lvtp-restore-check.sh", restored)
        self.assertNotEqual(result.returncode, 0)

    def test_preview_refuses_existing_content(self):
        snapshot = self.backup()
        archive = self.output / ("lvtp-" + snapshot.name + ".tar.gz")
        self.assertTrue(archive.is_file())
        target = self.root / "existing"
        target.mkdir()
        sentinel = target / "keep.txt"
        sentinel.write_text("Keep existing work\n")
        result = self.run_script("lvtp-restore-preview.sh", archive, target)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(target.iterdir()), [sentinel])
        self.assertEqual(sentinel.read_text(), "Keep existing work\n")

    def test_linked_worktree_includes_git_rollback_bundle(self):
        def git(*args):
            return subprocess.check_output(["git", "-C", str(self.repo), *args],
                                           text=True, stderr=subprocess.PIPE).strip()
        git("init", "-b", "main")
        git("add", ".")
        git("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid",
            "commit", "-m", "Synthetic recovery fixture")
        head = git("rev-parse", "HEAD")
        worktree = self.root / "linked worktree"
        git("worktree", "add", "--detach", str(worktree), head)
        snapshot = self.backup(repo=worktree)
        self.assertEqual((snapshot / "git-head.txt").read_text().strip(), head)
        bundle = snapshot / "lvtp-repo.bundle"
        self.assertTrue(bundle.is_file())
        git("bundle", "verify", str(bundle))

    def test_preview_does_not_publish_a_corrupted_snapshot(self):
        snapshot = self.backup()
        (snapshot / "manifest.txt").write_text("Synthetic corruption\n")
        archive = self.root / "corrupted.tar.gz"
        with tarfile.open(archive, "w:gz") as changed:
            changed.add(snapshot, arcname=snapshot.name)
        target = self.root / "unpublished"
        result = self.run_script("lvtp-restore-preview.sh", archive, target)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(target.exists())

    def test_preview_rejects_archive_paths_outside_the_snapshot(self):
        archive = self.root / "unsafe.tar.gz"
        with tarfile.open(archive, "w:gz") as unsafe:
            unsafe.add(self.repo / "README.md", arcname="snapshot-20261207T000000Z/../../outside.txt")
        target = self.root / "unpublished"
        result = self.run_script("lvtp-restore-preview.sh", archive, target)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(target.exists())
        self.assertFalse((self.root / "outside.txt").exists())


if __name__ == "__main__":
    unittest.main()
