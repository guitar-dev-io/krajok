#!/bin/bash
# xb.sh <rust target> <zig target> [cargo args]
export RUSTC_BOOTSTRAP=1 NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1 ZT=$2; U=$(echo $1|tr a-z- A-Z_); u=$(echo $1|tr - _)
export CARGO_TARGET_${U}_LINKER=/tmp/zcc CC_$u=/tmp/zcc AR_$u=/tmp/zar
r=$1; shift 2; exec cargo build --release --target $r -Zbuild-std=std,panic_abort "$@"
