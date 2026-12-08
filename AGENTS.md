# AGENTS.md — TetherWebUI

Lit/TypeScript operator dashboard for machines speaking the Tether IO
protocol (schema V6). Entry point is `src/boards.ts` → `src/shell/app.ts`
(`tether-shell` chrome + `DataHub`); the old `src/main.ts` monolith was
removed — `src/views/*` modules remain live (imported by `src/tiles/*`
and `src/data/hub.ts`).

## Build & test

```bash
npm ci
npm run build        # tsc --noEmit && vite build → dist/
npm test             # vitest unit tests (jsdom)
npm run test:e2e     # playwright — see below
npm run format:check
```

Playwright (`playwright.config.ts`) auto-starts servers; it needs the
Tether repo as a sibling checkout:

- `web_dashboard_example` (`WEB_DASHBOARD_EXAMPLE`, default
  `../../Tether/build/bin/web_dashboard_example`) on :8099.
- PLC specs additionally need TetherPLC (`TPLC`, `TPLCC`,
  `TPLC_HOST`, `TPLC_IMAGE`, `TPLC_LIBDIRS`).
- `e2e/servo.spec.ts` needs the **servo-enabled** example —
  `SERVO_EXAMPLE` (default `../../Tether/build-servo/bin/web_dashboard_example`,
  built with `TETHER_BUILD_SERVO`, on :8100). Self-skips when absent.

## Servo Magician

`src/servo/` — the servo testbench activity (Setup, Geometry, Tests, Run,
Analysis, Compare, Tune sections). Wire codec in `servo-state.ts` mirrors
the C++ TaggedWire by hand; `trajectory.ts` mirrors
`livetune/AnalyticTrajectories`. Server side lives in the Tether repo
(`tether_servo`, `machine.servo.*`, `docs/IOProtocolServoTest.md`,
`docs/ServoMagician.md`). e2e: `npx playwright test e2e/servo.spec.ts`.

## Gotchas

- `dist/` is what the example server serves — `npm run build` before
  e2e reruns or the browser tests stale assets.
- Shared-server e2e state leaks between tests (axis config, runs) —
  tests must set up the state they need rather than assume defaults.
- `noUncheckedIndexedAccess` is on — index access needs guards/asserts.
- boards.css is not fully prettier-clean repo-wide; format only the
  hunks you touch to avoid churn.
