#!/bin/sh
# Build the WASM engine into dist/engine/ on Linux or macOS: the CI twin of tools/build_engine.ps1
# (zandronum.js + .wasm, and the engine's zandronum.pk3 / skulltag_actors.pk3 made with the
# release's zipdir, byte-identical to the 3.2.1 release's).
#   sh tools/build_engine.sh [Debug|Release] ["3.2.1 3.3"]
# Builds both engines by default: 3.2.1 (engine/ -> dist/engine/) and 3.3-alpha r260925-2352
# (engine33/ -> dist/engine33/, for MM8BDM and the 3.3 servers).
# Needs Emscripten active (emsdk_env.sh sourced: emcmake on PATH), a native C/C++ compiler, CMake
# and Ninja.
set -e
repo="$(cd "$(dirname "$0")/.." && pwd)"
type="${1:-Release}"
host="$repo/build/host"

# 1. native host tools (lemon, re2c, zipdir), with the system compiler (never Emscripten)
cmake -S "$repo/engine/web/host" -B "$host" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5
cmake --build "$host"

for version in ${2:-3.2.1 3.3}; do
  case "$version" in
    3.2.1) tree=engine; suffix= ;;
    3.3) tree=engine33; suffix=33 ;;
    *) echo "unknown version $version" >&2; exit 1 ;;
  esac
  # 2. the engine's pk3s
  out="$repo/dist/engine$suffix"
  mkdir -p "$out"
  "$host/zipdir/zipdir" -udfq "$out/zandronum.pk3" "$repo/$tree/wadsrc/static"
  "$host/zipdir/zipdir" -udfq "$out/skulltag_actors.pk3" "$repo/$tree/wadsrc_st/static"

  # 3. the engine
  build="$repo/build/engine$suffix-$(echo "$type" | tr 'A-Z' 'a-z')"
  emcmake cmake -S "$repo/$tree/web" -B "$build" -G Ninja -DCMAKE_BUILD_TYPE="$type" \
    -DHOST_TOOLS="$host" -DCMAKE_POLICY_VERSION_MINIMUM=3.5
  cmake --build "$build"
  cp "$build/zandronum.js" "$build/zandronum.wasm" "$out/"
  ls -l "$out"
done
