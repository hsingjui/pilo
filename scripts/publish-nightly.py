#!/usr/bin/env python3
"""Publish a signed build on the rolling GitHub Nightly prerelease."""

import hashlib
import json
import os
import re
import subprocess
import tempfile
from datetime import datetime
from pathlib import Path
from zipfile import ZipFile
from zoneinfo import ZoneInfo

TAG = "nightly"
TITLE_PREFIX = "Pilo Nightly v"
ASSETS = Path("release-assets")
MANIFEST = ("latest.json", "latest.json.sig")
NIGHTLY_VERSION = r"\d+\.\d+\.\d+-nightly\.\d+"
ASSET_VERSION = re.compile(rf"^Pilo-(?:Portable-|v)?({NIGHTLY_VERSION})-")
KEEP_BUILDS = 3


def gh(*args, **kwargs):
    return subprocess.run(["gh", "release", *args], text=True, **kwargs)


def release_info():
    result = gh("view", TAG, "--json", "name,isDraft,isPrerelease,assets", capture_output=True)
    if result.returncode and result.stderr.strip() == "release not found":
        return None
    result.check_returncode()
    info = json.loads(result.stdout)
    if not info["isPrerelease"]:
        raise SystemExit(f"Refusing to modify {TAG!r}: it is not a prerelease")
    return info


def sha256(path):
    with path.open("rb") as stream:
        return "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()


def upload_packages(existing, version):
    pending = []
    for path in sorted(ASSETS.iterdir()):
        if path.name in MANIFEST:
            continue
        match = ASSET_VERSION.match(path.name)
        if not match or match[1] != version:
            raise SystemExit(f"Unexpected Nightly asset: {path.name}")
        asset = existing.get(path.name)
        if asset and asset["state"] != "uploaded":
            # GitHub can leave an empty asset after an interrupted upload.
            gh("delete-asset", TAG, path.name, "--yes", check=True)
            asset = None
        if not asset:
            pending.append(str(path))
        elif path.suffix != ".sig" and asset["digest"] != sha256(path):
            raise SystemExit(f"{path.name} already exists with different bytes; start a new build")
    if pending:
        gh("upload", TAG, *pending, check=True)


def backup_name(version):
    return f"Pilo-{version}-update-feed.zip"


def recover_published_manifest(info):
    if info["isDraft"]:
        return None
    version = info["name"].removeprefix(TITLE_PREFIX)
    if info["name"] != TITLE_PREFIX + version or not re.fullmatch(NIGHTLY_VERSION, version):
        raise SystemExit(f"Unknown published Nightly title: {info['name']!r}")

    # The title changes only after both live assets are uploaded. Keep a single
    # immutable copy of its signed pair on GitHub before replacing either file.
    existing = {asset["name"]: asset for asset in info["assets"]}
    name = backup_name(version)
    backup = existing.get(name)
    has_backup = backup is not None and backup["state"] == "uploaded"
    with tempfile.TemporaryDirectory() as directory:
        folder = Path(directory)
        if has_backup:
            gh("download", TAG, "--pattern", name, "--dir", directory, check=True)
            with ZipFile(folder / name) as archive:
                for filename in MANIFEST:
                    (folder / filename).write_bytes(archive.read(filename))
        else:
            gh("download", TAG, "--pattern", MANIFEST[0], "--pattern", MANIFEST[1],
               "--dir", directory, check=True)
        manifest = json.loads((folder / MANIFEST[0]).read_bytes())
        if manifest["version"] != version:
            raise SystemExit(f"Nightly feed does not match published version {version}")

        if has_backup:
            changed = [
                str(folder / filename) for filename in MANIFEST
                if existing.get(filename, {}).get("digest") != sha256(folder / filename)
            ]
            if changed:
                print(f"Restoring the signed Nightly feed for {version}", flush=True)
                gh("upload", TAG, *changed, "--clobber", check=True)
        else:
            if backup:
                gh("delete-asset", TAG, name, "--yes", check=True)
            with ZipFile(folder / name, "w") as archive:
                for filename in MANIFEST:
                    archive.write(folder / filename, filename)
            gh("upload", TAG, str(folder / name), check=True)
    return version


def publish_manifest(title, notes):
    # A client fetching across the switch may fail signature verification. If
    # this process is killed, the next publisher repairs the pair from GitHub.
    try:
        gh("upload", TAG, *(str(ASSETS / name) for name in MANIFEST), "--clobber", check=True)
        gh("edit", TAG, "--draft=false", "--latest=false", "--title", title, "--notes", notes, check=True)
    except subprocess.CalledProcessError:
        info = release_info()
        if info is not None:
            recover_published_manifest(info)
        raise


def version_key(version):
    core, run = version.split("-nightly.")
    return (*map(int, core.split(".")), int(run))


def main():
    # The workflow calls this after packaging and signing, before uploading.
    build_time = datetime.now(ZoneInfo("Asia/Shanghai")).strftime("%Y-%m-%d %H:%M")
    version = os.environ["VERSION"]
    sha = os.environ["GITHUB_SHA"]
    title = TITLE_PREFIX + version
    info = release_info()
    if info is None:
        gh("create", TAG, "--draft", "--prerelease", "--latest=false", "--target", sha,
           "--title", "Pilo Nightly", "--notes", "Nightly build in progress.", check=True)
        info = release_info()
        if info is None:
            raise SystemExit("Could not read the Nightly release draft")
    existing = {asset["name"]: asset for asset in info["assets"]}
    published = recover_published_manifest(info)
    candidate = version_key(version)
    if published is not None:
        current = version_key(published)
        # A delayed preflight can see a newer stable release with a smaller run number.
        if current >= candidate or current[-1] >= candidate[-1]:
            print(f"Skipping {version}: {published} is already published on Nightly")
            return

    upload_packages(existing, version)
    repo = f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}"
    notes = (
        f"Nightly build `v{version}`\n\n"
        f"Build ready: {build_time} (UTC+8)\n\n"
        f"Commit: [`{sha[:12]}`]({repo}/commit/{sha}) · "
        f"[Build log]({repo}/actions/runs/{os.environ['GITHUB_RUN_ID']})\n\n"
        "This is a test build. Download the package matching the version above."
    )
    publish_manifest(title, notes)

    # Only published builds have feed backups. Keep them instead of letting
    # packages from unsuccessful builds displace them in retention.
    builds = {
        match[1] for name, asset in existing.items()
        if (match := ASSET_VERSION.match(name))
        and name == backup_name(match[1]) and asset["state"] == "uploaded"
    }
    builds.add(version)
    if published is not None:
        builds.add(published)
    keep = set(sorted(builds, key=version_key, reverse=True)[:KEEP_BUILDS])
    for name in existing:
        if (match := ASSET_VERSION.match(name)) and match[1] not in keep:
            build = version_key(match[1])
            if build < candidate and build[-1] < candidate[-1]:
                gh("delete-asset", TAG, name, "--yes")


if __name__ == "__main__":
    main()
