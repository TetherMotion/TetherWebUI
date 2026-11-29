/**
 * <tether-plc-ide> — the PLC IDE surface for the TetherPLC tab.
 *
 * Owns the project document (fbd.v1 + ST sources) via src/plc/store.
 * Sub-views: explorer tree, ST source editor (CodeMirror 6 with
 * completion, lint, signature help, go-to-def/usages/rename), FBD and
 * LD network inspectors, task table, watch (live plc.* catalog values),
 * deploy/debug via `tplc serve`'s /ws backend (compile/catalog meta-ops,
 * binary ctl frames for deploy, shadow runs, breakpoints, forces,
 * retain, traces, alarms, historians).
 */
import { IdeDeployCtl } from './ide/deploy-ctl';

export type { Activity, BusArtifact, DockTab, Pane, PlcStatePayload } from './ide/types';
export { SECTIONS } from './ide/config';

export class TetherPlcIde extends IdeDeployCtl {}

customElements.define('tether-plc-ide', TetherPlcIde);
