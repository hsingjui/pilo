#!/usr/bin/env bash
# Builds the pilo CLI for one app ID and stages it in a packaged app's bin/.
#
#   scripts/stage-pilo-cli.sh <app-resources-dir> <app-id> <version> [rust-target]
#
# <app-resources-dir> is Pilo.app/Contents/Resources on macOS and the app
# directory on Windows and Linux. The CLI is named pilo, or pilo-dev for the
# dev app ID (.exe on Windows), and connects to <app-id> by default.
# Pass [rust-target] (or PILO_CLI_TARGET) when cross-compiling.
set -euo pipefail

if [[ $# -lt 3 || $# -gt 4 ]]; then
  echo "usage: $0 <app-resources-dir> <app-id> <version> [rust-target]" >&2
  exit 2
fi
resources=$1
app_id=$2
version=$3
target="${4:-${PILO_CLI_TARGET:-}}"

case "$app_id" in
  app.hsingjui.pilo) name=pilo ;;
  app.hsingjui.pilo.dev) name=pilo-dev ;;
  *)
    echo "unknown Pilo app ID: $app_id" >&2
    exit 1
    ;;
esac
exe=""
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) exe=.exe ;;
esac

root=$(cd "$(dirname "$0")/.." && pwd)
target_dir="${CARGO_TARGET_DIR:-$root/target}"
cargo_args=(build --manifest-path "$root/Cargo.toml" --release --locked -p pilo-cli --bin pilo)
if [[ -n "$target" ]]; then
  cargo_args+=(--target "$target")
  built="$target_dir/$target/release/pilo$exe"
else
  built="$target_dir/release/pilo$exe"
fi
PILO_CLI_APP_ID="$app_id" cargo "${cargo_args[@]}"

mkdir -p "$resources/bin"
dest="$resources/bin/$name$exe"
cp "$built" "$dest"
if [[ -z "$exe" ]]; then
  chmod 755 "$dest"
fi
if [[ "$(uname -s)" == "Darwin" ]]; then
  codesign --force --sign - --timestamp=none "$dest"
  codesign --verify --strict "$dest"
fi

is_cross=0
if [[ -n "$target" ]]; then
  host_arch=$(uname -m)
  case "$host_arch" in
    arm64) host_arch=aarch64 ;;
    amd64) host_arch=x86_64 ;;
  esac
  target_arch=${target%%-*}
  if [[ "$target_arch" != "$host_arch" ]]; then
    is_cross=1
  fi
fi

if [[ "$is_cross" == 1 ]]; then
  if [[ "$(uname -s)" == "Darwin" ]]; then
    expected_lipo="$target_arch"
    [[ "$expected_lipo" == "aarch64" ]] && expected_lipo=arm64
    actual_lipo=$(lipo -archs "$dest")
    if [[ "$actual_lipo" != "$expected_lipo" ]]; then
      echo "expected $dest arch $expected_lipo, got $actual_lipo" >&2
      exit 1
    fi
  fi
  echo "staged $dest (cross-built for $target)"
  exit 0
fi

output=$("$dest" version)
EXPECTED_CLI="$version" EXPECTED_APP_ID="$app_id" CLI_OUTPUT="$output" python3 - <<'PY'
import json
import os

reported = json.loads(os.environ["CLI_OUTPUT"])
expected = {"cli": os.environ["EXPECTED_CLI"], "appId": os.environ["EXPECTED_APP_ID"]}
if reported != expected:
    raise SystemExit(f"pilo version printed {reported}, expected {expected}")
PY
echo "staged $dest ($output)"
