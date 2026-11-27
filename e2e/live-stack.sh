#!/usr/bin/env bash
# Live TetherPLC stack for e2e/plc-live.spec.ts:
#   tplc-image + tether-plc (real scan loop, pre-deployed LiveDemo pkg)
#   → tplc-io (tether_io catalog/functions over TCP, dynamic plc.*
#     field entries from the running program)
#   → `tplc serve` :$LIVE_PORT with --ctl → ctl.sock (/ws carries the
#     binary ctl frames + compile/catalog meta-ops, F_EVENT pushes)
#     and --tplc-io → the provider, whose /tether-io WebSocket endpoint
#     gives browsers the live catalog + values.
#
# Env: TPLC_ROOT (default ../.. — the enclosing TetherPLC checkout when
#      this repo is its TetherWebUI submodule), LIVE_PORT (default 8090),
#      TPLC (tplc binary), TPLC_LIBDIRS (colon-separated, same default
#      as playwright.config).
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
TPLC_ROOT=${TPLC_ROOT:-$ROOT/..}
PORT=${LIVE_PORT:-8090}
IMG=/tplc_pw_live_$$
W=$(mktemp -d /tmp/tplc-live-stack.XXXXXX)
RT_PID="" SRV_PID="" IO_PID=""

cleanup() {
    [ -n "$SRV_PID" ] && kill "$SRV_PID" 2>/dev/null || true
    [ -n "$IO_PID" ] && kill "$IO_PID" 2>/dev/null || true
    [ -n "$RT_PID" ] && kill "$RT_PID" 2>/dev/null || true
    [ -n "$RT_PID" ] && wait "$RT_PID" 2>/dev/null || true
    "$TPLC_ROOT/build/tplc-image" unlink "$IMG" >/dev/null 2>&1 || true
    rm -f /tmp/tplc-live-shadow-cand.tplc /tmp/tplc-live-demo.tplc
    rm -rf "$W"
}
trap cleanup EXIT INT TERM

TPLC=${TPLC:-$TPLC_ROOT/compiler/target/debug/tplc}
TPLCC=${TPLCC:-$TPLC_ROOT/compiler/target/debug/tplcc}
IMAGE_CLI=${TPLC_IMAGE:-$TPLC_ROOT/build/tplc-image}
PLC=${TPLC_HOST:-$TPLC_ROOT/build/tether-plc}
IO=${TPLC_IO:-$TPLC_ROOT/build/tplc-io}
for b in "$TPLC" "$TPLCC" "$IMAGE_CLI" "$PLC" "$IO"; do
    [ -x "$b" ] || { echo "live-stack: missing $b" >&2; exit 1; }
done

# pre-deployed program: free-running counter + TON so prog status and
# task suspend/step have observable state
cat > "$W/livedemo.st" <<'EOF'
PROGRAM LiveDemo
VAR
    cnt  : DINT := 0;
    tick : TON;
END_VAR
cnt := cnt + 1;
tick(IN := TRUE, PT := T#100ms);
END_PROGRAM
EOF
"$TPLCC" build "$W/livedemo.st" -o "$W/livedemo.tplc" >/dev/null
# fixed paths the spec reads: the boot program (deploy .tplc… restores
# it as the shadow candidate's migration predecessor) and the candidate
cp "$W/livedemo.tplc" /tmp/tplc-live-demo.tplc

# shadow candidate for the promote E2E: same layout (clean state
# migration), +2/scan counter, distinct program name so the post-promote
# PROG_STATUS name proves the swap. Copied to a fixed path the spec reads.
cat > "$W/shadowcand.st" <<'EOF'
PROGRAM ShadowDemo
VAR
    cnt  : DINT := 0;
    tick : TON;
END_VAR
cnt := cnt + 2;
tick(IN := TRUE, PT := T#100ms);
END_PROGRAM
EOF
# --change-against embeds the migrate_desc + tplc_migrate rule table
# SHADOW_LOAD requires for active→candidate state migration
"$TPLCC" build "$W/shadowcand.st" --change-against "$W/livedemo.tplc" \
    -o "$W/shadowcand.tplc" >/dev/null
cp "$W/shadowcand.tplc" /tmp/tplc-live-shadow-cand.tplc

"$IMAGE_CLI" create "$IMG" 64 64 >/dev/null
"$PLC" --image "$IMG" --package "$W/livedemo.tplc" --ctl "$W/ctl.sock" \
    --packages "$W/packages" >"$W/rt.log" 2>&1 &
RT_PID=$!
for _ in $(seq 100); do
    [ -S "$W/ctl.sock" ] && break
    sleep 0.1
done
[ -S "$W/ctl.sock" ] || { echo "live-stack: ctl.sock never appeared" >&2; exit 1; }

LIBDIRS=""
IFS=':' read -ra dirs <<< "${TPLC_LIBDIRS:-$TPLC_ROOT/libraries/tempctrl:$TPLC_ROOT/compat/tc2:$TPLC_ROOT/compat/tc3}"
for d in "${dirs[@]}"; do LIBDIRS="$LIBDIRS --libdir $d"; done

# tplc-io: tether_io provider on a free TCP port. --pkg covers the
# boot-time --package load; --packages covers ctl-deployed packages so
# dynamic plc.* field entries get TYPC types either way.
IO_PORT=$(python3 - <<'PY' 2>/dev/null || echo 43771
import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()
PY
)
"$IO" --ctl "$W/ctl.sock" --port "$IO_PORT" --bind 127.0.0.1 \
    --packages "$W/packages" --pkg "$W/livedemo.tplc" \
    >"$W/tplcio.log" 2>&1 &
IO_PID=$!
for _ in $(seq 100); do
    (exec 3<>"/dev/tcp/127.0.0.1/$IO_PORT") 2>/dev/null && { exec 3>&- 3<&-; break; }
    sleep 0.1
done

# serve from the scratch workdir: cwd project discovery must NOT find
# the repo's own .tplc/ (its manifest.ui would hydrate into every test)
(cd "$W" && exec "$TPLC" serve --port "$PORT" --ctl "$W/ctl.sock" --tplcc "$TPLCC" \
    --tplccd "" --tplc-io "127.0.0.1:$IO_PORT" $LIBDIRS \
    >"$W/serve.log" 2>&1) &
SRV_PID=$!
for _ in $(seq 100); do
    curl -sf -m 1 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
    sleep 0.1
done
echo "live-stack: tplc serve :$PORT → $W/ctl.sock (/ws), /tether-io → tplc-io :$IO_PORT (workdir $W)" >&2
wait "$SRV_PID"
