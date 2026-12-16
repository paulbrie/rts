#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p web
# Keep each worker's fixed-size simulation buffers proportional to its map.
for km in 1 2 3; do
  case "$km" in
    1) feature=; output=web/sim.wasm ;;
    2) feature=medium; output=web/sim-2.wasm ;;
    3) feature=large; output=web/sim-3.wasm ;;
  esac
  cargo build --manifest-path sim/Cargo.toml --target wasm32-unknown-unknown --release --features "$feature"
  cp sim/target/wasm32-unknown-unknown/release/rts_sim.wasm "$output"
  echo "Built $output ($km km)"
done
