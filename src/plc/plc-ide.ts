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
import { AutoBuildCtl } from './ide/auto-build';
import { DeployCtl } from './ide/deploy-ctl';
import { IdeShellState } from './ide/shell-state';
import { RetainOdCtl } from './ide/retain-od';
import { IoMapCtl } from './ide/iomap';
import { WatchCtl } from './ide/watch';
import { DebugCtl } from './ide/debug';
import { HaCtl } from './ide/ha';
import { TargetCtl } from './ide/target-discovery';
import { IfaceVarsCtl } from './ide/iface-vars';
import { EventsCtl } from './ide/events-core';
import { NetTasksCtl } from './ide/networks-tasks';
import { PersistCtl } from './ide/persistence';
import { InputSimCtl } from './ide/input-sim';
import { DevicesInsertCtl } from './ide/devices-insert';
import { AlarmsEventsCtl } from './ide/alarms-events';
import { EditorsDocsCtl } from './ide/editors-documents';
import { BusMgmtCtl } from './ide/bus-management';
import { ProjectPaneCtl } from './ide/project-pane';
import { ExplorerCtl } from './ide/explorer';
import { StNavCtl } from './ide/stnav';
import { ShellRenderCtl } from './ide/shell-render';
import { ConfigureRunCtl } from './ide/configure-run';
import { ScreensCtl } from './ide/screens';

export type { Activity, BusArtifact, DockTab, Pane, PlcStatePayload } from './ide/types';
export { SECTIONS } from './ide/config';

export class TetherPlcIde extends IdeShellState {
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
  readonly netTasksCtl = new NetTasksCtl(this);
  readonly persistCtl = new PersistCtl(this);
  readonly inputSimCtl = new InputSimCtl(this);
  readonly devicesInsertCtl = new DevicesInsertCtl(this);
  readonly alarmsEventsCtl = new AlarmsEventsCtl(this);
  readonly editorsDocsCtl = new EditorsDocsCtl(this);
  readonly busMgmtCtl = new BusMgmtCtl(this);
  readonly projectCtl = new ProjectPaneCtl(this);
  readonly explorerCtl = new ExplorerCtl(this);
  readonly stnavCtl = new StNavCtl(this);
  readonly shellRenderCtl = new ShellRenderCtl(this);
  readonly configureCtl = new ConfigureRunCtl(this);
  readonly screensCtl = new ScreensCtl(this);
  readonly autoBuildCtl = new AutoBuildCtl(this);
  readonly deployCtl = new DeployCtl(this);
}

customElements.define('tether-plc-ide', TetherPlcIde);
