# TetherWebUI

Browser-based operator dashboard for machines exposing the **Tether IO
protocol** (schema V6). Connects to a Tether machine server — such as the
`web_dashboard_example` binary in the
[Tether](https://github.com/TetherMotion/Tether) repository — over a binary
WebSocket protocol and provides:

- Live signal/catalog browsing and structured value inspection
- Machine control surfaces (motion axes, CiA 402 drives, jog, commands)
- Servo Magician: servo testbench — axis setup/scaling, geometry editor,
  test catalog + preset sequences, live VolcanoPlot run monitoring with
  stall detection, run history/analysis/compare, and display-only tune
  reports (`machine.servo.*`)
- Commissioning: config baseline/stage/validate/commit, diff, recipes
- Diagnostics: alarms, event journal, supervisor state, datalog capture
- Declarative application panels (`machine.app.profile`, keyed-BLAKE3
  verified server-side)

This repository was split out of the Tether repository
(`web/tether-io-dashboard`). The server side — `MachineService`,
`TetherIOWebSocketController`, and the `web_dashboard_example` host — remains
in the Tether repository and serves this app's `dist/` output as static
assets.

## Tech stack

Vite + TypeScript (no framework), Vitest for unit tests, Playwright for e2e.
The only runtime dependency is `@noble/hashes` (BLAKE3 schema digests and
profile fingerprints).

## Getting started

```bash
npm ci
npm run dev        # Vite dev server (expects a Tether IO WebSocket endpoint)
```

## Build

```bash
npm run build      # tsc --noEmit && vite build → dist/
```

Serve `dist/` with any static file server, or point the Tether
`web_dashboard_example` at it:

```bash
# in the Tether repo
cmake --build build --target web_dashboard_example -j8
./build/bin/web_dashboard_example --web-root /path/to/TetherWebUI/dist --port 8080
```

See `docs/WebInterfaceDeployment.md` in the Tether repository for production
deployment, authentication (`--auth-file` bearer tokens), TLS termination,
and rollback guidance.

## Tests

```bash
npm test           # Vitest unit tests (jsdom)
npm run test:e2e   # Playwright e2e (needs the Tether repo checked out as a
                   # sibling directory with web_dashboard_example built, or
                   # set TETHER_E2E_URL=ws://host:port/tether-io)
npm run format:check
```

The `e2e/plc-ide.spec.ts` suite additionally drives the TetherPLC IDE
against a real `tplc-ctl-proxy` + `tplcc` (compile, /blocks catalog,
/libsrc, device wizard, curve editor). It needs the TetherPLC repo as a
sibling with `build/tplc-ctl-proxy` and `compiler/target/debug/tplcc`
built; override with `TPLC_PROXY`, `TPLCC`, `TPLC_LIBDIRS`,
`WEB_DASHBOARD_EXAMPLE`. Browsers install via
`npx playwright install chromium` (or `PW_CHANNEL=chrome` for system
Chrome).

`e2e/plc-live.spec.ts` goes further: `e2e/live-stack.sh` boots a real
`tether-plc` runtime (shm process image + pre-deployed package + ctl
socket) behind a second proxy on :8090, and the spec drives actual
scan-loop state — program stop/start, task suspend/step/resume, and a
browser `build & deploy` that ends with the new package RUNNING. It
needs `build/tether-plc` and `build/tplc-image` as well (override with
`TPLC_HOST`, `TPLC_IMAGE`, `TPLC_ROOT`, `LIVE_PORT`).

`e2e/servo.spec.ts` exercises the Servo Magician activity end-to-end
against `web_dashboard_example` built with the servo testbench (the
`build-servo` tree / `TETHER_BUILD_SERVO`). Playwright boots it on :8100
via `playwright.config.ts` (`--axes 3 --servo-data-dir /tmp/tether-servo-e2e`);
override the binary with `SERVO_EXAMPLE`. The spec self-skips when the
servo-enabled build is absent.

### Cross-language schema digest vectors

`test-fixtures/schema-digest-vectors.json` is a contract shared with the Tether
C++ test suite (`tests/io/test_io_schema.cpp`). Both sides independently
reconstruct the listed schema graphs and must produce the same BLAKE3 digests
of the canonical descriptor. **Do not edit digests by hand** — recompute with
the TypeScript builder and confirm the C++ test still passes.

## HMI scene widgets (web ⇄ native parity)

The `tile-hmi-*` widgets (gauge, bargraph, digital, lamp stack, alarm
board) render a shared **scene IR** — a JSON document of `rect`/`line`/
`path`/`text` ops in `src/hmi/scene.ts`. Two backends consume the
identical document, so views match by construction:

- **web** — `sceneToSvg()` → inline SVG (Lit tiles in `src/tiles/hmiw.ts`)
- **native Vulkan** — `apps/hmi_vulkan.cpp` in the
  [TetherHMI](https://github.com/TetherMotion/tether_hmi) repo parses
  the same JSON and rasterizes with Vulkan + glyb (the VolcanoPlot glyph
  engine: FreeType rasterization, HarfBuzz shaping). Check it out as a
  sibling (`../TetherHMI`) and `cmake --build build -j8` there.

`src/hmi/parity.test.ts` rasterizes every widget through both backends
(resvg vs `hmi_vulkan` under lavapipe) and diffs the pixels. It finds
the binary via `HMI_VULKAN_BIN` or the `../TetherHMI/build/bin/
hmi_vulkan` default and skips when absent.

`src/hmi/font-atlas.ts` is generated by TetherHMI's `hmi_font_metrics`
(`./build/bin/hmi_font_metrics ../TetherWebUI/src/hmi/font-atlas.ts`) —
regenerate it there, not here.

**WYSIWYG screen designer** — **HMI** is a first-class shell activity
(rail button) and the same workspace is embedded in **Configure →
Screens**. It authors `hmi.screen.v1` documents
(`src/hmi/screen.ts`) on a fixed design surface with absolute widget
positions. The editor has a grouped
palette (display / data / control), drag + 8-handle resize with grid
snap and edge guides, marquee/shift multi-select, align/distribute,
z-order, copy/paste/duplicate, keyboard nudge, undo/redo, zoom/grid,
and an inspector with a searchable signal picker, live value and
writability/stale-binding badges. Control widgets (button/toggle/
numeric/selector/nav) write through the audited `setParameter` path;
**Preview** operates the screen in place. **From catalog** generates
an editable screen from the live `plc.*` catalog; **export/import**
round-trip the JSON.

Screens are project data: `PlcProject.screens` + `activeScreen` live in
`manifest.ui` (`.tplc/project.json`), so they travel with git and the
compiled package's `SourceManifest` provenance section. The legacy
`localStorage` copy is migrated on first load. The `HMI screen` board
tile (`tile-hmi-screen`) is the runtime viewer; the `HMI screen` board
template gives a full-surface operator view with navigation.

**Auto boards** — `src/hmi/autoscreen.ts` ports the catalog→screen rules
from `TetherHMI/src/HmiAuto.cpp`: `plc.<prog>.<inst>.<member>`
entries are grouped into profile panels, loop clusters (PV/SP/OUT),
lamp stacks and digital readouts, plus an alarm board. The "Auto (PLC)"
card in the new-board picker generates a fully bound board from the
live catalog — no manual wiring.

**Remote native HMI** — `hmi_remote` (TetherHMI repo) connects to any
Tether IO endpoint over TCP (`SlipFramedTransport` + `TetherIOClient`),
enumerates the catalog, runs the same auto-screen rules, polls values
and renders live frames through the Vulkan backend. It accepts both
the auto spec and authored `hmi.screen.v1` documents (absolute layout;
control widgets render as readouts):

```bash
hmi_remote --host 127.0.0.1 --port 43770 --auto --frames 0 --period 500
# --screen main.hmi.json   authored screen JSON instead of --auto
# --window --winsize 1280x720   live SDL2 swapchain window
# --out PREFIX             PPM frame prefix (headless/lavapipe render)
```

`tplc-io` serves `plc.*` entries for any deployed TetherPLC package, so
the same authored screen definitions work for the browser UI and a
Vulkan display with zero configuration.

## Protocol

The wire protocol (binary framing, V6 schema negotiation, catalog, function
invocation, authority leases) is implemented in `src/protocol`,
`src/schema-v6`, and `src/client.ts`; the server counterpart lives in
`include/tether/io/` and `src/io/` of the Tether repository.

## License

Dual-licensed under **Apache-2.0 OR MPL-2.0** — see [LICENSE.md](LICENSE.md).
