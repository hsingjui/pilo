#!/usr/bin/env python3
"""Validate release inputs and stamp Nightly versions into CI checkouts only."""

import base64
import json
import os
import re
import subprocess
import sys
import tomllib
from pathlib import Path

CORE = r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"
DESKTOP = Path("crates/pilo-desktop/Cargo.toml")
WEB = Path("web/nsh.json")
MANIFEST = Path("nsh.json")
ROOT = Path("Cargo.toml")


def read_toml(path):
    return tomllib.loads(path.read_text(encoding="utf-8"))


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write(path, content):
    path.write_text(content, encoding="utf-8", newline="\n")


def latest_stable():
    repo = os.environ["GITHUB_REPOSITORY"]
    tag = subprocess.check_output(
        ["gh", "api", f"repos/{repo}/releases/latest", "--jq", ".tag_name"], text=True
    ).strip()
    match = re.fullmatch(f"v{CORE}", tag)
    if not match:
        raise SystemExit(f"Expected a stable vX.Y.Z release, got {tag!r}")
    return tuple(map(int, match.groups()))


def nightly_version():
    run = int(os.environ["GITHUB_RUN_NUMBER"])
    record = Path(os.environ["RUNNER_TEMP"]) / "pilo-nightly-version" / "version.txt"
    if int(os.environ["GITHUB_RUN_ATTEMPT"]) > 1:
        repo = os.environ["GITHUB_REPOSITORY"]
        run_id = os.environ["GITHUB_RUN_ID"]
        count = subprocess.check_output(
            ["gh", "api", f"repos/{repo}/actions/runs/{run_id}/artifacts?name=pilo-nightly-version",
             "--jq", ".total_count"], text=True
        ).strip()
        if int(count):
            subprocess.run(
                ["gh", "run", "download", run_id, "--repo", repo, "--name", "pilo-nightly-version",
                 "--dir", str(record.parent)], check=True
            )
            version = record.read_text(encoding="utf-8").strip()
            if not re.fullmatch(f"{CORE}-nightly\\.{run}", version):
                raise SystemExit(f"Invalid Nightly version for run {run}: {version!r}")
            return version, False
    major, minor, patch = latest_stable()
    version = f"{major}.{minor}.{patch + 1}-nightly.{run}"
    record.parent.mkdir(parents=True, exist_ok=True)
    write(record, version + "\n")
    return version, True


def check(label, actual, expected):
    if actual != expected:
        raise SystemExit(f"{label}: expected {expected!r}, got {actual!r}")


def source_version():
    workspace = read_toml(ROOT)["workspace"]
    version = workspace["package"]["version"]
    if not re.fullmatch(f"{CORE}(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?", version):
        raise SystemExit(f"Unsupported release version: {version!r}")

    desktop = read_toml(DESKTOP)["package"]
    check(DESKTOP, desktop["version"], version)
    check(MANIFEST, read_json(MANIFEST)["version"], version)
    check(WEB, read_json(WEB)["version"], version)
    members = {
        read_toml(Path(path) / "Cargo.toml")["package"]["name"]
        for path in workspace["members"]
    }
    locks = {
        ROOT.with_suffix(".lock"): members,
        DESKTOP.with_suffix(".lock"): (members - {"pilo-cli"}) | {desktop["name"]},
    }
    for path, names in locks.items():
        local = {
            pkg["name"]: pkg["version"]
            for pkg in read_toml(path)["package"]
            if "source" not in pkg
        }
        for name in names:
            check(f"{path} ({name})", local.get(name), version)
    return version, locks


def prepare():
    version, _ = source_version()
    ref_type = os.environ["GITHUB_REF_TYPE"]
    ref_name = os.environ["GITHUB_REF_NAME"]
    nightly = os.environ["NIGHTLY"] == "true"
    release_tag = ""
    save_nightly_version = False
    if ref_type == "tag":
        check("Release tag", ref_name, f"v{version}")
        if os.environ["GITHUB_EVENT_NAME"] == "push":
            release_tag = ref_name
    if nightly:
        check("Nightly branch", os.environ["GITHUB_REF"], "refs/heads/main")
        version, save_nightly_version = nightly_version()
        release_tag = "nightly"

    manifest = read_json(MANIFEST)
    # Local dev uses app.hsingjui.pilo.dev; both release channels update the same app.
    manifest.update(name="Pilo", id="app.hsingjui.pilo", version=version)
    public_key = os.environ["NSH_UPDATE_PUBLIC_KEY"].strip()
    if public_key:
        try:
            if len(base64.b64decode(public_key, validate=True)) != 32:
                raise ValueError()
        except ValueError:
            raise SystemExit("NSH_UPDATE_PUBLIC_KEY must contain an nsh keygen .pub file")
        repo = os.environ["GITHUB_REPOSITORY"]
        server = os.environ["GITHUB_SERVER_URL"]
        manifest["updater"] = {
            "github": repo,
            "publicKey": public_key,
            "channels": {"nightly": f"{server}/{repo}/releases/download/nightly/latest.json"},
        }
    elif nightly or ref_type == "tag":
        raise SystemExit("Missing GitHub Actions variable: NSH_UPDATE_PUBLIC_KEY")

    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print(f"version={version}", file=output)
        print(f"release_tag={release_tag}", file=output)
        print(f"nightly_version={version if nightly else ''}", file=output)
        print(f"save_nightly_version={str(save_nightly_version).lower()}", file=output)
        print(f"nsh_manifest={json.dumps(manifest)}", file=output)
    print(f"Building Pilo {version}")


def stamp(version):
    if not version:
        return
    if not re.fullmatch(f"{CORE}-nightly\\.[1-9][0-9]*", version):
        raise SystemExit(f"Invalid Nightly version: {version!r}")
    original, locks = source_version()
    for path in (ROOT, DESKTOP):
        content = path.read_text(encoding="utf-8")
        write(path, content.replace(f'version = "{original}"', f'version = "{version}"', 1))
    for path, names in locks.items():
        content = path.read_text(encoding="utf-8")
        for name in names:
            package = f'[[package]]\nname = "{name}"\nversion = "'
            # Only replace the workspace package entries, never a registry dependency.
            content = content.replace(f'{package}{original}"\n', f'{package}{version}"\n', 1)
        write(path, content)
    for path in (MANIFEST, WEB):
        manifest = read_json(path)
        manifest["version"] = version
        write(path, json.dumps(manifest, indent="\t") + "\n")
    check("Stamped version", source_version()[0], version)


if __name__ == "__main__":
    if sys.argv[1:] == ["prepare"]:
        prepare()
    elif len(sys.argv) == 3 and sys.argv[1] == "stamp":
        stamp(sys.argv[2])
    else:
        raise SystemExit(f"Usage: {sys.argv[0]} prepare | stamp <nightly-version>")
