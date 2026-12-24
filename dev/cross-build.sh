#!/bin/bash
# cross-build.sh <rust target> <zig target> [cargo args]
# Builds core/ for another target, with zig (pip install ziglang) as C compiler and linker.
# Works from any folder: it finds dev/zcc, dev/zar and core/Cargo.toml next to itself.
set -e
[ $# -ge 2 ] || { echo "usage: $0 <rust target> <zig target> [cargo args]" >&2; exit 2; }
D=$(cd "$(dirname "$0")" && pwd); ROOT=$(dirname "$D")
python3 -m ziglang version >/dev/null 2>&1 || { echo "zig is missing: pip3 install ziglang" >&2; exit 1; }
export RUSTC_BOOTSTRAP=1 NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1 ZT=$2; U=$(echo $1|tr a-z- A-Z_); u=$(echo $1|tr - _)
export CARGO_TARGET_${U}_LINKER="$D/zcc" CC_$u="$D/zcc" AR_$u="$D/zar"
r=$1; shift 2; cd "$ROOT/core"; exec cargo build --release --target $r -Zbuild-std=std,panic_abort "$@"
