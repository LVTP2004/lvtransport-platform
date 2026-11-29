"""Typecheck and build LVTransport from a temporary snapshot of current sources."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[2]
APPS = ("api", "web", "admin", "driver", "business")


def skip_generated(directory, names):
    parent = Path(directory)
    return [
        name for name in names
        if name in {"node_modules", "dist", ".vite"}
        or name.endswith(".tsbuildinfo")
        or (name.endswith(".js") and any(
            (parent / (name[:-3] + suffix)).is_file() for suffix in (".ts", ".tsx")
        ))
    ]


def link_modules(source, destination, snapshot, workspace, packages):
    destination.mkdir()
    for entry in source.iterdir():
        if entry.name in {"@lvtransport", ".bin"} and entry.is_dir():
            link_modules(entry, destination / entry.name, snapshot, workspace, packages)
            continue
        resolved = entry.resolve()
        relative = resolved.relative_to(workspace) if resolved.is_relative_to(workspace) else None
        target = packages.get(f'{source.name}/{entry.name}')
        if target is None:
            target = snapshot / relative if relative is not None and (snapshot / relative).exists() else entry
        (destination / entry.name).symlink_to(target, target_is_directory=entry.is_dir())


def tree_digest(directory):
    digest = hashlib.sha256()
    for path in sorted(directory.rglob("*")):
        if path.is_file() and not path.is_symlink():
            digest.update(path.relative_to(directory).as_posix().encode() + b"\0")
            digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def verify_staging_options(snapshot):
    # Use the same env loader and Firebase validator as the browser build.
    # Keep credential values out of diagnostics.
    check = """
import { loadEnv } from 'vite';
import { resolveFirebaseWebOptions } from '../../packages/auth/src/config/lvtp-firebase.ts';
const env = loadEnv('staging', process.cwd());
try {
  resolveFirebaseWebOptions({ ...env, MODE: 'staging' });
  if (!/^http:\\/\\/(localhost|127\\.0\\.0\\.1):44224\\/api\\/v1\\/?$/.test(env.VITE_API_BASE_URL)
      || env.VITE_LVTP_STAGING_CHECKOUT !== 'true') {
    throw new Error();
  }
} catch {
  process.exitCode = 1;
}
"""
    for app in ("web", "admin", "driver"):
        result = subprocess.run(
            ["node", "--import", "tsx", "--input-type=module", "-e", check],
            cwd=snapshot / "apps" / app, capture_output=True,
        )
        if result.returncode:
            raise SystemExit(
                f"{app}: staging requires isolated Firebase web options, the existing "
                "44224 acceptance API and enabled test Checkout."
            )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--staging", action="store_true", help="Build web for /aceptacion-lv/")
    parser.add_argument("--web-base", choices=("/aceptacion-lv/", "/aceptacion-lv/recorrido/"),
                        default="/aceptacion-lv/", help="Existing acceptance base for the staging build")
    parser.add_argument("--workspace", type=Path, default=ROOT, help="LVTransport checkout to verify")
    args = parser.parse_args()
    workspace = args.workspace.resolve()
    work = Path(tempfile.mkdtemp(prefix="lvtp-source-build-"))
    snapshot = work / "source"
    snapshot.mkdir()
    for directory in ("apps", "packages"):
        shutil.copytree(workspace / directory, snapshot / directory, ignore=skip_generated)
    for name in ("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"):
        shutil.copy2(workspace / name, snapshot / name)
    source_digest = tree_digest(snapshot)
    # Link existing dependencies after hashing the source. Redirect workspace
    # package links to the snapshot so builds cannot resolve stale originals.
    packages = {
        json.loads(manifest.read_text())["name"]: manifest.parent
        for group in ("apps", "packages")
        for manifest in (snapshot / group).glob("*/package.json")
    }
    for modules in [workspace / "node_modules", *workspace.glob("apps/*/node_modules"),
                    *workspace.glob("packages/*/node_modules")]:
        link_modules(modules, snapshot / modules.relative_to(workspace), snapshot, workspace, packages)
    if args.staging:
        verify_staging_options(snapshot)
    outputs = work / "artifacts"
    outputs.mkdir()
    for app in APPS:
        cwd = snapshot / "apps" / app
        subprocess.run(
            ["pnpm", "exec", "tsc", "--noEmit", "--incremental",
             "--tsBuildInfoFile", str(work / f"{app}.tsbuildinfo")], cwd=cwd, check=True,
        )
        output = outputs / app
        command = (["tsc", "-p", "tsconfig.json", "--outDir", str(output),
                    "--incremental", "--tsBuildInfoFile", str(work / "api-build.tsbuildinfo")]
                   if app == "api" else ["vite", "build", "--outDir", str(output)])
        if args.staging and app != "api":
            command.extend(["--mode", "staging"])
            if app == "web":
                command.extend(["--base", args.web_base])
        subprocess.run(["pnpm", "exec", *command], cwd=cwd, check=True)
    manifest = {
        "base_commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=workspace, text=True).strip(),
        "snapshot_sha256": source_digest,
        "mode": "staging" if args.staging else "production-build",
        "web_base": args.web_base if args.staging else "/",
        "artifacts": {app: tree_digest(outputs / app) for app in APPS},
    }
    (work / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(work / "manifest.json")


if __name__ == "__main__":
    main()
