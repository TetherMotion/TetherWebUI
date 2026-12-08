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
import { RetainOdCtl } from './ide/retain-od';
import { IoMapCtl } from './ide/iomap';
import { WatchCtl } from './ide/watch';
import { DebugCtl } from './ide/debug';
import { HaCtl } from './ide/ha';
import { TargetCtl } from './ide/target-discovery';
import { IfaceVarsCtl } from './ide/iface-vars';
import { EventsCtl } from './ide/events-core';

export type { Activity, BusArtifact, DockTab, Pane, PlcStatePayload } from './ide/types';
export { SECTIONS } from './ide/config';

export class TetherPlcIde extends IdeDeployCtl {
  /* feature controllers — each owns one IDE feature's actions and
     render fragments against this host element. */
  readonly retainOd = new RetainOdCtl(this);
  readonly ioMapCtl = new IoMapCtl(this);
  readonly watchCtl = new WatchCtl(this);
  readonly debugCtl = new DebugCtl(this);
  readonly haCtl = new HaCtl(this);
  readonly targetCtl = new TargetCtl(this);
  readonly ifaceVarsCtl = new IfaceVarsCtl(this);
  readonly eventsCtl = new EventsCtl(this);
}

customElements.define('tether-plc-ide', TetherPlcIde);
