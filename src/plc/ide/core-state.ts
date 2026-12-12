/** composition layer: reactive state, constructor and lit property contract. */
import { DataHub } from '../../data/hub';
import {
  DbgBreak,
  DbgForce,
  DbgState,
  DbgStateDiff,
  DbgSym,
  DbgTraceFrame,
  DbgTraceStatus,
  DbgWatchEntry,
  EvlogInfo,
  EvlogRecord,
  EvlogStats,
  HistChannel,
  MqttConn,
  MqttJournalEntry,
  OdEntry,
  PlcCtl,
  ProgStatus,
  RetainStatus,
  RtStatus,
  ShadowDiff,
  ShadowStatus,
} from '../ctl';
import { CompileDiag } from '../build';
import {
  type DeployMap,
  type DeployMapBinding,
  type DeployMapChannel,
  type MapViolation,
} from '../deploymap';
import type { Usage } from '../stnav';
import { HA_BROKER_DEFAULT, type HaBroker, type HaEntity, type HaInstanceConfig } from '../ha';
import { Block, Pou } from '../model';
import { hex, type ScalarCodec } from '../typedval';
import { loadProject, PlcProject } from '../store';
import * as pa from '../projectapi';
import { catalogGroups, type CatalogLib } from '../catalog';
import { CurveProfile } from '../curve';
import { TuneCfg } from '../tune';
import type {
  Activity,
  Pane,
  EditorTab,
  DockTab,
  BusArtifact,
  BusDraft,
  HaSubtab,
  HaProbeState,
  HaApiProbeState,
} from './types';
import { sparkline } from './utils';
import { loadHaBroker, haTokenKey, loadHaInstances } from './ha-state';
import type { RetainOdCtl } from './retain-od';
import type { IoMapCtl } from './iomap';
import type { WatchCtl } from './watch';
import type { DebugCtl } from './debug';
import type { HaCtl } from './ha';
import type { TargetCtl } from './target-discovery';
import type { IfaceVarsCtl } from './iface-vars';
import type { EventsCtl } from './events-core';
import type { NetTasksCtl } from './networks-tasks';
import type { PersistCtl } from './persistence';
import type { InputSimCtl } from './input-sim';
import type { DevicesInsertCtl } from './devices-insert';
import type { AlarmsEventsCtl } from './alarms-events';
import type { EditorsDocsCtl } from './editors-documents';
import type { BusMgmtCtl } from './bus-management';
import type { ProjectPaneCtl } from './project-pane';
import type { ExplorerCtl } from './explorer';
import type { StNavCtl } from './stnav';
import type { ShellRenderCtl } from './shell-render';
import type { ConfigureRunCtl } from './configure-run';
import type { ScreensCtl } from './screens';
import type { AutoBuildCtl } from './auto-build';
import type { DeployCtl } from './deploy-ctl';
import type { RemoteStatus } from '../remote';
import { LitElement } from 'lit';

export abstract class IdeCoreState extends LitElement {
  declare hub?: DataHub;
  declare activity: Activity;

  static properties = {
    hub: { attribute: false },
    activity: { attribute: 'activity' },
    pane: { state: true },
    selPou: { state: true },
    selNet: { state: true },
    status: { state: true },
    ctlOk: { state: true },
    ctlErr: { state: true },
    prog: { state: true },
    rt: { state: true },
    retain: { state: true },
    shadow: { state: true },
    shadowDiffs: { state: true },
    deployFrac: { state: true },
    deployPhase: { state: true },
    deployErr: { state: true },
    remoteStatus: { state: true },
    remoteBusy: { state: true },
    diags: { state: true },
    compiling: { state: true },
    catalogLibs: { state: true },
    dbg: { state: true },
    dbgSym: { state: true },
    dbgHex: { state: true },
    forces: { state: true },
    breaks: { state: true },
    trace: { state: true },
    traceLines: { state: true },
    tplPicker: { state: true },
    historyOpen: { state: true },
    inputDlg: { state: true },
    confirmDlg: { state: true },
    shortcutsOpen: { state: true },
    haUrl: { state: true },
    haToken: { state: true },
    haEntities: { state: true },
    haScanning: { state: true },
    haErr: { state: true },
    haFilter: { state: true },
    haDomain: { state: true },
    haSel: { state: true },
    haSigSel: { state: true },
    haSignalKind: { state: true },
    haSignalName: { state: true },
    haSignalUnit: { state: true },
    haSignalDevCls: { state: true },
    haNewName: { state: true },
    haNewType: { state: true },
    haBusAdded: { state: true },
    haBroker: { state: true },
    haProbe: { state: true },
    haApiProbe: { state: true },
    haInstances: { state: true },
    haActiveId: { state: true },
    haSubtab: { state: true },
    haInstName: { state: true },
    haInputName: { state: true },
    haInputKind: { state: true },
    haInputOpts: { state: true },
    haInputTempUnit: { state: true },
    haInputAddFbd: { state: true },
    haInputBidir: { state: true },
    haOutputName: { state: true },
    haOutputKind: { state: true },
    haOutputAddFbd: { state: true },
  };

  declare pane: Pane;
  declare selPou: string;
  declare selNet: number;
  /** editor tabs — one per open document (POU, library source, globals). */
  tabs: EditorTab[] = [];
  activeTab?: string;
  inspectorOpen = localStorage.getItem('plc.inspOpen') !== '0';
  /** workbench layout: sidebar widths (px) + explorer collapse — the
      FBD canvas gets the leftover space. */
  sideW = Number(localStorage.getItem('plc.sideW')) || 230;
  inspW = Number(localStorage.getItem('plc.inspW')) || 280;
  sideCollapsed = localStorage.getItem('plc.sideCollapsed') === '1';
  /** bottom dock (Program + Debug): problems / watch / events. */
  dockTab: DockTab = 'problems';
  dockOpen = false;
  /** merged-events stream filter text. */
  evFilter = '';
  declare status: string;
  declare ctlOk?: boolean;
  declare ctlErr: string;
  declare prog?: ProgStatus;
  declare rt?: RtStatus;
  declare retain?: RetainStatus;
  declare shadow?: ShadowStatus;
  declare shadowDiffs?: ShadowDiff[];
  declare deployFrac?: number;
  /** live phase of an explicit start/restart deploy — shown in the
      runbar so the click never looks dead ('building…' etc.). */
  declare deployPhase?: string;
  /** sticky deploy/start failure — unlike ctlErr this survives
      refreshCtl and clears only on the next attempt or success. */
  declare deployErr?: string;
  /** serve-side SSH target/tunnel/probe status (remote_* meta-ops). */
  declare remoteStatus?: RemoteStatus;
  declare remoteBusy?: boolean;
  declare diags?: CompileDiag[];
  /** memoized synthetic POU decls from attached library sources. */
  libCache?: { key: string; pous: Pou[] };
  /** installed-library block catalog (/ws blocks meta-op), fetched once. */
  declare catalogLibs?: CatalogLib[];
  /** memoized palette groups for catalogLibs. */
  catGroups: ReturnType<typeof catalogGroups> = [];
  declare compiling: boolean;
  /** which operation owns `compiling` — used only for toolbar wording. */
  compileActivity?: 'check' | 'build';
  /** diagnostics came from the automatic builder — they update the
      problems list/editor lint but must not keep snapping the dock open
      while the user is typing incomplete code. */
  diagsAuto = false;
  /** persistent last-compile result — the 3 s flash() toast was too
      easy to miss; this chip stays until the next check/build */
  declare compileStatus?: { ok: boolean; errors: number; at: number; kind?: 'check' | 'build' };
  declare dbg?: DbgState;
  declare dbgSym?: DbgSym;
  declare dbgHex?: string;
  declare forces?: DbgForce[];
  declare breaks?: DbgBreak[];
  declare trace?: DbgTraceStatus;
  declare traceLines?: string[];
  /** project-template picker overlay (auto-opened on fresh projects). */
  declare tplPicker: boolean;
  /** lazily-loaded template catalog (templates/catalog.ts chunk). */
  tplCatalog?: readonly import('../templates').ProjectTemplate[];
  /** feature controllers — instantiated on TetherPlcIde, declared here
      so chain layers can reach them through `this`. */
  retainOd!: RetainOdCtl;
  ioMapCtl!: IoMapCtl;
  watchCtl!: WatchCtl;
  debugCtl!: DebugCtl;
  haCtl!: HaCtl;
  targetCtl!: TargetCtl;
  ifaceVarsCtl!: IfaceVarsCtl;
  eventsCtl!: EventsCtl;
  netTasksCtl!: NetTasksCtl;
  persistCtl!: PersistCtl;
  inputSimCtl!: InputSimCtl;
  devicesInsertCtl!: DevicesInsertCtl;
  alarmsEventsCtl!: AlarmsEventsCtl;
  editorsDocsCtl!: EditorsDocsCtl;
  busMgmtCtl!: BusMgmtCtl;
  projectCtl!: ProjectPaneCtl;
  explorerCtl!: ExplorerCtl;
  stnavCtl!: StNavCtl;
  shellRenderCtl!: ShellRenderCtl;
  configureCtl!: ConfigureRunCtl;
  screensCtl!: ScreensCtl;
  autoBuildCtl!: AutoBuildCtl;
  deployCtl!: DeployCtl;
  declare historyOpen: boolean;
  /** modal single-line input — replaces window.prompt so renames stay
      inside the IDE's visual language (and are testable). */
  declare inputDlg?: { title: string; value: string; hint?: string };
  protected inputDlgResolve?: (v: string | null) => void;
  protected _inputDlgFocused = false;
  protected _confirmDlgFocused = false;
  /** keyboard-shortcut cheat sheet overlay. */
  declare shortcutsOpen: boolean;
  /** modal confirm — replaces the native confirm() for destructive ops. */
  declare confirmDlg?: {
    title: string;
    body: string;
    okLabel: string;
    skipKey?: string;
    skipChecked?: boolean;
  };
  protected confirmDlgResolve?: (v: boolean) => void;
  /** session-scoped "don't ask again" skips, keyed by skipKey */
  protected confirmSkips = new Set<string>();
  traceFrames: DbgTraceFrame[] = [];
  traceFrameLen = 0;
  declare watches?: DbgWatchEntry[];
  declare journal?: string[];
  declare odEntries?: OdEntry[];
  declare odVals?: Record<string, string>;
  declare odTypes?: Record<string, number>;
  declare ioMap?: DeployMap;
  declare odRaw?: Record<string, Uint8Array>;
  /** generated deploy-map draft (io-map card). */
  declare genMap?: { text: string; warnings: string[] };
  /** editable deploy-map text in the io-map card. */
  declare mapEdit?: string;
  /** client-side validation of mapEdit. */
  declare mapViolations?: MapViolation[];
  /** graphical channel/binding editor state (parsed from mapEdit draft) */
  declare mapRows?: {
    inSize?: number;
    outSize?: number;
    channels: DeployMapChannel[];
    bindings: DeployMapBinding[];
  };
  /** find-usages panel shown under the ST editor */
  declare usagesPanel?: { name: string; list: Usage[] };
  /** attached library source open in the ST pane (no fbd POU) */
  declare selLib?: string;
  /** Home Assistant discovery (Devices pane) — REST URL + token,
      normalized entities, and the MQTT broker used by the generated
      blocks. URL/broker persist; the token stays in this tab. */
  declare haUrl: string;
  declare haToken: string;
  declare haEntities?: HaEntity[];
  declare haScanning: boolean;
  declare haErr: string;
  declare haFilter: string;
  declare haDomain: string;
  declare haSel: Set<string>;
  declare haSigSel: Set<string>;
  declare haSignalKind: number;
  declare haSignalName: string;
  declare haSignalUnit: string;
  declare haSignalDevCls: string;
  /** "create signal" row — a new POU variable, exposed immediately. */
  declare haNewName: string;
  declare haNewType: string;
  /** true once the user added a Home Assistant discovery bus (legacy
      mirror of haInstances.length for the Devices document). */
  declare haBusAdded: boolean;
  declare haBroker: HaBroker;
  /** last mqtt_probe result for the active instance's broker. */
  declare haProbe: HaProbeState;
  haProbeTimer?: number;
  haProbeSeq = 0;
  /** last ha_probe result for the active instance's REST API. */
  declare haApiProbe: HaApiProbeState;
  haApiProbeTimer?: number;
  haApiProbeSeq = 0;
  /** named HA instances; the scalar haUrl/haBroker/scan fields above
      are the active instance's working copy. */
  declare haInstances: HaInstanceConfig[];
  declare haActiveId: string;
  declare haSubtab: HaSubtab;
  declare haInstName: string;
  declare haInputName: string;
  declare haInputKind: number;
  declare haInputOpts: string;
  declare haInputTempUnit: string;
  declare haInputAddFbd: boolean;
  declare haInputBidir: boolean;
  declare haOutputName: string;
  declare haOutputKind: number;
  declare haOutputAddFbd: boolean;
  /** per-instance scan/selection snapshots while switching instance tabs. */
  haSnapshots = new Map<
    string,
    {
      token: string;
      entities?: HaEntity[];
      scanning: boolean;
      err: string;
      filter: string;
      domain: string;
      sel: Set<string>;
      sigSel: Set<string>;
    }
  >();

  ctl = new PlcCtl();
  dbgSymName = '';
  dbgSymShadow = false;
  dbgWriteHex = '';
  dbgMaskHex = '';
  dbgCodec = ''; // ScalarCodec.label for the resolved sym
  dbgTypedVal = ''; // typed text input alongside hex
  dbgTypedDirty = false; // user edited typed field → it wins over hex
  dbgRawVal = ''; // decoded typed display of last read
  brkTask = '0';
  brkCmp = '4';
  brkVal = '';
  brkExpr = '';
  brkKind = '0';
  /* client-side force expiry — the ctl ABI has no TTL, so the IDE
     records when IT set each force and auto-clears on refresh */
  forceExpiry = new Map<number, number>();
  dbgForceTtl = '0'; // minutes; '0' = until force-clear
  traceChs: { name: string; off: bigint; len: number }[] = [];
  watchExprInput = '';
  watchCatFilter = '';
  /** runtime handles of armed source breakpoints, keyed `pou:line` —
      session state reconciled against DBG_BREAK_LIST by expr text */
  bpHandles = new Map<string, number>();
  bpLinesMemo = new Map<string, { sig: string; lines: Map<number, boolean> }>();
  /** watch expressions live in the project document — they persist
      across reloads and ride along into manifest.ui. */
  get watchExprs(): string[] {
    if (!this.project.watchExprs) this.project.watchExprs = [];
    return this.project.watchExprs;
  }

  /** sparkline sample history keyed by expression text — immune to
      reorder/remove index drift and project switches. */
  exprHistories = new Map<string, number[]>();
  traceNoFreeze = false;
  watchChs: { name: string; off: bigint; len: number }[] = [];
  watchVals = new Map<number, string[]>();
  /* alarms pane: event journal + historian trend state */
  alarms?: EvlogInfo[];
  alarmStats?: EvlogStats;
  alarmHist?: EvlogRecord[];
  histChans?: HistChannel[];
  /* events pane: MQTT broker connections + receive journals */
  mqttConns?: MqttConn[];
  mqttJournals = new Map<number, { total: number; entries: MqttJournalEntry[] }>();
  mqttTimer?: number;
  histNamesInput = '';
  trendCh = 0;
  trendCodecLabel?: string;
  trendSamples: number[] = [];
  trendLastSeq = 0n;
  trendTimer?: number;
  imageTimer?: number;
  /** universal live-state poll (prog/rt/forces/dbg) while Debug is open. */
  liveTimer?: number;
  /** live %I/%Q image bytes for the I/O Image section. */
  imgIn?: Uint8Array;
  imgOut?: Uint8Array;
  /** live image region sizes from IMAGE_STATS (deploy-map sized). */
  imgInSize?: number;
  imgOutSize?: number;
  /** Discovery: GET /bus artifacts — root fields are the default bus
      (.topology/.fleet/.bus in simdir); `buses` holds one entry per
      named bus (<simdir>/<name>/ artifacts + pump status). */
  busData?: {
    simdir: string;
    topology?: string;
    fleet?: string;
    bus?: string;
    buses?: BusArtifact[];
  };
  busDataLoading = false;
  /** Per-bus scan/link drafts — key '' is the default (root) bus,
      '*' the "add bus" form. Named buses key by bus name. */
  busDrafts = new Map<string, BusDraft>();
  /** name typed into the "add bus" form. */
  busNewName = '';
  /** iface_list result — host NICs for the raw-NIC select (host-wide,
      shared by every bus's link editor). */
  busIfaces?: { name: string; kind: string; state: string; mac: string; mtu: string }[];
  busIfaceAuto = '';
  busIfacesFetched = false;
  /** why the NIC select fell back to manual entry (iface_list failed). */
  busIfaceErr = '';
  /** iface_list `raw_capable` — false ⇒ AF_PACKET would EPERM (no
      CAP_NET_RAW), so raw-NIC scans can't work on this host. null =
      backend didn't report (older tplc). */
  busRawCapable: boolean | null = null;
  /** recent UDP peers — filled after each successful scan request. */
  busPeerRecent: string[] = [];
  /** Devices doc — target POU for insertions ('' → auto: last-open POU,
      else first program). */
  devTargetPou = sessionStorage.getItem('plc.devTarget') ?? '';
  /** Debug → Simulate: steps text + last run output. */
  simSteps = [
    '# step file — comments start with #',
    '# step <n> time=<ns|us|ms|s> [in <byte>=<hex>] [expect <byte>=<hex>]',
    '# each step is one scan at that sim time; in patches %I bytes,',
    '# expect checks %Q bytes after the scan.',
    '# example: input byte 0 = 01 at 10ms, output 0 must be 01 by 100ms:',
    'step 1  time=10ms  in 0=01',
    'step 2  time=100ms expect 0=01',
    '',
  ].join('\n');
  simBusy = false;
  simOut = '';
  stateDiff: DbgStateDiff | undefined;
  odWriteHex: Record<string, string> = {};
  evOff?: () => void;
  evTimer?: number;
  wsOff?: () => void;

  project: PlcProject = loadProject();
  /* backend project persistence: remote doc wins once per session
     (unless the user already edited locally); localStorage is the
     offline fallback. */
  remoteLoaded = false;
  localDirty = false;
  /* project pane state */
  projInfo?: pa.ProjectInfo;
  projFiles: pa.ProjectFile[] = [];
  projRecent: string[] = [];
  projOpenPath = '';
  /** Block-scoped curve editor dialog (opened from the FBD canvas). */
  curveDlg?: { pou: Pou; netIndex: number; blockId: number; prof: CurveProfile };
  /** Block-scoped tune editor dialog (opened from the FBD canvas). */
  tuneDlg?: { pou: Pou; netIndex: number; blockId: number; cfg: TuneCfg };

  /** project/workspace picker overlay (opened from the shell navbar). */
  projPickerOpen = false;
  projPickerPath = '';
  projPickerName = '';
  gitEntries: pa.GitStatusEntry[] = [];
  gitCommits: pa.GitCommit[] = [];
  gitBranch = '';
  gitMsg = '';
  gitDiffText?: string | null;
  projBusy = false;
  unsubs: (() => void)[] = [];
  bindingRelease?: () => void;

  constructor() {
    super();
    this.activity = 'program';
    this.pane = 'explorer';
    /* restore the selection a persisted project implies — otherwise a
       reload lands on an empty detail pane until a POU is re-clicked */
    this.selPou = this.project.fbd.pous[0]?.id ?? '';
    this.selNet = 0;
    this.status = '';
    this.ctlErr = '';
    this.haInstances = loadHaInstances();
    const savedHaActive = localStorage.getItem('plc.ha.active') ?? '';
    this.haActiveId =
      this.haInstances.find((i) => i.id === savedHaActive)?.id ?? this.haInstances[0]?.id ?? '';
    const ha0 = this.haInstances.find((i) => i.id === this.haActiveId) ?? this.haInstances[0];
    /* one-time legacy-token migration: after copying it onto the
       default instance, the global key is retired so tokens cannot leak
       across named instances. */
    const legacyHaToken = sessionStorage.getItem('plc.ha.token');
    const defaultHa = this.haInstances.find((i) => i.id === 'default');
    if (legacyHaToken && defaultHa && !sessionStorage.getItem(haTokenKey(defaultHa.id)))
      sessionStorage.setItem(haTokenKey(defaultHa.id), legacyHaToken);
    if (legacyHaToken) sessionStorage.removeItem('plc.ha.token');
    this.haUrl = ha0?.url ?? HA_BROKER_DEFAULT.haUrl;
    this.haToken = ha0 ? (sessionStorage.getItem(haTokenKey(ha0.id)) ?? '') : '';
    this.haScanning = false;
    this.haErr = '';
    this.haFilter = '';
    this.haDomain = '';
    this.haSel = new Set();
    this.haSigSel = new Set();
    this.haSignalKind = -1; // auto: infer from the variable type
    this.haSignalName = '';
    this.haSignalUnit = '';
    this.haSignalDevCls = '';
    this.haNewName = '';
    this.haNewType = 'LREAL';
    this.haBusAdded = this.haInstances.length > 0;
    this.haBroker = ha0 ? { ...ha0.broker } : loadHaBroker();
    this.haProbe = { state: 'idle' };
    this.haApiProbe = { state: 'idle' };
    this.haSubtab = 'inputs';
    this.haInstName = '';
    this.haInputName = '';
    this.haInputKind = 2; // switch — the canonical HA-controlled PLC input
    this.haInputOpts = '';
    this.haInputTempUnit = '';
    this.haInputAddFbd = true;
    this.haInputBidir = false;
    this.haOutputName = '';
    this.haOutputKind = 0; // sensor
    this.haOutputAddFbd = true;
  }
}
