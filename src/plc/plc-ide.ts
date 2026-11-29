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
import { html, LitElement, nothing, TemplateResult } from 'lit';
import { DataHub } from '../data/hub';
import { showContextMenu } from '../ctxmenu';
import { ensureTileTag } from '../dash/loaders';
import './fbd-canvas';
import './ld-canvas';
import './st-editor';
import './tempcurve';
import './temp-tune';
import {
  CtlError,
  DBG_CMP,
  DbgBreak,
  DbgForce,
  DbgState,
  DbgStateDiff,
  DbgSym,
  DbgTraceFrame,
  DbgTraceStatus,
  DbgWatchEntry,
  EV,
  EvlogInfo,
  EvlogRecord,
  EvlogStats,
  HistChannel,
  MqttConn,
  MqttJournalEntry,
  OdEntry,
  OdValue,
  PlcCtl,
  ProgStatus,
  RetainStatus,
  RtStatus,
  ShadowDiff,
  ShadowStatus,
} from './ctl';
import {
  byteToOffset,
  compileProject,
  CompileDiag,
  diagsForFile,
  injectDeployMap,
  projectSources,
} from './build';
import {
  atCollisions,
  busSegments,
  channelSummary,
  endpointCollisions,
  endpointKey,
  generateDeployMap,
  mkDiscoveredDevice,
  mkDiscoveredDeviceEx,
  mkTerminalDevice,
  serializeDeployMap,
  parseAt,
  parseBusCatalog,
  parseBusTopology,
  parseDeployMap,
  deployMapOverlaps,
  rangesOverlap,
  projectIoBindings,
  projectIoBindingsEx,
  stIoBindings,
  typeSize,
  validateDeployMapText,
  TERMINALS,
  type BusSlave,
  type DeployMap,
  type DeployMapBinding,
  type DeployMapChannel,
  type DiscoveredDeviceSpec,
  type MapViolation,
  type ProjectBinding,
  type TerminalSpec,
} from './deploymap';
import type { StEditor, StNavEvent } from './st-editor';
import {
  declaredPous as declaredPousIn,
  findDefinition,
  instanceType,
  renameInSource,
  renameMemberAccesses,
  renamePou,
  stWorld,
  stVarSections,
} from './stnav';
import type { DefTarget, StWorld, Usage } from './stnav';
import { ENTITY_LIB_RE, type PaletteItem } from './palette';
import {
  HA_BROKER_DEFAULT,
  HA_KINDS,
  discoverHa,
  formatMqttUrl,
  haEntityParams,
  haGroup,
  haTransportGroup,
  identFrom,
  importBinding,
  kindLabel,
  mqttEndpointLabel,
  objIdFromVar,
  parseMqttUrl,
  probeMqttBroker,
  signalBinding,
  tyForKind,
  type HaBinding,
  type HaBroker,
  type HaEntity,
  type HaInstanceConfig,
  type MqttProbeResult,
} from './ha';
import { ALARM_OPS, buildAlarmPou, defaultRule, ruleStem, type AlarmRule } from './alarms';
import {
  Block,
  FbdProject,
  IfaceKind,
  IfaceVar,
  Network,
  Pou,
  Task,
  TaskTrigger,
  Wire,
  nextNodeId,
} from './model';
import { entryWritable, writeScalar } from './mon';
import {
  codecFromSchema,
  codecsForSize,
  defaultCodec,
  IEC_SCALARS,
  hex,
  odDecode,
  odEncode,
  odTypeName,
  parseHex,
  type ScalarCodec,
} from './typedval';
import { exportPlcopenXml, importPlcopenXml } from './plcopen';
import type { CatalogEntry } from '../protocol';
import {
  exportFbdJson,
  importFbdJson,
  loadProject,
  loadRemoteProject,
  PlcProject,
  plcProjectFromJson,
  remoteProjectInfo,
  saveProject,
  saveProjectRemote,
  SrcBreak,
} from './store';
import * as pa from './projectapi';
import { deleteSnapshot, diffSummary, getSnapshot, historyIndex, pushSnapshot } from './history';
import { parseStInterfaces } from './stiface';
import {
  blockSource,
  catalogGroups,
  catalogPous,
  fetchCatalog,
  fetchLibSrc,
  libStem,
  projectLibRefs,
  type CatalogLib,
} from './catalog';
import {
  applyProfileToNet,
  CurveProfile,
  defaultProfile,
  profileFromGroup,
  profileFromPou,
  profileGroupAt,
  sourceStem,
} from './curve';
import { applyTunerToNet, TuneCfg, tunerCfgFromGroup, tunerFromPou, tuneGroupAt } from './tune';
import {
  instantiateTemplate,
  PROJECT_TEMPLATES,
  TPL_PICKER_FOREVER_KEY,
  TPL_PICKER_SESSION_KEY,
  tplPickerWanted,
  type ProjectTemplate,
} from './templates';
import { icon } from '../icons';

/** Workflow activity the IDE is embedded in (shell activity bar). */
export type Activity = 'configure' | 'program' | 'debug';

/** Sections are the second (and last) navigation level inside an activity. */
export type Pane =
  // program
  | 'explorer'
  | 'st'
  | 'fbd'
  | 'curves'
  | 'devices'
  // configure
  | 'project'
  | 'target'
  | 'discovery'
  | 'homeassistant'
  | 'iomap'
  | 'tasks'
  | 'libraries'
  | 'services'
  | 'commissioning'
  // debug
  | 'run'
  | 'tasksrt'
  | 'watch'
  | 'ioimage'
  | 'events'
  | 'alarms'
  | 'diagnostics'
  | 'simulate'
  | 'explore';

/** migrate rule kinds shared with the runtime's MIGD encoding */
const DBG_DIFF_KIND = ['copy', 'xform', 'init', 'drop', 'deny', 'alias'];

const IFACE_KINDS: IfaceKind[] = [
  'var_input',
  'var_output',
  'var_in_out',
  'var',
  'var_temp',
  'var_external',
  'var_global',
];

/** Activity → its sections. Workflow order per TODO-UI-CONCEPT.md:
    Configure defines the system, Program edits it, Debug runs it. */
export const SECTIONS: Record<Activity, { id: Pane; label: string; icon: string }[]> = {
  configure: [
    { id: 'project', label: 'Project', icon: 'folder' },
    { id: 'target', label: 'Target', icon: 'crosshair' },
    { id: 'discovery', label: 'Discovery', icon: 'radar' },
    { id: 'homeassistant', label: 'Home Assistant', icon: 'waypoints' },
    { id: 'iomap', label: 'I/O Map', icon: 'waypoints' },
    { id: 'tasks', label: 'Tasks', icon: 'timer' },
    { id: 'libraries', label: 'Libraries', icon: 'book-open' },
    { id: 'services', label: 'Services', icon: 'server' },
    { id: 'commissioning', label: 'Commissioning', icon: 'clipboard-check' },
  ],
  /* Program has no sections — it renders the workbench (explorer
     sidebar + editor tabs + inspector) instead of nav+section. */
  program: [],
  debug: [
    { id: 'run', label: 'Run', icon: 'play' },
    { id: 'tasksrt', label: 'Tasks', icon: 'activity' },
    { id: 'watch', label: 'Watch', icon: 'eye' },
    { id: 'ioimage', label: 'I/O Image', icon: 'memory-stick' },
    { id: 'events', label: 'Events & Alarms', icon: 'bell' },
    { id: 'diagnostics', label: 'Diagnostics', icon: 'stethoscope' },
    { id: 'simulate', label: 'Simulate', icon: 'flask-conical' },
    { id: 'explore', label: 'Explore', icon: 'binoculars' },
  ],
};

const TEMPLATE_ICONS: Record<string, string> = {
  'temperature-cell': 'flask-conical',
  'device-terminals': 'cpu',
  'profile-loop': 'chart-line',
  'ton-debounce': 'timer',
  'motor-control': 'zap',
  'safety-circuit': 'lock',
  'ha-bridge': 'waypoints',
  'ha-entity': 'boxes',
  'mqtt-link': 'server',
  'atc-recipe': 'list-checks',
};

/** A workbench tab. `key` is the document id: pou.id for POU tabs,
    '__globals' for globals, the source stem for library tabs. */
interface EditorTab {
  key: string;
  kind: 'pou' | 'lib' | 'globals' | 'devices';
  /** pou tabs can switch editor; lib/globals/devices are fixed. */
  editor: 'fbd' | 'st' | 'curve' | 'tune' | 'lib' | 'globals' | 'devices';
}

export type DockTab = 'problems' | 'watch' | 'events';

/** One entry of GET /bus `buses` — a named EtherCAT segment with its
    own pump (tplc serve manages <simdir>/<name>/ artifacts) or an
    unmanaged dir left by an external pump. */
export interface BusArtifact {
  name: string;
  /** false = artifacts exist but no buses.json config (external pump). */
  configured?: boolean;
  kind?: string;
  peer?: string;
  port?: number;
  iface?: string;
  hz?: number;
  topology?: string | null;
  fleet?: string | null;
  bus?: string | null;
  running?: boolean;
  pid?: number;
  exit?: number;
  /** tail of the bus's pump.log when the pump died — why it failed,
      inlined so the file never has to be opened. */
  logtail?: string;
}

/** Editable link/scan state for one bus ('' = default root bus,
    '*' = the add-bus form). */
interface BusDraft {
  name: string;
  link: '' | 'udp' | 'raw';
  peer: string;
  port: number;
  iface: string;
  hz: number;
  /** 'other…' picked in the NIC select — show the free-text fallback. */
  ifaceCustom: boolean;
  scanBusy: boolean;
  log: string;
  /** draft was prefilled from the bus's saved config already. */
  primed: boolean;
}

/** Summary payload the IDE publishes as `plc-state` for the shell
    status strip — the strip's only live view into PLC land. */
export interface PlcStatePayload {
  project: string;
  /** backend workspace root (.tplc project dir), when one is open. */
  projectRoot?: string;
  runState?: 'stopped' | 'running' | 'fault';
  epoch?: number;
  version?: string;
  forces: number;
  alarms: number;
  errors: number;
  pous: { id: string; name: string; kind: string }[];
  /** active workbench tab key ('__devices', '__globals', pou.id…). */
  tab?: string;
}

/** sections that mount board tiles (the old rail overlay tools,
    re-homed into Configure/Debug). */
const SECTION_TILES: Partial<Record<Pane, string[]>> = {
  commissioning: [
    'tile-sdo-inspector',
    'tile-config-txn',
    'tile-capture',
    'tile-baseline',
    'tile-checklist',
  ],
  diagnostics: [
    'tile-machine-state',
    'tile-diag-bus',
    'tile-diag-chain',
    'tile-diag-topology',
    'tile-diag-cyclic',
    'tile-supervisor',
    'tile-pdo-map',
  ],
  explore: ['tile-catalog'],
};

/** sections that refresh the ctl plane when opened. */
const CTL_REFRESH_PANES = new Set<Pane>([
  'run',
  'target',
  'events',
  'services',
  'iomap',
  'tasksrt',
]);

/** codec for a resolved symbol — prefer the user-picked label when it
    fits the symbol's byte size, else the size-based default. */
function codecForSym(s: DbgSym, preferred?: string): ScalarCodec {
  const opts = codecsForSize(s.size);
  if (preferred) {
    const hit = opts.find((o) => o.label === preferred);
    if (hit) return hit;
  }
  return defaultCodec(s.size);
}

function safeDecode(c: ScalarCodec, b: Uint8Array): string {
  try {
    return c.decode(b);
  } catch {
    return '—';
  }
}

/** duration in ns → compact unit (exec-time stats live in the
    ns..low-ms range; HH:MM:SS formatting would be noise here). */
function fmtDur(ns: bigint): string {
  const n = Number(ns);
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)} ms`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} µs`;
  return `${n} ns`;
}

/** inline SVG sparkline for a numeric history sample. */
function sparkline(samples: number[], w = 90, h = 22): TemplateResult {
  if (samples.length < 2) return html`<span class="plc-dim">·</span>`;
  let lo = Infinity,
    hi = -Infinity;
  for (const v of samples) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  const pts = samples
    .map((v, i) => {
      const x = (i / (samples.length - 1)) * (w - 2) + 1;
      const y = h - 2 - ((v - lo) / (hi - lo)) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return html`<svg class="plc-spark" width=${w} height=${h}>
    <polyline points=${pts} fill="none" stroke="var(--accent, #6cf)" stroke-width="1" />
  </svg>`;
}

/** safe arithmetic evaluator for watch expressions: numbers, plc.*
    identifiers, + - * / % ( ) and unary minus. No eval(). */
function evalWatchExpr(
  expr: string,
  lookup: (name: string) => number | undefined,
): number | undefined {
  const tokens = expr.match(/(?:plc\.[A-Za-z0-9_.]+|[A-Za-z_][A-Za-z0-9_.]*|\d+\.?\d*|[-+*/%()])/g);
  if (!tokens || tokens.join('').replace(/\s+/g, '') !== expr.replace(/\s+/g, '')) return undefined;
  let pos = 0;
  const peek = () => tokens[pos];
  const eat = () => tokens[pos++];
  function parseExpr(): number | undefined {
    let v = parseTerm();
    if (v === undefined) return undefined;
    while (peek() === '+' || peek() === '-') {
      const op = eat();
      const r = parseTerm();
      if (r === undefined) return undefined;
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  function parseTerm(): number | undefined {
    let v = parseFactor();
    if (v === undefined) return undefined;
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = eat();
      const r = parseFactor();
      if (r === undefined) return undefined;
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  }
  function parseFactor(): number | undefined {
    const t = peek();
    if (t === undefined) return undefined;
    if (t === '-') {
      eat();
      const v = parseFactor();
      return v === undefined ? undefined : -v;
    }
    if (t === '+') {
      eat();
      return parseFactor();
    }
    if (t === '(') {
      eat();
      const v = parseExpr();
      if (eat() !== ')') return undefined;
      return v;
    }
    if (/^\d/.test(t)) {
      eat();
      return parseFloat(t);
    }
    if (/^[A-Za-z_]/.test(t)) {
      eat();
      /* strip a leading "plc." the lexer may have split oddly — names
         already include dots via the identifier pattern */
      const name = t.startsWith('plc.') ? t : `plc.${t}`;
      const v = lookup(name) ?? lookup(t);
      return typeof v === 'number' ? v : undefined;
    }
    return undefined;
  }
  const r = parseExpr();
  return pos === tokens.length ? r : undefined;
}

type HaSubtab = 'inputs' | 'outputs' | 'connection';

/** live MQTT broker probe state (mqtt_probe meta-op). */
type HaProbeState =
  | { state: 'idle' }
  | { state: 'testing' }
  | { state: 'ok'; detail: string; transport: string; ms: number }
  | { state: 'fail'; detail: string };

function cleanHaBroker(saved?: Partial<HaBroker>): HaBroker {
  const merged = { ...HA_BROKER_DEFAULT, ...(saved ?? {}) };
  if (typeof saved?.url !== 'string') merged.url = formatMqttUrl(merged);
  /* access tokens are session state, never part of persisted instance
     configuration */
  merged.haToken = '';
  return merged;
}

function loadHaBroker(): HaBroker {
  try {
    const raw = localStorage.getItem('plc.ha.broker');
    if (raw) return cleanHaBroker(JSON.parse(raw) as Partial<HaBroker>);
  } catch {
    /* corrupt prefs — fall back to defaults */
  }
  return { ...HA_BROKER_DEFAULT };
}

function haTokenKey(id: string): string {
  return `plc.ha.token.${id}`;
}

function cleanHaInstance(x: unknown, idx: number): HaInstanceConfig | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const u = x as Partial<HaInstanceConfig>;
  const id = typeof u.id === 'string' && u.id.trim() ? u.id.trim() : `ha${idx + 1}`;
  const name =
    typeof u.name === 'string' && u.name.trim() ? u.name.trim() : `Home Assistant ${idx + 1}`;
  const url = typeof u.url === 'string' && u.url.trim() ? u.url.trim() : HA_BROKER_DEFAULT.haUrl;
  return { id, name, url, broker: cleanHaBroker(u.broker) };
}

function loadHaInstances(): HaInstanceConfig[] {
  try {
    const raw = localStorage.getItem('plc.ha.instances');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const out = parsed.map(cleanHaInstance).filter((x): x is HaInstanceConfig => !!x);
        const seen = new Set<string>();
        for (const inst of out) {
          while (seen.has(inst.id)) inst.id = `${inst.id}x`;
          seen.add(inst.id);
        }
        if (out.length) return out;
      }
    }
  } catch {
    /* corrupt prefs — migrate below */
  }
  /* pre-multi-instance preference migration: the legacy bus flag and
     scalar URL/broker settings become the default named instance. */
  if (
    localStorage.getItem('plc.ha.bus') === '1' ||
    localStorage.getItem('plc.ha.url') ||
    localStorage.getItem('plc.ha.broker')
  ) {
    return [
      {
        id: 'default',
        name: 'Home Assistant',
        url: localStorage.getItem('plc.ha.url') ?? HA_BROKER_DEFAULT.haUrl,
        broker: loadHaBroker(),
      },
    ];
  }
  return [];
}

function saveHaInstances(instances: HaInstanceConfig[]): void {
  localStorage.setItem(
    'plc.ha.instances',
    JSON.stringify(
      instances.map((i) => ({
        id: i.id,
        name: i.name,
        url: i.url,
        broker: { ...i.broker, haToken: '' },
      })),
    ),
  );
}

export class TetherPlcIde extends LitElement {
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
    haInstances: { state: true },
    haActiveId: { state: true },
    haSubtab: { state: true },
    haInstName: { state: true },
    haInputName: { state: true },
    haInputKind: { state: true },
    haInputAddFbd: { state: true },
    haOutputName: { state: true },
    haOutputKind: { state: true },
    haOutputAddFbd: { state: true },
  };

  declare pane: Pane;
  declare selPou: string;
  declare selNet: number;
  /** editor tabs — one per open document (POU, library source, globals). */
  private tabs: EditorTab[] = [];
  private activeTab?: string;
  private inspectorOpen = localStorage.getItem('plc.inspOpen') !== '0';
  /** workbench layout: sidebar widths (px) + explorer collapse — the
      FBD canvas gets the leftover space. */
  private sideW = Number(localStorage.getItem('plc.sideW')) || 230;
  private inspW = Number(localStorage.getItem('plc.inspW')) || 280;
  private sideCollapsed = localStorage.getItem('plc.sideCollapsed') === '1';
  /** bottom dock (Program + Debug): problems / watch / events. */
  private dockTab: DockTab = 'problems';
  private dockOpen = false;
  /** merged-events stream filter text. */
  private evFilter = '';
  declare status: string;
  declare ctlOk?: boolean;
  declare ctlErr: string;
  declare prog?: ProgStatus;
  declare rt?: RtStatus;
  declare retain?: RetainStatus;
  declare shadow?: ShadowStatus;
  declare shadowDiffs?: ShadowDiff[];
  declare deployFrac?: number;
  declare diags?: CompileDiag[];
  /** memoized synthetic POU decls from attached library sources. */
  private libCache?: { key: string; pous: Pou[] };
  /** installed-library block catalog (/ws blocks meta-op), fetched once. */
  declare catalogLibs?: CatalogLib[];
  /** memoized palette groups for catalogLibs. */
  private catGroups: ReturnType<typeof catalogGroups> = [];
  declare compiling: boolean;
  /** persistent last-compile result — the 3 s flash() toast was too
      easy to miss; this chip stays until the next check/build */
  declare compileStatus?: { ok: boolean; errors: number; at: number };
  declare dbg?: DbgState;
  declare dbgSym?: DbgSym;
  declare dbgHex?: string;
  declare forces?: DbgForce[];
  declare breaks?: DbgBreak[];
  declare trace?: DbgTraceStatus;
  declare traceLines?: string[];
  /** project-template picker overlay (auto-opened on fresh projects). */
  declare tplPicker: boolean;
  declare historyOpen: boolean;
  /** modal single-line input — replaces window.prompt so renames stay
      inside the IDE's visual language (and are testable). */
  declare inputDlg?: { title: string; value: string; hint?: string };
  private inputDlgResolve?: (v: string | null) => void;
  private _inputDlgFocused = false;
  private _confirmDlgFocused = false;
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
  private confirmDlgResolve?: (v: boolean) => void;
  /** session-scoped "don't ask again" skips, keyed by skipKey */
  private confirmSkips = new Set<string>();
  private traceFrames: DbgTraceFrame[] = [];
  private traceFrameLen = 0;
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
  private haProbeTimer?: number;
  private haProbeSeq = 0;
  /** named HA instances; the scalar haUrl/haBroker/scan fields above
      are the active instance's working copy. */
  declare haInstances: HaInstanceConfig[];
  declare haActiveId: string;
  declare haSubtab: HaSubtab;
  declare haInstName: string;
  declare haInputName: string;
  declare haInputKind: number;
  declare haInputAddFbd: boolean;
  declare haOutputName: string;
  declare haOutputKind: number;
  declare haOutputAddFbd: boolean;
  /** per-instance scan/selection snapshots while switching instance tabs. */
  private haSnapshots = new Map<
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

  private ctl = new PlcCtl();
  private dbgSymName = '';
  private dbgSymShadow = false;
  private dbgWriteHex = '';
  private dbgMaskHex = '';
  private dbgCodec = ''; // ScalarCodec.label for the resolved sym
  private dbgTypedVal = ''; // typed text input alongside hex
  private dbgTypedDirty = false; // user edited typed field → it wins over hex
  private dbgRawVal = ''; // decoded typed display of last read
  private brkTask = '0';
  private brkCmp = '4';
  private brkVal = '';
  private brkExpr = '';
  private brkKind = '0';
  /* client-side force expiry — the ctl ABI has no TTL, so the IDE
     records when IT set each force and auto-clears on refresh */
  private forceExpiry = new Map<number, number>();
  private dbgForceTtl = '0'; // minutes; '0' = until force-clear
  private traceChs: { name: string; off: bigint; len: number }[] = [];
  private watchExprInput = '';
  private watchCatFilter = '';
  /** runtime handles of armed source breakpoints, keyed `pou:line` —
      session state reconciled against DBG_BREAK_LIST by expr text */
  private bpHandles = new Map<string, number>();
  private bpLinesMemo = new Map<string, { sig: string; lines: Map<number, boolean> }>();
  /** watch expressions live in the project document — they persist
      across reloads and ride along into manifest.ui. */
  private get watchExprs(): string[] {
    if (!this.project.watchExprs) this.project.watchExprs = [];
    return this.project.watchExprs;
  }

  /** sparkline sample history keyed by expression text — immune to
      reorder/remove index drift and project switches. */
  private exprHistories = new Map<string, number[]>();
  private traceNoFreeze = false;
  private watchChs: { name: string; off: bigint; len: number }[] = [];
  private watchVals = new Map<number, string[]>();
  /* alarms pane: event journal + historian trend state */
  private alarms?: EvlogInfo[];
  private alarmStats?: EvlogStats;
  private alarmHist?: EvlogRecord[];
  private histChans?: HistChannel[];
  /* events pane: MQTT broker connections + receive journals */
  private mqttConns?: MqttConn[];
  private mqttJournals = new Map<number, { total: number; entries: MqttJournalEntry[] }>();
  private mqttTimer?: number;
  private histNamesInput = '';
  private trendCh = 0;
  private trendCodecLabel?: string;
  private trendSamples: number[] = [];
  private trendLastSeq = 0n;
  private trendTimer?: number;
  private imageTimer?: number;
  /** live %I/%Q image bytes for the I/O Image section. */
  private imgIn?: Uint8Array;
  private imgOut?: Uint8Array;
  /** Discovery: GET /bus artifacts — root fields are the default bus
      (.topology/.fleet/.bus in simdir); `buses` holds one entry per
      named bus (<simdir>/<name>/ artifacts + pump status). */
  private busData?: {
    simdir: string;
    topology?: string;
    fleet?: string;
    bus?: string;
    buses?: BusArtifact[];
  };
  private busDataLoading = false;
  /** Per-bus scan/link drafts — key '' is the default (root) bus,
      '*' the "add bus" form. Named buses key by bus name. */
  private busDrafts = new Map<string, BusDraft>();
  /** name typed into the "add bus" form. */
  private busNewName = '';
  /** iface_list result — host NICs for the raw-NIC select (host-wide,
      shared by every bus's link editor). */
  private busIfaces?: { name: string; kind: string; state: string; mac: string; mtu: string }[];
  private busIfaceAuto = '';
  private busIfacesFetched = false;
  /** why the NIC select fell back to manual entry (iface_list failed). */
  private busIfaceErr = '';
  /** iface_list `raw_capable` — false ⇒ AF_PACKET would EPERM (no
      CAP_NET_RAW), so raw-NIC scans can't work on this host. null =
      backend didn't report (older tplc). */
  private busRawCapable: boolean | null = null;
  /** recent UDP peers — filled after each successful scan request. */
  private busPeerRecent: string[] = [];
  /** Devices doc — target POU for insertions ('' → auto: last-open POU,
      else first program). */
  private devTargetPou = sessionStorage.getItem('plc.devTarget') ?? '';
  /** Debug → Simulate: steps text + last run output. */
  private simSteps = [
    '# step file — comments start with #',
    '# step <n> time=<ns|us|ms|s> [in <byte>=<hex>] [expect <byte>=<hex>]',
    '# each step is one scan at that sim time; in patches %I bytes,',
    '# expect checks %Q bytes after the scan.',
    '# example: input byte 0 = 01 at 10ms, output 0 must be 01 by 100ms:',
    'step 1  time=10ms  in 0=01',
    'step 2  time=100ms expect 0=01',
    '',
  ].join('\n');
  private simBusy = false;
  private simOut = '';
  private stateDiff: DbgStateDiff | undefined;
  private odWriteHex: Record<string, string> = {};
  private evOff?: () => void;
  private evTimer?: number;
  private wsOff?: () => void;

  private project: PlcProject = loadProject();
  /* backend project persistence: remote doc wins once per session
     (unless the user already edited locally); localStorage is the
     offline fallback. */
  private remoteLoaded = false;
  private localDirty = false;
  /* project pane state */
  private projInfo?: pa.ProjectInfo;
  private projFiles: pa.ProjectFile[] = [];
  private projRecent: string[] = [];
  private projOpenPath = '';
  /** Block-scoped curve editor dialog (opened from the FBD canvas). */
  private curveDlg?: { pou: Pou; netIndex: number; blockId: number; prof: CurveProfile };
  /** Block-scoped tune editor dialog (opened from the FBD canvas). */
  private tuneDlg?: { pou: Pou; netIndex: number; blockId: number; cfg: TuneCfg };

  /** project/workspace picker overlay (opened from the shell navbar). */
  private projPickerOpen = false;
  private projPickerPath = '';
  private projPickerName = '';
  private gitEntries: pa.GitStatusEntry[] = [];
  private gitCommits: pa.GitCommit[] = [];
  private gitBranch = '';
  private gitMsg = '';
  private gitDiffText?: string | null;
  private projBusy = false;
  private unsubs: (() => void)[] = [];
  private bindingRelease?: () => void;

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
    this.haSubtab = 'inputs';
    this.haInstName = '';
    this.haInputName = '';
    this.haInputKind = 2; // switch — the canonical HA-controlled PLC input
    this.haInputAddFbd = true;
    this.haOutputName = '';
    this.haOutputKind = 0; // sensor
    this.haOutputAddFbd = true;
  }

  createRenderRoot(): this {
    return this;
  }

  private onGlobalKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (
      t &&
      (t.tagName === 'INPUT' ||
        t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' ||
        t.isContentEditable)
    )
      return;
    if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      this.toggleShortcuts();
      e.preventDefault();
    }
  };

  connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener('keydown', this.onGlobalKey);
    this.syncHub();
    void this.loadCatalog();
    /* bring the ctl plane up on load: status, /ws event subscription,
       and the one-shot manifest.ui → project hydrate all live inside
       refreshCtl — without this they only ran on Deploy/Events visits */
    void this.refreshCtl();
    /* first-run guidance: offer project templates on a fresh empty
       project until the user picks one, starts blank, or opts out */
    if (this.project.fbd.pous.length === 0 && tplPickerWanted(sessionStorage, localStorage)) {
      this.tplPicker = true;
    }
  }

  /** Apply a starter template — replaces the whole project document.
      Confirms first when the current project has real content; the
      empty-project first-run picker applies straight away. */
  private async applyTemplate(t: ProjectTemplate): Promise<void> {
    const hasContent =
      this.project.fbd.pous.length > 0 ||
      Object.values(this.project.stSources).some((s) => s.trim());
    if (
      hasContent &&
      !(await this.confirmModal(
        `Load template "${t.name}"?`,
        `This replaces the current project (${this.project.fbd.pous.length} POU(s)). ` +
          `A snapshot is auto-saved — History restores it.`,
        'load template',
      ))
    )
      return;
    this.project = instantiateTemplate(t);
    this.project.stSources = {};
    this.selPou = this.project.fbd.pous[0]?.id ?? '';
    this.selNet = 0;
    this.tplPicker = false;
    this.save();
    this.flash(`loaded template "${t.name}"`);
  }

  /** Close the picker; `forever` also suppresses future auto-opens. */
  private dismissTplPicker(forever: boolean): void {
    this.tplPicker = false;
    sessionStorage.setItem(TPL_PICKER_SESSION_KEY, '1');
    if (forever) localStorage.setItem(TPL_PICKER_FOREVER_KEY, '1');
    this.requestUpdate();
  }

  /** public toggle — the ⌘K palette reaches this through ide(). */
  toggleShortcuts(): void {
    this.shortcutsOpen = !this.shortcutsOpen;
    this.requestUpdate();
  }

  private static SHORTCUTS: [string, string][] = [
    ['⌘K / ctrl-K', 'jump anywhere — palette'],
    ['?', 'this cheat sheet'],
    ['F2', 'rename the symbol under the caret (ST)'],
    ['B', 'block library (canvas)'],
    ['P', 'probe the selected wire (canvas)'],
    ['Del / ⌫', 'delete selection'],
    ['Esc', 'cancel placing/wire — close dialogs'],
    ['ctrl-Z / ctrl-Y', 'undo / redo'],
    ['ctrl-C/V/D', 'copy / paste / duplicate blocks'],
    ['ctrl-A', 'select all blocks in the network'],
    ['dbl-click canvas', 'open the block library'],
    ['dbl-click note/block', 'edit text inline'],
    ['shift-click pin', 'negate the pin'],
    ['shift-click library item', 'multi-place (library stays open)'],
    ['drag background', 'box-select'],
    ['ctrl/middle-drag', 'pan'],
    ['wheel', 'zoom'],
  ];

  private shortcutsDialog(): unknown {
    if (!this.shortcutsOpen) return nothing;
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.toggleShortcuts();
        }}
      >
        <div class="plc-tpl-dialog" style="max-width:26rem">
          <div class="plc-tpl-title">Keyboard shortcuts</div>
          <table class="plc-table">
            <tbody>
              ${TetherPlcIde.SHORTCUTS.map(
                ([k, d]) =>
                  html`<tr>
                    <td><code>${k}</code></td>
                    <td class="plc-dim">${d}</td>
                  </tr>`,
              )}
            </tbody>
          </table>
          <div class="plc-tpl-foot">
            <button class="chip-btn" @click=${() => this.toggleShortcuts()}>close</button>
          </div>
        </div>
      </div>
    `;
  }

  /** modal confirm — promise resolves true on ok, false otherwise. */
  private confirmModal(
    title: string,
    body: string,
    okLabel = 'ok',
    skipKey?: string,
  ): Promise<boolean> {
    if (skipKey && this.confirmSkips.has(skipKey)) return Promise.resolve(true);
    this.closeConfirmDlg(false);
    return new Promise((resolve) => {
      this.confirmDlgResolve = resolve;
      this.confirmDlg = { title, body, okLabel, skipKey };
    });
  }

  private closeConfirmDlg(v: boolean): void {
    const d = this.confirmDlg;
    if (v && d?.skipKey && d.skipChecked) this.confirmSkips.add(d.skipKey);
    this.confirmDlg = undefined;
    const r = this.confirmDlgResolve;
    this.confirmDlgResolve = undefined;
    r?.(v);
  }

  private confirmDialog(): unknown {
    const d = this.confirmDlg;
    if (!d) return nothing;
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.closeConfirmDlg(false);
        }}
      >
        <div
          class="plc-tpl-dialog plc-confirmdlg"
          style="max-width:26rem"
          tabindex="-1"
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter') this.closeConfirmDlg(true);
            else if (e.key === 'Escape') this.closeConfirmDlg(false);
          }}
        >
          <div class="plc-tpl-title">${d.title}</div>
          <div class="plc-confirmdlg-body">${d.body}</div>
          ${
            d.skipKey
              ? html`<label
                  class="plc-dim"
                  style="display:flex;gap:6px;align-items:center;margin:8px 0 0"
                >
                  <input
                    type="checkbox"
                    class="plc-confirm-skip"
                    .checked=${d.skipChecked ?? false}
                    @change=${(e: Event) => {
                      d.skipChecked = (e.target as HTMLInputElement).checked;
                    }}
                  />
                  don't ask again this session
                </label>`
              : nothing
          }
          <div class="plc-tpl-foot">
            <button
              class="chip-btn plc-confirm-ok"
              title="confirm (Enter)"
              @click=${() => this.closeConfirmDlg(true)}
            >
              ${d.okLabel}
            </button>
            <button
              class="chip-btn"
              title="cancel (Esc)"
              @click=${() => this.closeConfirmDlg(false)}
            >
              cancel
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /** modal input prompt — promise resolves with the text or null on
      cancel, mirroring window.prompt's contract. */
  private promptInput(title: string, value: string, hint?: string): Promise<string | null> {
    /* a second prompt while one is open cancels the first — matches
       window.prompt's one-at-a-time semantics */
    this.closeInputDlg(false);
    return new Promise((resolve) => {
      this.inputDlgResolve = resolve;
      this.inputDlg = { title, value, hint };
    });
  }

  private closeInputDlg(commit: boolean): void {
    const v = commit ? (this.inputDlg?.value ?? '') : null;
    this.inputDlg = undefined;
    const r = this.inputDlgResolve;
    this.inputDlgResolve = undefined;
    r?.(v);
  }

  private inputDialog(): unknown {
    const d = this.inputDlg;
    if (!d) return nothing;
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.closeInputDlg(false);
        }}
      >
        <div class="plc-tpl-dialog plc-inputdlg" style="max-width:22rem">
          <div class="plc-tpl-title">${d.title}</div>
          ${d.hint ? html`<div class="plc-tpl-sub">${d.hint}</div>` : nothing}
          <input
            class="plc-inputdlg-in"
            .value=${d.value}
            @input=${(e: InputEvent) => {
              d.value = (e.target as HTMLInputElement).value;
            }}
            @keydown=${(e: KeyboardEvent) => {
              e.stopPropagation();
              if (e.key === 'Enter') this.closeInputDlg(true);
              else if (e.key === 'Escape') this.closeInputDlg(false);
            }}
          />
          <div class="plc-tpl-foot">
            <button
              class="chip-btn"
              title="confirm (Enter)"
              @click=${() => this.closeInputDlg(true)}
            >
              ok
            </button>
            <button class="chip-btn" title="cancel (Esc)" @click=${() => this.closeInputDlg(false)}>
              cancel
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private historyDialog(): unknown {
    const items = historyIndex();
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.historyOpen = false;
        }}
      >
        <div class="plc-tpl-dialog" style="max-width:34rem">
          <div class="plc-tpl-title">Project history</div>
          <div class="plc-tpl-sub">
            ${items.length} snapshots · auto-saved on edits (30s throttle)
          </div>
          <div class="plc-tpl-grid" style="grid-template-columns:1fr;max-height:50vh;overflow:auto">
            ${items.map(
              (h) => html`
                <div class="plc-tpl-card" style="cursor:default;text-align:left">
                  <span class="plc-tpl-name">${new Date(h.ts).toLocaleString()}</span>
                  <span class="plc-tpl-desc">${h.label} · id ${h.id}</span>
                  <span style="display:flex;gap:.4rem;margin-top:.3rem">
                    <button
                      class="chip-btn"
                      title="restore this snapshot as the current project"
                      @click=${() => this.restoreSnapshot(h.id)}
                    >
                      restore
                    </button>
                    <button
                      class="chip-btn"
                      title="delete this snapshot permanently"
                      @click=${() => {
                        deleteSnapshot(h.id);
                        this.requestUpdate();
                      }}
                    >
                      delete
                    </button>
                  </span>
                </div>
              `,
            )}
            ${items.length ? nothing : html`<p class="plc-dim">no snapshots yet — edits auto-snapshot after the first save.</p>`}
          </div>
          <div class="plc-tpl-foot">
            <button
              class="chip-btn"
              title="save a snapshot of the current project immediately"
              @click=${() => {
                pushSnapshot(this.project, 'manual', false);
                this.requestUpdate();
              }}
            >
              snapshot now
            </button>
            <button
              class="chip-btn"
              title="close project history"
              @click=${() => {
                this.historyOpen = false;
              }}
            >
              close
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private restoreSnapshot(id: number): void {
    const p = getSnapshot(id);
    if (!p) return;
    const d = diffSummary(this.project, p);
    this.project = p;
    this.selPou = p.fbd.pous[0]?.id ?? '';
    this.save();
    this.historyOpen = false;
    this.flash(`restored snapshot ${id} (${d} vs current)`);
  }

  /** Template-picker dialog — cards + blank/never-show row. */
  private templatePicker(): unknown {
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.dismissTplPicker(false);
        }}
      >
        <div class="plc-tpl-dialog">
          <div class="plc-tpl-title">Start a project</div>
          <div class="plc-tpl-sub">Pick a template or start blank.</div>
          <div class="plc-tpl-grid">
            ${PROJECT_TEMPLATES.map(
              (t) => html`
                <button
                  class="plc-tpl-card"
                  title=${`create the project from the "${t.name}" template`}
                  @click=${() => void this.applyTemplate(t)}
                >
                  <span class="plc-tpl-name"
                    >${icon(TEMPLATE_ICONS[t.id] ?? 'layout-template')} ${t.name}</span
                  >
                  <span class="plc-tpl-desc">${t.desc}</span>
                </button>
              `,
            )}
          </div>
          <div class="plc-tpl-foot">
            <button
              class="chip-btn"
              title="dismiss the picker for this session and keep the blank project"
              @click=${() => this.dismissTplPicker(false)}
            >
              Blank project
            </button>
            <button
              class="chip-btn"
              title="dismiss the picker and never show it again"
              @click=${() => this.dismissTplPicker(true)}
            >
              Don't show again
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /** Fetch the library block catalog once (no-op without backend/libs). */
  private async loadCatalog(): Promise<void> {
    const libs = await fetchCatalog(this.ctl);
    if (libs.length && JSON.stringify(libs) !== JSON.stringify(this.catalogLibs ?? [])) {
      this.catalogLibs = libs;
      this.catGroups = catalogGroups(libs);
      this.requestUpdate();
    }
  }

  /** Attach library sources for every type the project references but
      doesn't declare (blocks, pins, interface/global vars, ST bodies)
      — the user never attaches libraries by hand; if a generated or
      dropped block uses `FB_X`, its source silently joins the project
      so the next compile is self-contained. */
  private async ensureLibSources(): Promise<void> {
    if (!this.catalogLibs?.length) await this.loadCatalog();
    const libs = this.catalogLibs ?? [];
    if (!libs.length) return;
    const added: string[] = [];
    for (const ref of projectLibRefs(this.project.fbd, this.project.stSources)) {
      const src = blockSource(libs, ref);
      if (!src) continue;
      const stem = libStem(src.file);
      const have = Object.keys(this.project.stSources).some(
        (k) => k.toUpperCase() === stem.toUpperCase(),
      );
      if (have) continue;
      const text = await fetchLibSrc(this.ctl, src.lib, src.file);
      if (text) {
        this.project.stSources[stem] = text;
        added.push(stem);
      }
    }
    if (added.length) {
      this.save();
      this.flash(`added library source${added.length > 1 ? 's' : ''}: ${added.join(', ')}`);
    }
  }

  /** Canvas placed a catalog block — attach its library source. */
  private onNeedLibSrc(e: CustomEvent<{ lib: string; file: string }>): void {
    void this.attachLibSrc(e.detail.lib, e.detail.file);
  }

  disconnectedCallback(): void {
    this.removeEventListener('keydown', this.onGlobalKey);
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    this.bindingRelease?.();
    this.bindingRelease = undefined;
    this.evOff?.();
    this.evOff = undefined;
    this.wsOff?.();
    this.wsOff = undefined;
    if (this.fileSyncTimer !== undefined) {
      clearTimeout(this.fileSyncTimer);
      this.fileSyncTimer = undefined;
    }
    void this.flushFileSync();
    if (this.evTimer !== undefined) clearTimeout(this.evTimer);
    if (this.trendTimer !== undefined) {
      clearInterval(this.trendTimer);
      this.trendTimer = undefined;
    }
    if (this.mqttTimer !== undefined) {
      clearInterval(this.mqttTimer);
      this.mqttTimer = undefined;
    }
    if (this.haProbeTimer !== undefined) {
      clearTimeout(this.haProbeTimer);
      this.haProbeTimer = undefined;
    }
    this.haProbeSeq++; // invalidate any in-flight probe result
    if (this.imageTimer !== undefined) {
      clearInterval(this.imageTimer);
      this.imageTimer = undefined;
    }
    super.disconnectedCallback();
  }

  /** last visited section per activity — switching activities keeps
      your place instead of always landing on the first section. */
  private lastPane: Partial<Record<Activity, Pane>> = {};

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('hub')) this.syncHub();
    const oldActivity = changed.get('activity') as Activity | undefined;
    if (oldActivity && oldActivity !== this.activity) {
      /* `changed.get('pane')` is the pane that was actually showing under
         the old activity — gotoActivity may have already overwritten it */
      const prevPane = (changed.get('pane') as Pane | undefined) ?? this.pane;
      if (SECTIONS[oldActivity].some((s) => s.id === prevPane))
        this.lastPane[oldActivity] = prevPane;
    }
    /* keep the visible section inside the active activity — the shell
       drives `activity` and may hand the IDE a pane id from another
       one (e.g. a deep link from Debug while still on Program) */
    if (changed.has('activity') || changed.has('pane')) {
      const valid = SECTIONS[this.activity]?.some((s) => s.id === this.pane);
      if (!valid) {
        const remembered = this.lastPane[this.activity];
        this.pane =
          remembered && SECTIONS[this.activity].some((s) => s.id === remembered)
            ? remembered
            : (SECTIONS[this.activity]?.[0]?.id ?? 'explorer');
      }
    }
    if (changed.has('pane')) this.flushStEditors();
  }

  private syncHub(): void {
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    this.bindingRelease?.();
    this.bindingRelease = undefined;
    if (!this.hub || !this.isConnected) return;
    this.unsubs.push(
      this.hub.on('catalog', () => {
        this.rebind();
        this.requestUpdate();
      }),
    );
    this.unsubs.push(
      this.hub.on('values', () => {
        this.sampleExprs();
        this.requestUpdate();
      }),
    );
    this.rebind();
  }

  /** Bind every plc.* entry so the hub polls it; values land in hub.values. */
  private rebind(): void {
    this.bindingRelease?.();
    this.bindingRelease = undefined;
    const hub = this.hub;
    if (!hub) return;
    const keys = [...hub.params, ...hub.signals]
      .filter((e) => e.name.startsWith('plc.') || e.group.startsWith('plc'))
      .map((e) => e.name);
    if (keys.length) this.bindingRelease = hub.acquireBindings(keys);
  }

  private save(): void {
    pushSnapshot(this.project, `auto ${new Date().toLocaleTimeString()}`, true);
    saveProject(this.project);
    this.localDirty = true;
    /* persist into the backend project manifest (best-effort,
       fire-and-forget — no project open / backend down = no-op) */
    void saveProjectRemote(this.ctl, this.project).catch(() => {});
    this.requestUpdate();
  }

  private flash(msg: string): void {
    this.status = msg;
    setTimeout(() => {
      this.status = '';
      this.requestUpdate();
    }, 3000);
  }

  /** persistent toolbar warning while any runtime task is suspended —
      a stopped scan means the PLC is not controlling, and breakpoint
      hits land here. Offers resume directly. */
  private suspendedTasksChip(): unknown {
    const susp = (this.prog?.tasks ?? [])
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.state === 2);
    if (!susp.length) return nothing;
    return html`<span
      class="plc-suspchip fbd-warn"
      title="a suspended task does not scan — the PLC is not controlling its outputs. Suspended by a breakpoint hit or Debug → Run."
    >
      ⚠ ${susp.length === 1 ? `task ${susp[0]!.i} suspended` : `${susp.length} tasks suspended`}
      <button
        class="chip-btn"
        title="resume all suspended tasks"
        @click=${() => {
          for (const { i } of susp) void this.ctlOp('resume', () => this.ctl.taskResume(i));
        }}
      >
        resume
      </button>
    </span>`;
  }

  // ---- actions -------------------------------------------------------

  private onImport(): void {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.xml,application/json,application/xml,text/xml';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        let notes: string[] = [];
        if (/\.xml$/i.test(file.name) || /^\s*<\?xml|^\s*<project/.test(text)) {
          const res = importPlcopenXml(text);
          this.project = { fbd: res.project, stSources: {} };
          notes = res.notes;
        } else {
          this.project = importFbdJson(text);
        }
        this.selPou = this.project.fbd.pous[0]?.id ?? '';
        this.save();
        this.flash(`imported ${file.name}${notes.length ? ` (${notes.length} notes)` : ''}`);
      } catch (e) {
        this.flash(`import failed: ${e instanceof Error ? e.message : e}`);
      }
    };
    input.click();
  }

  private onExport(): void {
    const blob = new Blob([exportFbdJson(this.project)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${this.project.fbd.project || 'project'}.fbd.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  private onExportXml(): void {
    const blob = new Blob([exportPlcopenXml(this.project.fbd)], {
      type: 'application/xml',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${this.project.fbd.project || 'project'}.xml`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  private onNewPou(kind: Pou['kind']): void {
    const name = `POU${this.project.fbd.pous.length + 1}`;
    this.project.fbd.pous.push({
      id: name,
      name,
      kind,
      en_eno: 'inherit',
      interface: [],
      // FBD-authored functions need an explicit return type — it
      // becomes the implicit output pin and the MIR return var.
      ...(kind === 'function' ? { ret_ty: 'REAL' } : {}),
      networks: [
        {
          id: 'net1',
          kind: 'fbd',
          label: '',
          comments: [],
          assocs: [],
          labels: [],
          jumps: [],
          returns: [],
          blocks: [],
          wires: [],
        },
      ],
    });
    this.selPou = name;
    this.openTab(name, 'fbd');
    this.save();
  }

  private onStEdit(pou: Pou, text: string): void {
    this.project.stSources[pou.name] = text;
    this.save();
  }

  // ---- ST semantic navigation (stnav.ts) ------------------------------

  private stNavWorld(): StWorld {
    return stWorld({ fbd: this.project.fbd, stSources: this.project.stSources });
  }

  private onStNav(e: CustomEvent<StNavEvent>): void {
    const d = e.detail;
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou) ?? this.project.fbd.pous[0];
    if (!pou) return;
    if (d.action === 'goto' && d.target) void this.stGoto(d.target, pou);
    else if (d.action === 'usages') this.usagesPanel = { name: d.name ?? '', list: d.usages ?? [] };
    else if (d.action === 'rename' && d.name !== undefined && d.from !== undefined)
      void this.stRename(d.name, pou, d.from);
  }

  // ---- source-level breakpoints --------------------------------------

  /** gutter lines for an st-editor buffer: line → armed. Memoized — the
      editor reconfigures its gutter whenever the Map identity changes,
      so identical sets must reuse the object. */
  private breakLinesFor(pouName: string): Map<number, boolean> {
    const bps = (this.project.srcBreaks ?? []).filter((b) => b.pou === pouName);
    const sig = bps
      .map((b) => `${b.line}:${this.bpHandles.has(`${b.pou}:${b.line}`) ? 1 : 0}`)
      .sort()
      .join(',');
    const memo = this.bpLinesMemo.get(pouName);
    if (memo && memo.sig === sig) return memo.lines;
    const lines = new Map<number, boolean>();
    for (const b of bps) lines.set(b.line, this.bpHandles.has(`${b.pou}:${b.line}`));
    this.bpLinesMemo.set(pouName, { sig, lines });
    return lines;
  }

  /** toggle handler for `st-break` gutter clicks. `custom` (shift-click)
      opens the expression dialog instead of arming the derived
      changed() default — any trigger expression over symmap paths is
      valid (see Debug → Tasks → arm expr). */
  private onStBreak(pouName: string, line: number, custom = false, text?: string): void {
    const bps = this.project.srcBreaks ?? [];
    const idx = bps.findIndex((b) => b.pou === pouName && b.line === line);
    const key = `${pouName}:${line}`;
    if (idx >= 0) {
      const bp = bps[idx]!;
      const handle = this.bpHandles.get(key);
      if (handle !== undefined) {
        /* armed — disarm and remove the definition entirely */
        void this.ctlOp('breakpoint clear', () => this.ctl.dbgBreakClear(handle)).then(() => {
          this.bpHandles.delete(key);
          this.project.srcBreaks = (this.project.srcBreaks ?? []).filter(
            (b) => !(b.pou === pouName && b.line === line),
          );
          this.save();
          this.refreshCtl();
        });
      } else {
        /* persisted but not armed (reload / stale) — re-arm */
        void this.armSrcBreak(bp);
      }
      return;
    }
    /* new breakpoint: derive the trigger variable from the line */
    const v = this.pickLineVar(pouName, line, text);
    if (!v) {
      this.flash('no variable on this line — breakpoints trigger on a variable change');
      return;
    }
    void (async () => {
      /* multi-program packages qualify symmap paths PROGRAM.var —
         probe which spelling the running program actually uses */
      const path = await this.probeSymPath(pouName, v);
      const derived = `changed(${path})`;
      if (custom) {
        void this.promptInput(
          `breakpoint at ${pouName} line ${line} — trigger expression`,
          derived,
          'paths are symmap names — bare (x) in single-program packages, PROGRAM.x ' +
            'once several programs compile in; changed()/rising()/falling(), comparisons, && || arithmetic. ' +
            'The task suspends at the scan boundary when the expression turns true.',
        ).then((text) => {
          const expr = text?.trim();
          if (!expr) return;
          const bp = { pou: pouName, line, expr, taskIdx: 0 };
          this.project.srcBreaks = [...(this.project.srcBreaks ?? []), bp];
          this.save();
          void this.armSrcBreak(bp);
        });
        return;
      }
      const bp = { pou: pouName, line, expr: derived, taskIdx: 0 };
      this.project.srcBreaks = [...bps, bp];
      this.save();
      void this.armSrcBreak(bp);
    })();
  }

  /** the symmap spelling for a var path: bare in single-program
      packages, PROGRAM.var once more than one program compiles in.
      Probe both — the runtime answer is authoritative however the
      package was built. Dotted GVL/member paths probe verbatim first,
      so GVL1.x and t1.Q pass through untouched in either layout. */
  private async probeSymPath(pouName: string, path: string): Promise<string> {
    try {
      await this.ctl.dbgResolve(path);
      return path;
    } catch {
      /* not the bare spelling */
    }
    const qualified = `${pouName}.${path}`;
    try {
      await this.ctl.dbgResolve(qualified);
      return qualified;
    } catch {
      /* fall back to bare — the arm error names the term either way */
    }
    return path;
  }

  /** arm a source breakpoint on the runtime; the handle is session
      state, reconciliation happens in refreshCtl via the expr text. */
  private async armSrcBreak(bp: {
    pou: string;
    line: number;
    expr: string;
    taskIdx: number;
  }): Promise<void> {
    if (this.ctlOk === false) {
      this.flash('backend unreachable — connect first, then click the breakpoint again');
      this.requestUpdate();
      return;
    }
    try {
      const h = await this.ctl.dbgBreakExpr(bp.taskIdx, bp.expr);
      this.bpHandles.set(`${bp.pou}:${bp.line}`, h);
      this.flash(
        `breakpoint armed: ${bp.expr} — task suspends at the scan boundary when it turns true`,
      );
      this.refreshCtl();
    } catch (e) {
      this.flash(`breakpoint arm failed: ${e instanceof Error ? e.message : e}`);
      this.requestUpdate();
    }
  }

  /** extract the trigger variable for a line: the assignment target if
      present, else the first identifier that is a declared var of the
      buffer. Returns the symmap path — BARE names (`x`, `t1.Q`):
      program-instance prefixes are not part of the runtime resolver's
      naming (verified against DBG_RESOLVE). */
  private pickLineVar(pouName: string, line: number, clickText?: string): string | undefined {
    /* the gutter click carries the line text (the editor document is
       authoritative); falling back to the project model covers
       programmatic callers */
    const lineText =
      clickText ??
      (this.project.stSources[pouName] ?? this.stSourcesOfPou(pouName) ?? '').split('\n')[
        line - 1
      ] ??
      '';
    /* strip comments: (* … *) on one line, then // trailing */
    const clean = lineText.replace(/\(\*.*?\*\)/g, ' ').replace(/\/\/.*/, ' ');
    const KEYWORDS = new Set([
      'if',
      'then',
      'else',
      'elsif',
      'end_if',
      'for',
      'to',
      'by',
      'do',
      'end_for',
      'while',
      'end_while',
      'repeat',
      'until',
      'end_repeat',
      'case',
      'of',
      'end_case',
      'var',
      'end_var',
      'var_input',
      'var_output',
      'var_in_out',
      'var_global',
      'var_temp',
      'program',
      'function_block',
      'function',
      'true',
      'false',
      'and',
      'or',
      'xor',
      'not',
      'mod',
      'return',
      'type',
      'end_type',
      'struct',
      'end_struct',
      'at',
      'retain',
      'constant',
      'exit',
    ]);
    /* any non-keyword identifier is a candidate — ST-authored POUs
       have no reliably parsed interface here, and the runtime
       compile-checks the path at arm time anyway (errors name the
       offending term, surfaced in the flash) */
    const usable = (word: string): boolean => !KEYWORDS.has(word.toLowerCase());
    /* assignment target first: `x :=` or `x[i] :=` — array/struct
       roots trigger on any element change (whole-path compare) */
    const assign = /\b([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*(?:\[[^\]]*\])?\s*:=/.exec(clean);
    if (assign && usable(assign[1]!.split('.')[0]!)) return assign[1];
    /* else first plain identifier that is usable — dotted FB member
       paths (t1.Q) captured as one unit */
    for (const m of clean.matchAll(/\b([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\b/g)) {
      const w = m[1]!;
      const root = w.split('.')[0]!;
      if (!usable(root)) continue;
      /* skip type names in declarations (x : INT) and FB call typing */
      if (
        /^(bool|sint|int|dint|lint|usint|uint|udint|ulint|real|lreal|byte|word|dword|time|string|ton|tof|tp|r_trig|f_trig|ctu|ctd|ctud)(\..+)?$/i.test(
          w,
        )
      )
        continue;
      /* an instance name immediately followed by `(` is an FB call —
         the instance itself is not scalar; its .Q output is the
         meaningful trigger */
      const after = clean.slice((m.index ?? 0) + w.length).trimStart();
      if (!w.includes('.') && after.startsWith('(')) return `${w}.Q`;
      return w;
    }
    return undefined;
  }

  /** st source text for a buffer name — fbd POU or library file. */
  private stSourcesOfPou(pouName: string): string | undefined {
    return this.project.stSources[pouName];
  }

  /** reconcile armed handles against the runtime break list — expr
      triggers carry their source text since DBG_BREAK_LIST v2. */
  private reconcileSrcBreaks(): void {
    const bps = this.project.srcBreaks ?? [];
    const runtime = (this.breaks ?? []).filter((b) => b.cmp === 0xff && b.src);
    let changed = false;
    for (const bp of bps) {
      const key = `${bp.pou}:${bp.line}`;
      const hit = runtime.find((r) => r.src === bp.expr && !r.stale);
      const cur = this.bpHandles.get(key);
      if (hit && cur !== hit.handle) {
        this.bpHandles.set(key, hit.handle);
        changed = true;
      } else if (!hit && cur !== undefined) {
        this.bpHandles.delete(key);
        changed = true;
      }
    }
    if (changed) this.requestUpdate();
  }

  /** open `pouName`'s ST source (fbd POU or attached lib file) at `off`. */
  private async openStSource(pouName: string, off?: number): Promise<boolean> {
    const pou = this.project.fbd.pous.find((p) => p.name.toUpperCase() === pouName.toUpperCase());
    if (pou) {
      this.selPou = pou.id;
      this.selLib = undefined;
      this.gotoActivity('program', 'st');
    } else if (this.project.stSources[pouName]) {
      this.selLib = pouName;
      this.selPou = '';
      this.gotoActivity('program', 'st');
    } else {
      /* lib file whose key differs from the POU name — find the source
         that declares it */
      const key = Object.keys(this.project.stSources).find((k) =>
        declaredPousIn(this.project.stSources[k]!).some(
          (d) => d.name.toUpperCase() === pouName.toUpperCase(),
        ),
      );
      if (!key) return false;
      this.selLib = key;
      this.selPou = '';
      this.gotoActivity('program', 'st');
      pouName = key;
    }
    if (off !== undefined) {
      await this.updateComplete;
      this.querySelector<StEditor>('st-editor')?.jumpTo(off);
    }
    return true;
  }

  private async stGoto(t: DefTarget, fromPou: Pou): Promise<void> {
    switch (t.kind) {
      case 'pou': {
        /* prefer the declaring source + decl offset (covers lib files) */
        const key = t.source ?? t.pou;
        if (t.offset !== undefined && this.project.stSources[key]) {
          await this.openStSource(key, t.offset);
          return;
        }
        await this.openStSource(t.pou);
        return;
      }
      case 'var': {
        if (t.source && this.project.stSources[t.source]) {
          await this.openStSource(t.source, t.offset);
        } else {
          const pou = this.project.fbd.pous.find(
            (p) => p.name.toUpperCase() === t.pou.toUpperCase(),
          );
          if (pou) {
            this.selPou = pou.id;
            this.selLib = undefined;
            this.gotoActivity('program', 'st');
          }
        }
        return;
      }
      case 'member': {
        const src = this.project.stSources[fromPou.name] ?? '';
        const ty = instanceType(src, t.instance);
        if (!ty) return;
        /* find the source declaring the FB type, then the member decl */
        const key = Object.keys(this.project.stSources).find(
          (k) =>
            k.toUpperCase() === ty.toUpperCase() ||
            declaredPousIn(this.project.stSources[k]!).some(
              (d) => d.name.toUpperCase() === ty.toUpperCase(),
            ),
        );
        if (!key) {
          await this.openStSource(ty);
          return;
        }
        const fsrc = this.project.stSources[key]!;
        const decl = stVarSections(fsrc)
          .flatMap((s) => s.decls)
          .find((d) => d.names.some((n) => n.toUpperCase() === t.member.toUpperCase()));
        await this.openStSource(key, decl?.offset);
        return;
      }
      case 'global':
        return;
    }
  }

  private onUsageClick(u: Usage): void {
    if (!u.where.startsWith('st:')) return;
    void this.openStSource(u.where.slice(3), u.offset);
  }

  /** rename the symbol under the caret. POU renames are project-wide;
      var/member renames are scoped to the declaring POU's source +
      `inst.member` accesses (named-arg call sites are flagged by the
      compiler if they go stale). */
  private async stRename(name: string, pou: Pou, at: number): Promise<void> {
    const world = this.stNavWorld();
    const src = this.project.stSources[pou.name] ?? '';
    const t = findDefinition(world, pou.name, src, at);
    const nw = await this.promptInput(
      `Rename '${name}' to:`,
      name,
      'identifiers: letters, digits, underscore',
    );
    if (!nw || nw === name || !/^[A-Za-z_]\w*$/.test(nw)) return;

    if (t?.kind === 'pou') {
      const r = renamePou(world, t.pou, nw);
      this.project.stSources = r.stSources;
      for (const p of this.project.fbd.pous)
        if (p.name.toUpperCase() === t.pou.toUpperCase()) p.name = nw;
      for (const tk of this.project.fbd.tasks ?? []) {
        const progs = (tk as { programs?: string[] }).programs;
        if (progs)
          for (let i = 0; i < progs.length; i++)
            if (progs[i]!.toUpperCase() === t.pou.toUpperCase()) progs[i] = nw;
      }
      this.save();
      this.status = `renamed ${t.pou} → ${nw}`;
      return;
    }

    /* var or member: declaring POU = target pou (or current for locals) */
    const pouName =
      t?.kind === 'member'
        ? this.memberPouName(pou, t.instance, t.member)
        : t?.kind === 'var'
          ? t.pou
          : pou.name;
    if (!pouName) {
      this.status = 'rename failed — could not find where this name is declared';
      return;
    }
    const sym = t?.kind === 'member' ? t.member : name;
    /* source key: fbd pou name, or the lib file declaring it */
    const key = this.project.stSources[pouName]
      ? pouName
      : Object.keys(this.project.stSources).find(
          (k) =>
            k.toUpperCase() === pouName.toUpperCase() ||
            declaredPousIn(this.project.stSources[k]!).some(
              (d) => d.name.toUpperCase() === pouName.toUpperCase(),
            ),
        );
    if (key) {
      this.project.stSources[key] = renameInSource(this.project.stSources[key]!, sym, nw);
    }
    /* member accesses in every other source */
    for (const [k, v] of Object.entries(this.project.stSources)) {
      if (k === key) continue;
      this.project.stSources[k] = renameMemberAccesses(v, pouName, sym, nw);
    }
    /* fbd.v1 interface + variable blocks of the declaring POU */
    const dp = this.project.fbd.pous.find((p) => p.name.toUpperCase() === pouName.toUpperCase());
    if (dp) {
      for (const v of dp.interface) if (v.name.toUpperCase() === sym.toUpperCase()) v.name = nw;
      for (const net of dp.networks)
        for (const b of net.blocks)
          if (b.kind === 'variable' && b.name?.toUpperCase() === sym.toUpperCase()) b.name = nw;
    }
    this.save();
    this.status = `renamed ${sym} → ${nw} in ${pouName}`;
  }

  /** for `inst.member`, find the POU type `inst` is declared as. */
  private memberPouName(pou: Pou, inst: string, member: string): string | undefined {
    void member;
    const src = this.project.stSources[pou.name] ?? '';
    return instanceType(src, inst);
  }

  /**
   * Force an image channel (`plc.image.<R>.ch.<name>`): resolve the
   * channel's qualified var name through the debug symmap and arm a
   * DBG_FORCE on the program var. The runtime translates the force
   * through the io bindings — %I forces patch the latched input image
   * every scan, %Q forces stamp the output image before commit. Only
   * BOOL bindings are forceable; other widths are denied (414).
   */
  private async onImageForce(entry: CatalogEntry, input: HTMLInputElement): Promise<void> {
    const hub = this.hub;
    if (!hub) return;
    const m = /^plc\.image\.[IQM]\.ch\.(.+)$/.exec(entry.name);
    if (!m) return;
    const name = m[1]!;
    const text = input.value.trim();
    if (!text) return;
    let sym: DbgSym;
    try {
      sym = await this.ctl.dbgResolve(name);
    } catch (e) {
      this.flash(`cannot force ${name}: ${e instanceof Error ? e.message : e}`);
      return;
    }
    /* SMAP kind 10 = the image-channel entry itself — its "offset" is
       an image byte, not a blob offset; only the var entry is forceable */
    if (sym.kind === 10) {
      this.flash(`${name}: this channel has no program variable to force`);
      return;
    }
    const codec = codecForSym(sym);
    let bytes: Uint8Array;
    try {
      bytes = codec.encode(text);
    } catch (e) {
      this.flash(`cannot force ${name}: ${e instanceof Error ? e.message : e}`);
      return;
    }
    if (bytes.length !== sym.size) {
      this.flash(
        `${name}: ${codec.label} writes ${bytes.length} B but the variable is ${sym.size} B`,
      );
      return;
    }
    try {
      await this.ctl.dbgForce(sym.offset, bytes);
      input.value = '';
      this.flash(`${name} := ${text} — input forced until cleared`);
    } catch (e) {
      this.flash(`cannot force ${name}: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** Write a scalar value to a writable catalog param (the force path). */
  private async onForce(entry: CatalogEntry, input: HTMLInputElement): Promise<void> {
    const hub = this.hub;
    if (!hub) return;
    const text = input.value.trim();
    /* accept BOOL spellings as well as numbers */
    const lower = text.toLowerCase();
    const v =
      lower === 'true' || lower === 'on'
        ? 1
        : lower === 'false' || lower === 'off'
          ? 0
          : Number(text);
    if (!Number.isFinite(v)) {
      this.flash(`${entry.name}: not a number`);
      return;
    }
    try {
      await writeScalar(hub.client, entry, v);
      input.value = '';
      this.flash(`${entry.name} := ${v}`);
    } catch (e) {
      this.flash(`write failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  // ---- render --------------------------------------------------------

  /** Catalog + project names for datalist-driven symbol/signal fields
      (watch, alarm rules, task triggers, debug reads, historian): every
      ctl-exported signal/param as `plc.<name>` plus project-side names —
      `GVL.<var>`, `<POU>.<var>`, and located `%I/%Q/%M` addresses. */
  private sigNameOptions(): string[] {
    const names = new Set<string>();
    for (const e of [...(this.hub?.signals ?? []), ...(this.hub?.params ?? [])]) {
      names.add(`plc.${e.name}`);
      names.add(e.name);
    }
    const f = this.project.fbd;
    for (const v of f.global_vars) {
      names.add(`GVL.${v.name}`);
      names.add(v.name);
      if (v.at) names.add(v.at);
    }
    for (const p of f.pous) {
      for (const v of p.interface) {
        names.add(`${p.name}.${v.name}`);
        if (v.at) names.add(v.at);
      }
    }
    return [...names];
  }

  render(): TemplateResult {
    const fbd = this.project.fbd;
    return html`
      <div class="plc-ide">
        <datalist id="plc-sig-names">
          ${this.sigNameOptions().map((n) => html`<option value=${n}></option>`)}
        </datalist>
        <div class="plc-toolbar">
          <span class="plc-brand">TetherPLC</span>
          <span class="plc-proj">${fbd.project}</span>
          <span class="spacer"></span>
          <button
            class="chip-btn"
            title="import a project file (.fbd.json / ST sources)"
            @click=${this.onImport}
          >
            ${icon('file-input')} Import…
          </button>
          <button
            class="chip-btn"
            title="open the project template picker"
            @click=${() => {
              this.tplPicker = true;
            }}
          >
            ${icon('layout-template')} Templates…
          </button>
          <button
            class="chip-btn"
            title="download the project as .fbd.json"
            @click=${this.onExport}
          >
            ${icon('download')} Export .fbd.json
          </button>
          <button
            class="chip-btn"
            title="open project snapshot history — restore or delete autosaved states"
            @click=${() => {
              this.historyOpen = true;
            }}
          >
            ${icon('history')} History
          </button>
          <button
            class="chip-btn"
            title="export the project as PLCopen XML"
            @click=${this.onExportXml}
          >
            ${icon('file-code')} Export .xml
          </button>
          <button
            class="chip-btn"
            title="compile-check the project and refresh the Problems dock"
            ?disabled=${this.compiling}
            @click=${() => void this.onCheck()}
          >
            ${this.compiling ? 'checking…' : html`${icon('clipboard-check')} check`}
          </button>
          ${this.status ? html`<span class="plc-status">${this.status}</span>` : nothing}
          ${this.suspendedTasksChip()}
          ${
            this.compileStatus
              ? html`<span
                  class="plc-ckstat ${this.compileStatus.ok ? 'plc-ok' : 'fbd-warn'}"
                  title="last compile-check result — persists until the next check or build"
                  >check ${this.compileStatus.ok ? '✓' : `✗ ${this.compileStatus.errors} error(s)`}
                  · ${new Date(this.compileStatus.at).toLocaleTimeString()}</span
                >`
              : nothing
          }
        </div>
        ${this.activity === 'debug' ? this.runHeader() : nothing}
        ${
          SECTIONS[this.activity].length
            ? html`<div class="plc-nav">
                ${SECTIONS[this.activity].map(
                  (p) => html`
                    <button
                      class="plc-nav-btn ${this.pane === p.id ? 'active' : ''}"
                      title=${`open the ${p.label} section`}
                      @click=${() => {
                        this.flushStEditors();
                        this.pane = p.id;
                        if (CTL_REFRESH_PANES.has(p.id)) void this.refreshCtl();
                      }}
                    >
                      ${icon(p.icon)} ${p.label}
                    </button>
                  `,
                )}
              </div>`
            : nothing
        }
        ${
          this.activity === 'program'
            ? this.workbench()
            : html`<div class="plc-main">${this.paneBody()}</div>`
        }
        ${this.dock()} ${this.tplPicker ? this.templatePicker() : nothing}
        ${this.historyOpen ? this.historyDialog() : nothing}
        ${this.inputDlg ? this.inputDialog() : nothing}
        ${this.confirmDlg ? this.confirmDialog() : nothing} ${this.shortcutsDialog()}
        ${this.projPickerOpen ? this.projectPicker() : nothing}
        ${this.curveDlg ? this.curveDialog() : nothing}
        ${this.tuneDlg ? this.tuneDialog() : nothing}
      </div>
    `;
  }

  // ---- Program workbench: explorer sidebar + editor tabs + inspector --

  /** Open (or activate) a document tab. `key`: pou.id | '__globals' |
      library source stem; `editor`: which editor the tab shows. */
  private openTab(key: string, editor: EditorTab['editor']): void {
    const kind: EditorTab['kind'] =
      key === '__globals'
        ? 'globals'
        : key === '__devices'
          ? 'devices'
          : editor === 'lib'
            ? 'lib'
            : 'pou';
    let tab = this.tabs.find((t) => t.key === key);
    if (!tab) {
      tab = { key, kind, editor };
      this.tabs = [...this.tabs, tab];
    } else if (kind === 'pou' && tab.editor !== editor) {
      tab.editor = editor;
    }
    this.activateTab(tab);
    this.requestUpdate();
  }

  private activateTab(tab: EditorTab): void {
    this.activeTab = tab.key;
    if (tab.kind === 'pou') {
      this.selPou = tab.key;
      this.selLib = undefined;
    } else if (tab.kind === 'lib') {
      this.selLib = tab.key;
      this.selPou = '';
    } else if (tab.kind === 'devices') {
      this.selPou = '__devices';
      this.selLib = undefined;
    } else {
      this.selPou = '__globals';
      this.selLib = undefined;
    }
  }

  private closeTab(key: string): void {
    const i = this.tabs.findIndex((t) => t.key === key);
    if (i < 0) return;
    this.tabs.splice(i, 1);
    if (this.activeTab === key) {
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next) this.activateTab(next);
      else this.activeTab = undefined;
    }
    this.requestUpdate();
  }

  /** Drag-resize the explorer/inspector — pointer-captured so the
      handle can't lose the drag mid-flight. */
  private startResize(e: PointerEvent, which: 'side' | 'insp'): void {
    e.preventDefault();
    const startX = e.clientX;
    const startW = which === 'side' ? this.sideW : this.inspW;
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('drag');
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) * (which === 'side' ? 1 : -1);
      const w = Math.min(560, Math.max(140, startW + dx));
      if (which === 'side') this.sideW = w;
      else this.inspW = w;
      this.requestUpdate();
    };
    const done = () => {
      handle.classList.remove('drag');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', done);
      handle.removeEventListener('pointercancel', done);
      localStorage.setItem('plc.sideW', String(this.sideW));
      localStorage.setItem('plc.inspW', String(this.inspW));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', done);
    handle.addEventListener('pointercancel', done);
  }

  private setInspector(open: boolean): void {
    this.inspectorOpen = open;
    localStorage.setItem('plc.inspOpen', open ? '1' : '0');
    this.requestUpdate();
  }

  private setSideCollapsed(collapsed: boolean): void {
    this.sideCollapsed = collapsed;
    localStorage.setItem('plc.sideCollapsed', collapsed ? '1' : '0');
    this.requestUpdate();
  }

  /** The workbench — Program activity's whole body. */
  private workbench(): TemplateResult {
    const tab = this.tabs.find((t) => t.key === this.activeTab);
    return html`
      ${this.ctlOk === false ? this.backendBanner() : nothing}
      <div class="plc-workbench">
        ${
          this.sideCollapsed
            ? html`<div class="plc-side-col">
                <button
                  class="plc-colbtn"
                  title="show project explorer"
                  @click=${() => this.setSideCollapsed(false)}
                >
                  ▸
                </button>
                <span class="plc-collabel">explorer</span>
              </div>`
            : html`<aside class="plc-side tile-scroll" style="width:${this.sideW}px">
                  <button
                    class="plc-colbtn plc-side-hide"
                    title="collapse explorer"
                    @click=${() => this.setSideCollapsed(true)}
                  >
                    ◂
                  </button>
                  ${this.explorerTree()}
                </aside>
                <div
                  class="plc-rsz"
                  title="drag to resize the explorer"
                  @pointerdown=${(e: PointerEvent) => this.startResize(e, 'side')}
                ></div>`
        }
        <div class="plc-editor">
          <div class="plc-tabs">
            ${this.tabs.map((t) => this.tabChip(t))}
            ${!this.tabs.length ? html`<span class="plc-dim plc-tab-hint">open a POU, a library source, or globals from the explorer</span>` : nothing}
            <span class="spacer"></span>
            <button
              class="chip-btn"
              title=${this.inspectorOpen ? 'hide inspector' : 'show inspector'}
              @click=${() => this.setInspector(!this.inspectorOpen)}
            >
              ${this.inspectorOpen ? 'inspector ▸' : '◂ inspector'}
            </button>
          </div>
          ${tab?.kind === 'pou' ? this.editorKindBar(tab) : nothing}
          <div class="plc-edbody">${this.tabBody(tab)}</div>
        </div>
        ${
          this.inspectorOpen
            ? html`<div
                  class="plc-rsz"
                  title="drag to resize the inspector"
                  @pointerdown=${(e: PointerEvent) => this.startResize(e, 'insp')}
                ></div>
                <aside class="plc-insp tile-scroll" style="width:${this.inspW}px">
                  <button
                    class="plc-colbtn plc-side-hide"
                    title="collapse inspector"
                    @click=${() => this.setInspector(false)}
                  >
                    ▸
                  </button>
                  ${this.inspectorBody(tab)}
                </aside>`
            : html`<div class="plc-side-col">
                <button
                  class="plc-colbtn"
                  title="show inspector"
                  @click=${() => this.setInspector(true)}
                >
                  ◂
                </button>
                <span class="plc-collabel">inspector</span>
              </div>`
        }
      </div>
    `;
  }

  private tabChip(t: EditorTab): TemplateResult {
    const label =
      t.kind === 'globals'
        ? 'globals'
        : t.kind === 'devices'
          ? 'devices'
          : t.kind === 'lib'
            ? `${t.key}.st`
            : (this.project.fbd.pous.find((p) => p.id === t.key)?.name ?? t.key);
    const kind =
      t.editor === 'devices'
        ? 'DEV'
        : t.editor === 'fbd'
          ? 'FBD'
          : t.editor === 'st' || t.editor === 'lib'
            ? 'ST'
            : t.editor === 'curve'
              ? 'Curve'
              : t.editor === 'tune'
                ? 'Tune'
                : 'VAR';
    const tabIcon =
      t.kind === 'globals'
        ? 'braces'
        : t.kind === 'devices'
          ? 'cpu'
          : t.kind === 'lib'
            ? 'code'
            : 'boxes';
    return html`<span
        class="plc-tab ${this.activeTab === t.key ? 'active' : ''}"
        title=${`${label} — ${kind}`}
        @click=${() => this.activateTab(t)}
      >
        ${icon(tabIcon)} ${label} <span class="plc-tab-kind">${kind}</span></span
      ><button
        class="plc-tab-x"
        title="close tab"
        @click=${(e: Event) => {
          e.stopPropagation();
          this.closeTab(t.key);
        }}
      >
        ✕
      </button>`;
  }

  /** per-tab editor-kind switcher for POU documents. */
  private editorKindBar(tab: EditorTab): TemplateResult {
    const kinds: { id: EditorTab['editor']; label: string; icon: string }[] = [
      { id: 'fbd', label: 'FBD', icon: 'workflow' },
      { id: 'st', label: 'ST', icon: 'code' },
    ];
    return html`<div class="plc-edkind">
      ${kinds.map(
        (k) =>
          html`<button
            class="chip-btn ${tab.editor === k.id ? 'active' : ''}"
            title=${`switch this document to the ${k.label} editor`}
            @click=${() => {
              tab.editor = k.id;
              this.requestUpdate();
            }}
          >
            ${icon(k.icon)} ${k.label}
          </button>`,
      )}
    </div>`;
  }

  private tabBody(tab?: EditorTab): TemplateResult {
    if (!tab) {
      return html`<div class="plc-dim plc-edempty">
        <p>No document open.</p>
        <p>
          Click a POU (program organization unit — a program, function block or function) in the
          explorer to open its function-block diagram, or use <b>+PRG</b> / <b>+FB</b> /
          <b>+FN</b> to create one. Each POU opens as a tab — switch its editor between FBD and ST
          above. Temperature profiles and autotune are properties of individual FBD blocks:
          double-click one (or right-click → Edit) to open its editor.
        </p>
      </div>`;
    }
    switch (tab.editor) {
      case 'fbd':
        return this.fbdPane();
      case 'st':
        return this.stEditorArea();
      case 'curve':
        return this.curveEditor();
      case 'tune':
        return this.tuneEditor();
      case 'lib':
        return this.libEditor(tab.key);
      case 'globals':
        return this.globalsDetail();
      case 'devices':
        return this.devicesDoc();
    }
  }

  /** Inspector — context panel for the active document. POU tabs get
      the full properties editor; library/globals get a summary. */
  private inspectorBody(tab?: EditorTab): TemplateResult {
    if (!tab) {
      return html`<p class="plc-dim">Nothing selected — open a document to inspect it.</p>`;
    }
    if (tab.kind === 'pou') {
      return this.selPouDetail();
    }
    if (tab.kind === 'lib') {
      const src = this.project.stSources[tab.key] ?? '';
      return html`
        <h3>${tab.key}.st <span class="plc-dim">library source</span></h3>
        <p class="plc-dim">${src.length} B attached to the project.</p>
        <button
          class="chip-btn"
          title="detach this library source from the project"
          @click=${() => this.detachSource(tab.key)}
        >
          detach
        </button>
      `;
    }
    if (tab.kind === 'devices') {
      const n = this.project.fbd.pous
        .flatMap((p) => p.networks)
        .flatMap((x) => x.blocks)
        .filter((b) => b.kind === 'device').length;
      return html`<p class="plc-dim">
        devices — ${n} device block(s) in the project. Pick a target POU in the document and add bus
        terminals, entities, or catalog devices into it.
      </p>`;
    }
    return html`<p class="plc-dim">globals — VAR_GLOBAL block shared by every POU.</p>`;
  }

  // ---- bottom dock: problems / watch / events (Program + Debug) -------

  private dock(): TemplateResult | typeof nothing {
    /* the dock is shared by Program and Debug — Configure has no
       problems/watch surface to pin it to */
    if (this.activity === 'configure') return nothing;
    const diags = this.diags?.length ?? 0;
    const tabs: { id: DockTab; label: string; icon: string }[] = [
      { id: 'problems', label: `Problems${diags ? ` (${diags})` : ''}`, icon: 'triangle-alert' },
      { id: 'watch', label: 'Watch', icon: 'eye' },
      { id: 'events', label: 'Events', icon: 'bell' },
    ];
    return html`
      <div class="plc-dock">
        <div class="plc-dock-tabs">
          ${tabs.map(
            (t) =>
              html`<button
                class="plc-dock-tab ${this.dockTab === t.id && this.dockOpen ? 'active' : ''}"
                title=${this.dockTab === t.id && this.dockOpen ? `collapse the ${t.label} dock` : `open the ${t.label} dock`}
                @click=${() => {
                  if (this.dockTab === t.id) this.dockOpen = !this.dockOpen;
                  else {
                    this.dockTab = t.id;
                    this.dockOpen = true;
                  }
                }}
              >
                ${icon(t.icon)} ${t.label}
              </button>`,
          )}
          <span class="spacer"></span>
          <button
            class="chip-btn"
            title=${this.dockOpen ? 'collapse dock' : 'expand dock'}
            @click=${() => {
              this.dockOpen = !this.dockOpen;
            }}
          >
            ${this.dockOpen ? '▾' : '▴'}
          </button>
        </div>
        ${this.dockOpen ? html`<div class="plc-dock-body">${this.dockBody()}</div>` : nothing}
      </div>
    `;
  }

  private dockBody(): TemplateResult {
    switch (this.dockTab) {
      case 'problems':
        return this.diags
          ? this.diagRows()
          : html`<p class="plc-dim">no problems — run check to compile.</p>`;
      case 'watch':
        return this.watchPane();
      case 'events':
        return this.mergedEvents();
    }
  }

  /** compile diagnostic rows — the dock's Problems tab. */
  private diagRows(): TemplateResult {
    return html`
      <div class="plc-diags tile-scroll">
        ${(this.diags ?? []).map(
          (d) => html`
            <div class="plc-diag ${d.severity}" @click=${() => this.onDiagClick(d)}>
              <span class="plc-diag-sev"
                >${d.severity === 'error' ? '✕' : d.severity === 'warning' ? '!' : '·'}</span
              >
              <span class="plc-diag-code">${d.code}</span>
              <span
                >${d.file ? `${d.file}${d.line ? `:${d.line}:${d.col}` : ''}` : d.fbd ? `fbd net ${d.fbd.sheet + 1} node ${d.fbd.node}` : ''}</span
              >
              <span class="plc-diag-msg">${d.message}</span>
            </div>
          `,
        )}
      </div>
    `;
  }

  /** apply the current check diags to the ST editor's lint markers. */
  private applyEditorDiags(): void {
    const ed = this.querySelector<StEditor>('st-editor');
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou) ?? this.project.fbd.pous[0];
    if (!ed || !pou) return;
    const src = this.project.stSources[pou.name] ?? '';
    ed.setDiags(this.diags ? diagsForFile(this.diags, `${pou.name}.st`, src) : []);
  }

  protected updated(): void {
    if (this.pane === 'st') this.applyEditorDiags();
    this.mountSectionTiles();
    if (this.inputDlg && !this._inputDlgFocused) {
      this._inputDlgFocused = true;
      void this.updateComplete.then(() => {
        const inp = this.renderRoot.querySelector<HTMLInputElement>('.plc-inputdlg-in');
        inp?.focus();
        inp?.select();
      });
    }
    if (!this.inputDlg) this._inputDlgFocused = false;
    if (this.confirmDlg && !this._confirmDlgFocused) {
      this._confirmDlgFocused = true;
      void this.updateComplete.then(() =>
        this.renderRoot.querySelector<HTMLElement>('.plc-confirm-ok')?.focus(),
      );
    }
    if (!this.confirmDlg) this._confirmDlgFocused = false;
    /* prune tabs whose document vanished (deleted POU, detached
       source, project reload) */
    const valid = new Set<string>([
      '__globals',
      '__devices',
      ...this.project.fbd.pous.map((p) => p.id),
      ...Object.keys(this.project.stSources),
    ]);
    const before = this.tabs.length;
    this.tabs = this.tabs.filter((t) => valid.has(t.key));
    if (this.tabs.length !== before && !this.tabs.some((t) => t.key === this.activeTab))
      this.activeTab = this.tabs[0]?.key;
    /* fresh compile errors surface the Problems dock automatically */
    const errs = this.diags?.filter((d) => d.severity === 'error').length ?? 0;
    if (errs > this.prevErrCount) {
      this.dockTab = 'problems';
      this.dockOpen = true;
    }
    this.prevErrCount = errs;
    this.publishPlcState();
  }

  private prevErrCount = 0;
  private lastPlcStateJson = '';

  /** Publish a `plc-state` summary for the shell status strip —
      emitted whenever the payload actually changes. */
  private publishPlcState(): void {
    const p = this.prog;
    const state: PlcStatePayload = {
      project: this.project.fbd.project,
      projectRoot: this.projInfo?.root,
      runState: p ? ((['stopped', 'running', 'fault'] as const)[p.state] ?? 'stopped') : undefined,
      epoch: p?.epoch !== undefined ? Number(p.epoch) : undefined,
      version: p?.version,
      forces: this.forces?.length ?? p?.forceCount ?? 0,
      alarms: this.alarms?.filter((a) => a.state !== 0 && a.state !== 3).length ?? 0,
      errors: this.prevErrCount,
      pous: this.project.fbd.pous.map((x) => ({ id: x.id, name: x.name, kind: x.kind })),
      tab: this.activeTab,
    };
    const json = JSON.stringify(state, (_k, v) => (typeof v === 'bigint' ? Number(v) : v));
    if (json === this.lastPlcStateJson) return;
    this.lastPlcStateJson = json;
    this.dispatchEvent(
      new CustomEvent<PlcStatePayload>('plc-state', {
        detail: state,
        bubbles: true,
        composed: true,
      }),
    );
  }

  // ---- public API — used by the shell status strip and ⌘K palette ----

  /** Navigate activities/sections (Program panes map to editor tabs). */
  navigate(activity: Activity, pane: Pane): void {
    this.gotoActivity(activity, pane);
  }

  /** Open the bottom dock on a tab (or close it). */
  openDock(tab?: DockTab): void {
    if (tab) this.dockTab = tab;
    this.dockOpen = tab !== undefined;
    this.requestUpdate();
  }

  /** Open a POU's editor tab by name (defaults to FBD). */
  openEditor(name: string, editor: EditorTab['editor'] = 'fbd'): void {
    const pou = this.project.fbd.pous.find((p) => p.name === name || p.id === name);
    if (pou) {
      this.gotoActivity('program', 'explorer');
      this.openTab(pou.id, editor);
    }
  }

  /** Add a catalog key to the watch list and reveal the Watch dock. */
  watchKey(name: string): void {
    if (!this.watchExprs.includes(name)) {
      this.watchExprs.push(name);
      this.save();
    }
    this.dockTab = 'watch';
    this.dockOpen = true;
    this.requestUpdate();
  }

  /** Named IDE commands for the command palette. */
  command(name: string): void {
    switch (name) {
      case 'check':
        void this.onCheck();
        break;
      case 'deploy':
        void this.onBuildDeploy();
        break;
      case 'start':
        this.ctlOp('start', () => this.ctl.progStart());
        break;
      case 'stop':
        this.ctlOp('stop', () => this.ctl.progStop());
        break;
      case 'rollback':
        this.ctlOp('rollback', () => this.ctl.progRollback());
        break;
      case 'refresh':
        void this.refreshCtl();
        break;
      case 'new-program':
        this.onNewPou('program');
        break;
      case 'new-fb':
        this.onNewPou('function_block');
        break;
      case 'new-fn':
        this.onNewPou('function');
        break;
    }
  }

  /** Mount the re-homed rail tiles into tile sections (commissioning /
      diagnostics / explore). Elements get the shared `hub` like the
      old shell overlay did. */
  private tileSeq = 0;
  private mountSectionTiles(): void {
    const tags = SECTION_TILES[this.pane];
    const host = this.querySelector<HTMLElement>('.plc-tiles');
    if (!tags || !host) return;
    const seq = ++this.tileSeq;
    void Promise.all(tags.map(ensureTileTag)).then(() => {
      if (seq !== this.tileSeq || !SECTION_TILES[this.pane] || !this.isConnected) return;
      const fresh = this.querySelector<HTMLElement>('.plc-tiles');
      if (!fresh) return;
      fresh.replaceChildren(
        ...tags.map((tag) => {
          const el = document.createElement(tag) as HTMLElement & { hub?: DataHub };
          el.hub = this.hub;
          return el;
        }),
      );
    });
  }

  /** jump to the offending source: st pane on the file's POU, or the fbd network. */
  private async onDiagClick(d: CompileDiag): Promise<void> {
    if (d.file) {
      const name = d.file.replace(/\.st$/, '');
      const pou = this.project.fbd.pous.find((p) => p.name === name);
      if (pou) {
        this.selPou = pou.id;
        this.gotoActivity('program', 'st');
        if (d.offset !== undefined) {
          await this.updateComplete;
          const src = this.project.stSources[pou.name] ?? '';
          this.querySelector<StEditor>('st-editor')?.jumpTo(byteToOffset(src, d.offset));
        }
      }
    } else if (d.fbd) {
      // Prov::Fbd{sheet} is the network index inside its pou; find the
      // pou whose that network holds the flagged node id.
      const pou = this.project.fbd.pous.find((p) =>
        p.networks[d.fbd!.sheet]?.blocks.some((b) => b.id === d.fbd!.node),
      );
      if (pou) {
        this.selPou = pou.id;
        this.selNet = d.fbd.sheet;
        this.gotoActivity('program', 'fbd');
      }
    }
  }

  /** commit any debounced st-editor edits before they can be lost
      (pane unmount) or missed (compile reads stSources, not the DOM) */
  private flushStEditors(): void {
    this.querySelectorAll('st-editor').forEach((ed) =>
      (ed as HTMLElement & { flushPending?: () => void }).flushPending?.(),
    );
  }

  /** run `tplcc check` through the /ws compile meta-op; results land in the diags strip. */
  private async onCheck(): Promise<void> {
    if (this.compiling) return;
    this.compiling = true;
    this.flushStEditors();
    try {
      await this.ensureLibSources();
      const r = await compileProject(this.ctl, this.project);
      this.diags = r.diags;
      this.compileStatus = { ok: r.ok, errors: r.errors, at: Date.now() };
      this.flash(r.ok ? 'check ok' : `${r.errors} error(s)`);
    } catch (e) {
      this.flash(`check failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.compiling = false;
    }
  }

  private paneBody(): TemplateResult {
    switch (this.pane) {
      // ---- Program — unreachable: program renders workbench(), kept
      //      in the union so Pane stays the closed section-id type.
      case 'explorer':
      case 'st':
      case 'fbd':
      case 'curves':
      case 'devices':
        return this.workbench();
      // ---- Configure
      case 'project':
        return this.projectPane();
      case 'target':
        return this.targetSection();
      case 'discovery':
        return this.discoverySection();
      case 'homeassistant':
        return this.homeassistantSection();
      case 'iomap':
        return this.iomapSection();
      case 'tasks':
        return this.tasksPane();
      case 'libraries':
        return this.librariesSection();
      case 'services':
        this.ensureMqttTimer();
        return this.servicesSection();
      case 'commissioning':
        return this.tilesSection('Commissioning');
      // ---- Debug
      case 'run':
        return this.runSection();
      case 'tasksrt':
        return this.tasksRtSection();
      case 'watch':
        return this.watchPane();
      case 'events':
      case 'alarms':
        /* 'alarms' folded into 'events' (Events & Alarms) — kept in the
           Pane union so stale lastPane/coerced values still resolve */
        this.ensureMqttTimer();
        this.ensureTrendTimer();
        return this.eventsPane();
      case 'ioimage':
        this.ensureImageTimer();
        return this.ioImageSection();
      case 'diagnostics':
        return this.tilesSection('Diagnostics');
      case 'simulate':
        return this.simulateSection();
      case 'explore':
        return this.tilesSection('Explore');
    }
  }

  // ---- explorer ------------------------------------------------------

  /** The workbench sidebar tree — POUs, networks, globals, tasks,
      libraries. Clicks open editor tabs instead of switching panes. */
  private explorerTree(): TemplateResult {
    const fbd = this.project.fbd;
    const sel = this.selPou;
    return html`
      <div class="plc-tree">
        <div
          class="plc-tree-head plc-tree-proj"
          title="the open project — select or create another from the top bar"
          @contextmenu=${(e: MouseEvent) => this.projectMenu(e)}
        >
          ${icon('folder')}
          <span class="plc-tree-projname">${this.projInfo?.name ?? fbd.project}</span>
          <span class="plc-dim plc-tree-proot"
            >${this.projInfo ? this.projInfo.root : 'browser-local — no workspace'}</span
          >
        </div>
        <div class="plc-tree-head">
          ${icon('boxes')}<span
            title="Program Organization Units — the programs, function blocks and functions your application is built from (IEC 61131-3)"
            >POUs</span
          >
          <button
            class="chip-btn"
            title="add a Program — top-level cyclic logic, bound to a task and run every scan"
            @click=${() => this.onNewPou('program')}
          >
            +PRG
          </button>
          <button
            class="chip-btn"
            title="add a Function Block — reusable stateful logic with its own memory (timers, counters, edge detection)"
            @click=${() => this.onNewPou('function_block')}
          >
            +FB
          </button>
          <button
            class="chip-btn"
            title="add a Function — stateless reusable logic; same inputs always give the same output"
            @click=${() => this.onNewPou('function')}
          >
            +FN
          </button>
        </div>
        ${fbd.pous.map(
          (pou) => html`
            <div
              class="plc-tree-pou ${sel === pou.id ? 'sel' : ''}"
              title="${pou.kind === 'program' ? 'program — top-level cyclic logic' : pou.kind === 'function_block' ? 'function block — stateful reusable logic' : 'function — stateless reusable logic'} — click to edit, right-click for actions"
              @click=${() => {
                this.selNet = 0;
                this.openTab(pou.id, 'fbd');
              }}
              @contextmenu=${(e: MouseEvent) => this.pouMenu(e, pou)}
            >
              ${icon(pou.kind === 'program' ? 'boxes' : pou.kind === 'function_block' ? 'workflow' : 'code')}
              <span class="plc-kind"
                >${pou.kind === 'program' ? 'PRG' : pou.kind === 'function_block' ? 'FB' : 'FUN'}</span
              >
              ${pou.name}
            </div>
            ${
              sel === pou.id
                ? pou.networks.map(
                    (n, i) => html`
                      <div
                        class="plc-tree-net ${this.selNet === i ? 'sel' : ''}"
                        title="network — one sheet/rung of wired blocks inside the POU, executed top to bottom"
                        @click=${() => {
                          this.selNet = i;
                          this.openTab(pou.id, 'fbd');
                        }}
                        @contextmenu=${(e: MouseEvent) => this.netMenu(e, pou, i)}
                      >
                        net ${i + 1}${n.label ? ` · ${n.label}` : ''}
                        <span class="plc-dim">(${n.blocks.length}b ${n.wires.length}w)</span>
                      </div>
                    `,
                  )
                : nothing
            }
          `,
        )}
        <div
          class="plc-tree-pou ${this.selPou === '__globals' ? 'sel' : ''}"
          title="global variables — declared once, visible to every POU in the project"
          @click=${() => this.openTab('__globals', 'globals')}
          @contextmenu=${(e: MouseEvent) => this.globalsMenu(e)}
        >
          ${icon('braces')} <span class="plc-kind">VAR</span> globals
        </div>
        ${
          fbd.tasks.length
            ? html`<div class="plc-tree-head">${icon('timer')}<span>Tasks</span></div>
                ${fbd.tasks.map(
                  (t, ti) =>
                    html`<div
                      class="plc-tree-net"
                      title="task ${t.name} — ${t.period_ns / 1e6}ms period"
                      @click=${() => this.gotoActivity('configure', 'tasks')}
                      @contextmenu=${(e: MouseEvent) => this.taskMenu(e, ti)}
                    >
                      ${t.name} <span class="plc-dim">${t.period_ns / 1e6}ms</span>
                    </div>`,
                )}`
            : nothing
        }
        <div class="plc-tree-head">
          ${icon('book-open')}<span>Libraries</span>
          <label
            class="chip-btn"
            title="attach a .st source file manually — installed libraries are added automatically when the project uses them"
          >
            + .st
            <input
              type="file"
              accept=".st,text/plain"
              hidden
              @change=${(e: Event) => this.onAttachLibrary(e)}
            />
          </label>
        </div>
        ${this.libraryRows()}
      </div>
    `;
  }

  /** Attached library sources — stSources that aren't a POU of the same
      name — shared by the Explorer tree and Configure → Libraries. */
  private libraryRows(): TemplateResult {
    const pouNames = new Set(this.project.fbd.pous.map((p) => p.name.toUpperCase()));
    const libs = Object.keys(this.project.stSources).filter(
      (n) => this.project.stSources[n]!.trim() && !pouNames.has(n.toUpperCase()),
    );
    if (!libs.length) {
      return html`<p class="plc-dim">
        no library sources yet — they appear automatically when the project uses an
        installed-library block, or attach one with + .st.
      </p>`;
    }
    return html`${libs.map(
      (n) =>
        html`<div
          class="plc-tree-net plc-tree-lib"
          @click=${() => {
            this.gotoActivity('program', 'explorer');
            this.openTab(n, 'lib');
          }}
          @contextmenu=${(e: MouseEvent) => this.libraryMenu(e, n)}
        >
          ${icon('code')} ${n} <span class="plc-dim">${this.project.stSources[n]!.length} B</span>
          <button class="chip-btn" title="detach source" @click=${() => this.detachSource(n)}>
            ✕
          </button>
        </div>`,
    )}`;
  }

  // ---- explorer context menus -------------------------------------------

  private projectMenu(e: MouseEvent): void {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Select / create project…',
        title: 'open the project picker — switch workspace, open or scaffold a new project',
        action: () => this.openProjectPicker(),
      },
      {
        label: 'Project settings…',
        title: 'open Configure → Project (manifest, sources, UI document)',
        action: () => this.gotoActivity('configure', 'project'),
      },
    ]);
  }

  private pouMenu(e: MouseEvent, pou: Pou): void {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Open FBD',
        title: `open ${pou.name} in the function-block diagram editor`,
        action: () => {
          this.selNet = 0;
          this.openTab(pou.id, 'fbd');
        },
      },
      {
        label: 'Open ST source',
        title: `open ${pou.name}'s structured-text source`,
        action: () => void this.openStSource(pou.name),
      },
      { sep: true },
      {
        label: 'Duplicate POU',
        title: `deep-copy ${pou.name} — networks, blocks, wires and ST source — as ${pou.name}_copy`,
        action: () => this.duplicatePou(pou),
      },
      {
        label: 'Rename…',
        title: `rename ${pou.name} — updates call sites in ST sources and task bindings`,
        action: () => this.renamePouItem(pou),
      },
      { sep: true },
      {
        label: 'Delete POU',
        danger: true,
        title: `remove ${pou.name}, its ST source and its task bindings — cannot be undone`,
        action: () => this.onDelPou(pou),
      },
    ]);
  }

  private netMenu(e: MouseEvent, pou: Pou, i: number): void {
    e.preventDefault();
    const n = pou.networks[i]!;
    showContextMenu(e.clientX, e.clientY, [
      {
        label: `Open net ${i + 1}`,
        title: `switch to network ${i + 1}${n.label ? ` (${n.label})` : ''} — ${n.blocks.length} blocks, ${n.wires.length} wires`,
        action: () => {
          this.selNet = i;
          this.openTab(pou.id, 'fbd');
        },
      },
      {
        label: 'Move earlier',
        title: 'run this network before the previous one',
        disabled: i === 0,
        action: () => {
          this.selNet = i;
          this.moveNetwork(pou, -1);
        },
      },
      {
        label: 'Move later',
        title: 'run this network after the next one',
        disabled: i >= pou.networks.length - 1,
        action: () => {
          this.selNet = i;
          this.moveNetwork(pou, 1);
        },
      },
      { sep: true },
      {
        label: 'Add FBD network',
        title: 'append a new function-block diagram network to this POU',
        action: () => this.addNetwork(pou, 'fbd'),
      },
      {
        label: 'Add LD network',
        title: 'append a new ladder-diagram network to this POU',
        action: () => this.addNetwork(pou, 'ld'),
      },
      { sep: true },
      {
        label: 'Delete network',
        danger: true,
        title: 'remove this network and all its blocks/wires — cannot be undone',
        action: () => this.delNetwork(pou, i),
      },
    ]);
  }

  private globalsMenu(e: MouseEvent): void {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Open globals',
        title: 'open the VAR_GLOBAL table — shared variables visible to every POU',
        action: () => this.openTab('__globals', 'globals'),
      },
      {
        label: 'Add variable…',
        title: 'open globals and append a new VAR_GLOBAL entry',
        action: () => {
          this.openTab('__globals', 'globals');
          this.addGlobalVar();
        },
      },
    ]);
  }

  private taskMenu(e: MouseEvent, i: number): void {
    e.preventDefault();
    const t = this.project.fbd.tasks[i];
    if (!t) return;
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Open Tasks settings',
        title: `edit ${t.name} — period ${t.period_ns / 1e6}ms, priority ${t.priority}, bound programs`,
        action: () => this.gotoActivity('configure', 'tasks'),
      },
      {
        label: 'Delete task',
        danger: true,
        title: `remove ${t.name} — its programs stop being scheduled`,
        action: () => this.delTask(i),
      },
    ]);
  }

  private libraryMenu(e: MouseEvent, name: string): void {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Open source',
        title: `open ${name} in the ST editor`,
        action: () => {
          this.gotoActivity('program', 'explorer');
          this.openTab(name, 'lib');
        },
      },
      {
        label: 'Detach source',
        danger: true,
        title: `remove ${name} from the project — blocks using it will no longer resolve`,
        action: () => this.detachSource(name),
      },
    ]);
  }

  /** Deep-copy a POU — networks, blocks, wires, annotations and its ST
      source — under `<name>_copy` (suffixed until unique). Node ids are
      remapped so they stay unique inside the new POU. */
  private duplicatePou(pou: Pou): void {
    const fbd = this.project.fbd;
    const base = `${pou.name}_copy`;
    let name = base;
    for (let n = 2; fbd.pous.some((p) => p.name.toUpperCase() === name.toUpperCase()); n++)
      name = `${base}${n}`;
    const clone = structuredClone(pou) as Pou;
    clone.id = name;
    clone.name = name;
    /* ids come from one per-POU counter — find its ceiling, then remap
       every node id in the clone through a single old→new map */
    let next = 1;
    for (const net of pou.networks)
      for (const coll of [net.blocks, net.wires, net.comments, net.labels, net.jumps, net.returns])
        for (const node of coll) next = Math.max(next, (node as { id: number }).id + 1);
    const remap = new Map<number, number>();
    const nid = (old: number): number => {
      let v = remap.get(old);
      if (v === undefined) {
        v = next++;
        remap.set(old, v);
      }
      return v;
    };
    for (const net of clone.networks) {
      for (const b of net.blocks) b.id = nid(b.id);
      for (const w of net.wires) {
        const src = w.src.block;
        const dsts = w.dsts.map((d) => ({ block: d.block, port: d.port }));
        w.id = nid(w.id);
        w.src = { block: remap.get(src)!, port: w.src.port };
        w.dsts = dsts.map((d) => ({ block: remap.get(d.block)!, port: d.port }));
      }
      for (const a of net.assocs) a.dst.block = remap.get(a.dst.block)!;
      for (const c of net.comments) c.id = nid(c.id);
      for (const l of net.labels) l.id = nid(l.id);
      for (const j of net.jumps) j.id = nid(j.id);
      for (const r of net.returns) r.id = nid(r.id);
    }
    const at = fbd.pous.indexOf(pou);
    fbd.pous.splice(at < 0 ? fbd.pous.length : at + 1, 0, clone);
    if (this.project.stSources[pou.name] !== undefined)
      this.project.stSources[name] = this.project.stSources[pou.name]!;
    this.selPou = name;
    this.selNet = 0;
    this.openTab(name, 'fbd');
    this.save();
    this.status = `duplicated ${pou.name} → ${name}`;
  }

  /** Rename a POU project-wide — same semantics as the ST-editor rename:
      stSources keys + call sites, fbd name, task program bindings. */
  private renamePouItem(pou: Pou): void {
    const nw = window.prompt(`Rename '${pou.name}' to:`, pou.name);
    if (!nw || nw === pou.name || !/^[A-Za-z_]\w*$/.test(nw)) return;
    if (this.project.fbd.pous.some((p) => p !== pou && p.name.toUpperCase() === nw.toUpperCase())) {
      this.status = `rename failed — '${nw}' already exists`;
      return;
    }
    const r = renamePou(this.stNavWorld(), pou.name, nw);
    this.project.stSources = r.stSources;
    for (const p of this.project.fbd.pous)
      if (p.name.toUpperCase() === pou.name.toUpperCase()) p.name = nw;
    for (const tk of this.project.fbd.tasks ?? []) {
      const progs = (tk as { programs?: string[] }).programs;
      if (progs)
        for (let i = 0; i < progs.length; i++)
          if (progs[i]!.toUpperCase() === pou.name.toUpperCase()) progs[i] = nw;
    }
    this.save();
    this.status = `renamed ${pou.name} → ${nw}`;
  }

  private delNetwork(pou: Pou, i: number): void {
    if (i < 0 || i >= pou.networks.length) return;
    pou.networks.splice(i, 1);
    /* keep selNet on the same network — indices above the deleted one
       shift down; clamp into range (a POU may end up with zero nets) */
    if (i < this.selNet) this.selNet--;
    this.selNet = Math.max(0, Math.min(this.selNet, pou.networks.length - 1));
    this.save();
  }

  private selPouDetail(): TemplateResult {
    if (this.selPou === '__globals') return this.globalsDetail();
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou);
    if (!pou) return html`<p class="plc-dim">Select a POU, or create one.</p>`;
    return html`
      <h3>
        ${pou.name} <span class="plc-dim">${pou.kind}</span>
        <button
          class="chip-btn"
          title="delete this POU and detach its ST source"
          @click=${() => this.onDelPou(pou)}
        >
          delete pou
        </button>
      </h3>
      ${
        pou.kind === 'function'
          ? html`<div class="plc-dim">
              return type
              <input
                class="fbd-in"
                .value=${pou.ret_ty ?? 'REAL'}
                @change=${(e: Event) => {
                  pou.ret_ty = (e.target as HTMLInputElement).value.trim() || 'REAL';
                  this.save();
                  this.requestUpdate();
                }}
              />
            </div>`
          : nothing
      }
      <h4>
        interface
        <button
          class="chip-btn"
          title="add an interface variable to this POU"
          @click=${() => this.addIfaceVar(pou)}
        >
          + var
        </button>
      </h4>
      <table class="plc-table">
        <thead>
          <tr>
            <th>name</th>
            <th>kind</th>
            <th>type</th>
            <th>init</th>
            <th>at</th>
            <th>retain</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${pou.interface.map(
            (v, vi) => html`
              <tr>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.name}
                    @change=${(e: Event) =>
                      this.editIfaceVar(pou, vi, { name: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <select
                    .value=${v.kind}
                    @change=${(e: Event) =>
                      this.editIfaceVar(pou, vi, {
                        kind: (e.target as HTMLSelectElement).value as IfaceKind,
                      })}
                  >
                    ${IFACE_KINDS.map((k) => html`<option value=${k}>${k}</option>`)}
                  </select>
                </td>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.type}
                    @change=${(e: Event) =>
                      this.editIfaceVar(pou, vi, { type: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.init ?? ''}
                    @change=${(e: Event) =>
                      this.editIfaceVar(pou, vi, { init: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.at ?? ''}
                    @change=${(e: Event) =>
                      this.editIfaceVar(pou, vi, { at: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    .checked=${v.retain === true}
                    @change=${(e: Event) =>
                      this.editIfaceVar(pou, vi, {
                        retain: (e.target as HTMLInputElement).checked || undefined,
                      })}
                  />
                </td>
                <td>
                  <button
                    class="chip-btn"
                    title="remove this interface variable"
                    @click=${() => this.delIfaceVar(pou, vi)}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            `,
          )}
        </tbody>
      </table>
    `;
  }

  private onDelPou(pou: Pou): void {
    const fbd = this.project.fbd;
    fbd.pous = fbd.pous.filter((p) => p.id !== pou.id);
    delete this.project.stSources[pou.name];
    for (const t of fbd.tasks) t.programs = t.programs.filter((n) => n !== pou.name);
    this.selPou = fbd.pous[0]?.id ?? '';
    this.save();
  }

  private addIfaceVar(pou: Pou): void {
    let n = pou.interface.length + 1;
    while (pou.interface.some((v) => v.name === `var${n}`)) n++;
    pou.interface.push({ name: `var${n}`, kind: 'var', type: 'INT' });
    this.save();
  }

  private delIfaceVar(pou: Pou, i: number): void {
    pou.interface.splice(i, 1);
    this.save();
  }

  private editIfaceVar(pou: Pou, i: number, patch: Partial<IfaceVar>): void {
    Object.assign(pou.interface[i]!, patch);
    this.save();
  }

  // ---- globals ---------------------------------------------------------

  /** VAR_GLOBAL table — same columns as a POU interface, kind forced
      to var_global; emits a `g.<name>` symbol in the compiled package. */
  private globalsDetail(): TemplateResult {
    const gvars = this.project.fbd.global_vars;
    return html`
      <h3>globals <span class="plc-dim">VAR_GLOBAL</span></h3>
      <p class="plc-dim">
        Shared variables visible to every POU. Located globals carry an
        <code>at</code> process-image address.
      </p>
      <h4>
        variables
        <button
          class="chip-btn"
          title="add a VAR_GLOBAL variable shared by all POUs"
          @click=${this.addGlobalVar}
        >
          + var
        </button>
      </h4>
      <table class="plc-table">
        <thead>
          <tr>
            <th>name</th>
            <th>type</th>
            <th>init</th>
            <th>at</th>
            <th>retain</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${gvars.map(
            (v, vi) => html`
              <tr>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.name}
                    @change=${(e: Event) =>
                      this.editGlobalVar(vi, { name: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.type}
                    @change=${(e: Event) =>
                      this.editGlobalVar(vi, { type: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.init ?? ''}
                    @change=${(e: Event) =>
                      this.editGlobalVar(vi, { init: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    class="fbd-in"
                    list="plc-sig-names"
                    .value=${v.at ?? ''}
                    placeholder="%MW0 / %QX0.0"
                    @change=${(e: Event) =>
                      this.editGlobalVar(vi, { at: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    .checked=${v.retain === true}
                    @change=${(e: Event) =>
                      this.editGlobalVar(vi, {
                        retain: (e.target as HTMLInputElement).checked || undefined,
                      })}
                  />
                </td>
                <td>
                  <button
                    class="chip-btn"
                    title="remove this global variable"
                    @click=${() => this.delGlobalVar(vi)}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            `,
          )}
          ${
            gvars.length
              ? nothing
              : html`<tr>
                  <td colspan="6" class="plc-dim">No globals — add shared variables here.</td>
                </tr>`
          }
        </tbody>
      </table>
    `;
  }

  private addGlobalVar(): void {
    const gv = this.project.fbd.global_vars;
    let n = gv.length + 1;
    while (gv.some((v) => v.name === `gVar${n}`)) n++;
    gv.push({ name: `gVar${n}`, kind: 'var_global', type: 'INT' });
    this.save();
  }

  private delGlobalVar(i: number): void {
    this.project.fbd.global_vars.splice(i, 1);
    this.save();
  }

  private editGlobalVar(i: number, patch: Partial<IfaceVar>): void {
    const gv = this.project.fbd.global_vars;
    gv[i] = { ...gv[i]!, ...patch, kind: 'var_global' };
    this.save();
  }

  // ---- ST ------------------------------------------------------------

  /** ST editor for the selected POU — workbench editor area, no own
      tree (POU selection lives in the explorer sidebar / tab bar). */
  private stEditorArea(): TemplateResult {
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou) ?? this.project.fbd.pous[0];
    if (!pou) return html`<p class="plc-dim">No POU selected.</p>`;
    return html`
      <h3>
        ${pou.name} <span class="plc-dim">structured text</span>
        <span class="plc-dim plc-st-hint"
          >— click the left gutter to break when a line's variable changes (shift-click: custom
          expression); F12 goto · ⇧F12 usages · F2 rename</span
        >
      </h3>
      <st-editor
        class="plc-st-editor"
        .value=${this.project.stSources[pou.name] ?? ''}
        .symbols=${{
          pous: this.project.fbd.pous.map((p) => p.name),
          vars: pou.interface.map((v) => v.name),
        }}
        .world=${this.stNavWorld()}
        .pouName=${pou.name}
        .breakLines=${this.breakLinesFor(pou.name)}
        @change=${(e: CustomEvent<string>) => this.onStEdit(pou, e.detail)}
        @st-nav=${(e: CustomEvent<StNavEvent>) => this.onStNav(e)}
        @st-break=${(e: CustomEvent<{ line: number; custom?: boolean; text: string }>) =>
          this.onStBreak(pou.name, e.detail.line, e.detail.custom, e.detail.text)}
      ></st-editor>
      ${
        this.usagesPanel
          ? html`<div class="plc-usages">
              <div class="plc-usages-head">
                <b>${this.usagesPanel.list.length}</b> use(s) of
                <b>${this.usagesPanel.name}</b>
                <button
                  class="chip-btn"
                  title="close the usages panel"
                  @click=${() => (this.usagesPanel = undefined)}
                >
                  ✕
                </button>
              </div>
              ${this.usagesPanel.list.map(
                (u) =>
                  html`<div class="plc-usage" @click=${() => this.onUsageClick(u)}>
                    ${u.where.replace(/^st:/, '')}:${u.line}:${u.col}
                  </div>`,
              )}
            </div>`
          : nothing
      }
    `;
  }

  /** read/write view of an attached library .st source (no fbd POU). */
  private libEditor(name: string): TemplateResult {
    const src = this.project.stSources[name] ?? '';
    const mirror = this.project.fileMap?.[name];
    return html`
      <h3>
        ${name}.st
        <span class="plc-dim"
          >${mirror ? `↔ ${mirror} — edits write back to the project file` : 'library source'}</span
        >
      </h3>
      <st-editor
        class="plc-st-editor"
        .value=${src}
        .symbols=${{ pous: [], vars: [] }}
        .world=${this.stNavWorld()}
        .pouName=${name}
        .breakLines=${this.breakLinesFor(name)}
        @change=${(e: CustomEvent<string>) => {
          this.project.stSources[name] = e.detail;
          this.save();
          if (mirror) this.queueFileSync(name);
        }}
        @st-nav=${(e: CustomEvent<StNavEvent>) => this.onStNav(e)}
        @st-break=${(e: CustomEvent<{ line: number; custom?: boolean; text: string }>) =>
          this.onStBreak(name, e.detail.line, e.detail.custom, e.detail.text)}
      ></st-editor>
    `;
  }

  // ---- FBD -----------------------------------------------------------

  private fbdPane(): TemplateResult {
    this.ensureBusData();
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou);
    const net = pou?.networks[this.selNet];
    if (!pou || !net) {
      return this.project.fbd.pous.length === 0
        ? html`<p class="plc-dim">
            No POUs yet — add one with <b>+PRG</b>, <b>+FB</b> or <b>+FN</b> in the Explorer, or
            load a template / project.
          </p>`
        : html`<p class="plc-dim">Select a network in the explorer.</p>`;
    }
    return html`
      <div class="plc-fbd-pane">
        <div class="plc-fbd-head">
          <b>${pou.name}</b> · net ${this.selNet + 1} of
          ${pou.networks.length}${net.label ? ` — ${net.label}` : ''}
          <span class="spacer"></span>
          <button
            class="chip-btn"
            title="Move network earlier (runs first)"
            ?disabled=${this.selNet === 0}
            @click=${() => this.moveNetwork(pou, -1)}
          >
            ◀
          </button>
          <button
            class="chip-btn"
            title="Move network later (runs after)"
            ?disabled=${this.selNet >= pou.networks.length - 1}
            @click=${() => this.moveNetwork(pou, 1)}
          >
            ▶
          </button>
          <button
            class="chip-btn"
            title="add a new FBD network to this POU"
            @click=${() => this.addNetwork(pou, 'fbd')}
          >
            + fbd
          </button>
          <button
            class="chip-btn"
            title="add a new ladder-diagram network to this POU"
            @click=${() => this.addNetwork(pou, 'ld')}
          >
            + ld
          </button>
        </div>
        ${
          pou.kind === 'function'
            ? html`<div class="plc-dim">
                function ${pou.name} : ${pou.ret_ty ?? 'REAL'} — a var-out block named
                <b>${pou.name}</b> writes the return value; callers see it as the first output pin
              </div>`
            : nothing
        }
        ${
          net.kind === 'ld'
            ? html`<ld-canvas
                .pou=${pou}
                .netIndex=${this.selNet}
                .pous=${this.pousWithLibraries()}
                .values=${this.hub ? new Map(this.hub.values) : undefined}
                @change=${() => this.save()}
              ></ld-canvas>`
            : html`<fbd-canvas
                .pou=${pou}
                .netIndex=${this.selNet}
                .pous=${this.pousWithLibraries()}
                .values=${this.hub ? new Map(this.hub.values) : undefined}
                .diags=${this.diags}
                .libSources=${Object.values(this.project.stSources)}
                .catalog=${this.catGroups}
                .ioBindings=${projectIoBindingsEx(this.project)}
                .discoveredDevices=${this.discoveredDeviceSpecs()}
                @change=${() => this.save()}
                @need-libsrc=${(e: CustomEvent<{ lib: string; file: string }>) => this.onNeedLibSrc(e)}
                @edit-curve=${(e: CustomEvent<{ pou: Pou; netIndex: number; blockId: number }>) =>
                  this.onBlockEditCurve(e)}
                @edit-tune=${(e: CustomEvent<{ pou: Pou; netIndex: number; blockId: number }>) =>
                  this.onBlockEditTune(e)}
              ></fbd-canvas>`
        }
      </div>
    `;
  }

  // ---- temperature curves ----------------------------------------------

  /** Project POUs + synthetic decls from attached sources + catalog. */
  private pousWithLibraries(): Pou[] {
    const srcs = Object.values(this.project.stSources);
    const key = srcs.map((s) => s.length).join(',');
    if (this.libCache?.key !== key) {
      this.libCache = { key, pous: parseStInterfaces(srcs) };
    }
    // catalog decls fill in blocks whose source isn't attached yet;
    // skip names already declared so attached sources win
    const have = new Set(
      [...this.project.fbd.pous, ...this.libCache.pous].map((p) => p.name.toUpperCase()),
    );
    const cat = catalogPous(this.catalogLibs ?? []).filter((p) => !have.has(p.name.toUpperCase()));
    return [...this.project.fbd.pous, ...this.libCache.pous, ...cat];
  }

  /** Curve editor for the selected POU — workbench 'curve' tab. */
  private curveEditor(): TemplateResult {
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou);
    const key = pou?.name ?? '';
    // saved editor state wins; otherwise recover the profile from the
    // POU's own blocks (imported project, or one saved before the pane)
    const prof =
      (key ? this.project.curves?.[key] : undefined) ??
      (pou ? profileFromPou(pou) : undefined) ??
      defaultProfile();
    return html`
      <temp-curve
        .pou=${pou}
        .profile=${prof}
        @inserted=${() => void this.ensureLibSources()}
        @change=${(e: CustomEvent<CurveProfile>) => {
          if (key) (this.project.curves ??= {})[key] = e.detail;
          this.save();
          this.requestUpdate();
        }}
        @export-st=${(e: CustomEvent<{ name: string; source: string }>) => {
          this.project.stSources[e.detail.name] = e.detail.source;
          // register the POU so the export shows up in the tree and the
          // ST pane (projectSources drops it from the fbd JSON: no blocks)
          if (!this.project.fbd.pous.some((p) => p.name === e.detail.name)) {
            this.project.fbd.pous.push({
              id: e.detail.name,
              name: e.detail.name,
              kind: 'function_block',
              en_eno: 'off',
              interface: [
                { name: 'CFG', kind: 'var_input', type: 'BOOL' },
                { name: 'PROF', kind: 'var_in_out', type: 'FB_AtcProfile' },
                { name: 'DONE', kind: 'var_output', type: 'BOOL' },
              ],
              networks: [],
            });
          }
          this.save();
          this.requestUpdate();
          this.flash(`exported ${e.detail.name}.st`);
          // the exported FB takes PROF : FB_AtcProfile — resolve its library now
          void this.ensureLibSources();
        }}
      ></temp-curve>
    `;
  }

  /** Tune editor for the selected POU — workbench 'tune' tab. */
  private tuneEditor(): TemplateResult {
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou);
    const key = pou?.name ?? '';
    const tune =
      (key ? this.project.tunes?.[key] : undefined) ?? (pou ? tunerFromPou(pou) : undefined);
    return html`
      <temp-tune
        .pou=${pou}
        .tune=${tune}
        .values=${this.hub ? new Map(this.hub.values) : undefined}
        @inserted=${() => void this.ensureLibSources()}
        @change=${(e: CustomEvent<TuneCfg>) => {
          if (key) (this.project.tunes ??= {})[key] = e.detail;
          this.save();
          this.requestUpdate();
        }}
      ></temp-tune>
    `;
  }

  // ---- block-scoped curve/tune dialogs ---------------------------------

  /** FBD canvas asked to edit the profile group owning `blockId`. */
  private onBlockEditCurve(e: CustomEvent<{ pou: Pou; netIndex: number; blockId: number }>): void {
    const { pou, netIndex, blockId } = e.detail;
    const g = profileGroupAt(pou, netIndex, blockId);
    const net = pou.networks[netIndex];
    const prof = (net && g ? profileFromGroup(net, g) : undefined) ?? defaultProfile();
    this.curveDlg = { pou, netIndex, blockId, prof };
    this.requestUpdate();
  }

  /** FBD canvas asked to edit the autotune group owning `blockId`. */
  private onBlockEditTune(e: CustomEvent<{ pou: Pou; netIndex: number; blockId: number }>): void {
    const { pou, netIndex, blockId } = e.detail;
    const g = tuneGroupAt(pou, netIndex, blockId);
    const net = pou.networks[netIndex];
    const cfg =
      (net && g ? tunerCfgFromGroup(net, g) : undefined) ??
      ({ kind: 'relay', instance: 'tune' } as TuneCfg);
    this.tuneDlg = { pou, netIndex, blockId, cfg };
    this.requestUpdate();
  }

  private closeCurveDlg(): void {
    this.curveDlg = undefined;
    this.requestUpdate();
  }

  private closeTuneDlg(): void {
    this.tuneDlg = undefined;
    this.requestUpdate();
  }

  /** Curve editor dialog — every change rewrites the owning block
      group's blocks in place (segment CODE, instances, wiring). */
  private curveDialog(): TemplateResult {
    const d = this.curveDlg!;
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.closeCurveDlg();
        }}
      >
        <div class="plc-tpl-dialog plc-blockdlg">
          <div class="plc-tpl-title">
            temperature profile — ${d.pou.name} · network ${d.netIndex + 1}
          </div>
          <temp-curve
            dialog
            .pou=${d.pou}
            .profile=${d.prof}
            @change=${(e: CustomEvent<CurveProfile>) => {
              d.prof = e.detail;
              applyProfileToNet(d.pou, d.netIndex, e.detail);
              this.save();
              (
                this.querySelector('fbd-canvas') as { requestUpdate?: () => void } | null
              )?.requestUpdate?.();
            }}
          ></temp-curve>
          <div class="plc-dlg-btns">
            <button
              class="chip-btn"
              title="close the profile editor — changes are already applied to the blocks"
              @click=${() => this.closeCurveDlg()}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /** Tune editor dialog — every change rewrites the owning tuner group. */
  private tuneDialog(): TemplateResult {
    const d = this.tuneDlg!;
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.closeTuneDlg();
        }}
      >
        <div class="plc-tpl-dialog plc-blockdlg">
          <div class="plc-tpl-title">autotune — ${d.pou.name} · network ${d.netIndex + 1}</div>
          <temp-tune
            dialog
            .pou=${d.pou}
            .tune=${d.cfg}
            .values=${this.hub ? new Map(this.hub.values) : undefined}
            @change=${(e: CustomEvent<TuneCfg>) => {
              d.cfg = e.detail;
              applyTunerToNet(d.pou, d.netIndex, e.detail);
              this.save();
              (
                this.querySelector('fbd-canvas') as { requestUpdate?: () => void } | null
              )?.requestUpdate?.();
            }}
          ></temp-tune>
          <div class="plc-dlg-btns">
            <button
              class="chip-btn"
              title="close the tuner editor — changes are already applied to the blocks"
              @click=${() => this.closeTuneDlg()}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /** Attach a user-picked `.st` source — fallback for sources the
      installed-library catalog can't provide. */
  private onAttachLibrary(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const name = sourceStem(file.name);
      this.project.stSources[name] = String(reader.result ?? '');
      this.save();
      this.requestUpdate();
      this.flash(`attached ${file.name} as ${name}.st`);
    };
    reader.readAsText(file);
  }

  /** Drop an attached library source. */
  private detachSource(name: string): void {
    delete this.project.stSources[name];
    this.save();
    this.requestUpdate();
  }

  /** Reorder networks — execution follows array order. */
  private moveNetwork(pou: Pou, dir: -1 | 1): void {
    const i = this.selNet;
    const j = i + dir;
    if (j < 0 || j >= pou.networks.length) return;
    const [n] = pou.networks.splice(i, 1);
    pou.networks.splice(j, 0, n!);
    this.selNet = j;
    this.save();
  }

  private addNetwork(pou: Pou, kind: 'fbd' | 'ld' = 'fbd'): void {
    pou.networks.push({
      id: `net${pou.networks.length + 1}`,
      kind,
      label: '',
      comments: [],
      assocs: [],
      labels: [],
      jumps: [],
      returns: [],
      blocks: [],
      wires: [],
    });
    this.selNet = pou.networks.length - 1;
    this.save();
  }

  // ---- tasks ---------------------------------------------------------

  private tasksPane(): TemplateResult {
    const tasks = this.project.fbd.tasks;
    const progs = this.project.fbd.pous.filter((p) => p.kind === 'program');
    return html`
      <div class="tile-scroll">
        <h3>
          Tasks
          <button
            class="chip-btn"
            title="add a task binding program POUs to a scan period"
            @click=${this.addTask}
          >
            + task
          </button>
        </h3>
        ${
          tasks.length
            ? html`
                <table class="plc-table">
                  <thead>
                    <tr>
                      <th>name</th>
                      <th>kind</th>
                      <th>period (ms)</th>
                      <th>trigger</th>
                      <th>priority</th>
                      <th>programs</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${tasks.map(
                      (t, ti) => html`
                        <tr>
                          <td>
                            <input
                              class="fbd-in"
                              .value=${t.name}
                              @change=${(e: Event) =>
                                this.editTask(ti, { name: (e.target as HTMLInputElement).value })}
                            />
                          </td>
                          <td>
                            <select
                              class="fbd-in"
                              .value=${t.kind ?? 'cyclic'}
                              @change=${(e: Event) =>
                                this.editTask(ti, {
                                  kind: (e.target as HTMLSelectElement).value as Task['kind'],
                                  trigger:
                                    (e.target as HTMLSelectElement).value === 'event'
                                      ? (t.trigger ?? { type: 'rise' })
                                      : undefined,
                                })}
                            >
                              <option value="cyclic">cyclic</option>
                              <option value="freewheeling">freewheel</option>
                              <option value="event">event</option>
                            </select>
                          </td>
                          <td>
                            ${
                              (t.kind ?? 'cyclic') === 'cyclic'
                                ? html`<input
                                    class="fbd-in"
                                    type="number"
                                    min="1"
                                    .value=${String(t.period_ns / 1e6)}
                                    @change=${(e: Event) =>
                                      this.editTask(ti, {
                                        period_ns:
                                          Math.max(
                                            1,
                                            Number((e.target as HTMLInputElement).value),
                                          ) * 1e6,
                                      })}
                                  />`
                                : html`<span class="plc-dim">—</span>`
                            }
                          </td>
                          <td>
                            ${
                              (t.kind ?? 'cyclic') === 'event'
                                ? html`<span class="plc-task-trig">
                                    <select
                                      class="fbd-in"
                                      .value=${t.trigger?.type ?? 'rise'}
                                      @change=${(e: Event) =>
                                        this.editTask(ti, {
                                          trigger: {
                                            type: (e.target as HTMLSelectElement)
                                              .value as TaskTrigger['type'],
                                            signal: t.trigger?.signal,
                                          },
                                        })}
                                    >
                                      <option value="rise">rise</option>
                                      <option value="level">level</option>
                                      <option value="manual">manual</option>
                                    </select>
                                    ${
                                      (t.trigger?.type ?? 'rise') !== 'manual'
                                        ? html`<input
                                            class="fbd-in"
                                            list="plc-sig-names"
                                            placeholder="GVL.sig / PROG.var / %IX0.0"
                                            .value=${t.trigger?.signal ?? ''}
                                            @change=${(e: Event) =>
                                              this.editTask(ti, {
                                                trigger: {
                                                  type: t.trigger?.type ?? 'rise',
                                                  signal: (e.target as HTMLInputElement).value,
                                                },
                                              })}
                                          />`
                                        : ''
                                    }
                                  </span>`
                                : html`<span class="plc-dim">—</span>`
                            }
                          </td>
                          <td>
                            <input
                              class="fbd-in"
                              type="number"
                              min="0"
                              .value=${String(t.priority)}
                              @change=${(e: Event) =>
                                this.editTask(ti, {
                                  priority: Number((e.target as HTMLInputElement).value),
                                })}
                            />
                          </td>
                          <td>
                            ${progs.map(
                              (p) => html`
                                <label class="plc-task-prog">
                                  <input
                                    type="checkbox"
                                    .checked=${t.programs.includes(p.name)}
                                    @change=${(e: Event) =>
                                      this.toggleTaskProgram(
                                        ti,
                                        p.name,
                                        (e.target as HTMLInputElement).checked,
                                      )}
                                  />
                                  ${p.name}
                                </label>
                              `,
                            )}
                          </td>
                          <td>
                            <button
                              class="chip-btn"
                              title="delete this task"
                              @click=${() => this.delTask(ti)}
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      `,
                    )}
                  </tbody>
                </table>
              `
            : html`<p class="plc-dim">No tasks defined. Tasks map program POUs to scan periods.</p>`
        }
      </div>
    `;
  }

  private addTask(): void {
    let n = this.project.fbd.tasks.length + 1;
    while (this.project.fbd.tasks.some((t) => t.name === `task${n}`)) n++;
    this.project.fbd.tasks.push({
      name: `task${n}`,
      period_ns: 10e6,
      priority: 1,
      programs: this.project.fbd.pous.filter((p) => p.kind === 'program').map((p) => p.name),
    });
    this.save();
  }

  private delTask(i: number): void {
    this.project.fbd.tasks.splice(i, 1);
    this.save();
  }

  private editTask(i: number, patch: Partial<Task>): void {
    Object.assign(this.project.fbd.tasks[i]!, patch);
    this.save();
  }

  private toggleTaskProgram(i: number, prog: string, on: boolean): void {
    const t = this.project.fbd.tasks[i];
    if (!t) return;
    t.programs = on ? [...new Set([...t.programs, prog])] : t.programs.filter((p) => p !== prog);
    this.save();
  }

  // ---- watch ---------------------------------------------------------

  /** push one sample per watch expression into its sparkline history. */
  private sampleExprs(): void {
    const hub = this.hub;
    if (!hub) return;
    for (const ex of this.watchExprs) {
      const v = evalWatchExpr(ex, (n) => {
        const raw = hub.values.get(n);
        return typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : undefined;
      });
      if (v === undefined || !Number.isFinite(v)) continue;
      let h = this.exprHistories.get(ex);
      if (!h) this.exprHistories.set(ex, (h = []));
      if (h[h.length - 1] !== v) {
        h.push(v);
        if (h.length > 120) h.shift();
      }
    }
  }

  private addWatchExpr(): void {
    const ex = this.watchExprInput.trim();
    if (!ex || this.watchExprs.includes(ex)) return;
    this.watchExprs.push(ex);
    this.watchExprInput = '';
    this.save();
    this.requestUpdate();
  }

  private removeWatchExpr(i: number): void {
    const ex = this.watchExprs[i];
    this.watchExprs.splice(i, 1);
    if (ex) this.exprHistories.delete(ex);
    this.save();
    this.requestUpdate();
  }

  private moveWatchExpr(i: number, dir: -1 | 1): void {
    const j = i + dir;
    if (j < 0 || j >= this.watchExprs.length) return;
    const arr = this.watchExprs;
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
    this.save();
    this.requestUpdate();
  }

  /** download one expression's sampled history as CSV. */
  private exportWatchCsv(ex: string): void {
    const h = this.exprHistories.get(ex) ?? [];
    const csv = `sample,${ex.replaceAll(',', ';')}\n${h.map((v, k) => `${k},${v}`).join('\n')}\n`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `watch-${ex.replaceAll(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 60)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  private exprHistory(ex: string): number[] {
    return this.exprHistories.get(ex) ?? [];
  }

  private watchPane(): TemplateResult {
    const hub = this.hub;
    const q = this.watchCatFilter.trim().toLowerCase();
    const entries = hub
      ? [...hub.params, ...hub.signals].filter(
          (e) =>
            (e.name.startsWith('plc.') || e.group.startsWith('plc')) &&
            (!q || e.name.toLowerCase().includes(q)),
        )
      : [];
    /* evaluate watch expressions against live catalog values */
    const exprRows = this.watchExprs.map((ex, i) => {
      const v = hub
        ? evalWatchExpr(ex, (n) => {
            const raw = hub.values.get(n);
            return typeof raw === 'number'
              ? raw
              : typeof raw === 'string'
                ? Number(raw)
                : undefined;
          })
        : undefined;
      return { ex, i, v };
    });
    return html`
      <div class="tile-scroll">
        <h3>Watch <span class="plc-dim">plc.* catalog entries</span></h3>
        ${
          hub
            ? html`<div class="plc-ops">
                <input
                  class="fbd-in wide"
                  list="plc-sig-names"
                  placeholder="expression e.g. plc.POU1.sp - plc.POU1.pv"
                  .value=${this.watchExprInput}
                  @input=${(e: Event) =>
                    (this.watchExprInput = (e.target as HTMLInputElement).value)}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === 'Enter') this.addWatchExpr();
                  }}
                />
                <button
                  class="chip-btn"
                  title="add the typed expression to the watch list"
                  @click=${() => this.addWatchExpr()}
                >
                  + expr
                </button>
              </div>`
            : nothing
        }
        ${
          exprRows.length
            ? html`<table class="plc-table">
                <thead>
                  <tr>
                    <th>expr</th>
                    <th>value</th>
                    <th>trend</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${exprRows.map(
                    ({ ex, i, v }) =>
                      html`<tr>
                        <td><code>${ex}</code></td>
                        <td class=${v === undefined ? 'plc-dim' : ''}>
                          ${v === undefined ? '—' : v}
                        </td>
                        <td>${v === undefined ? nothing : sparkline(this.exprHistory(ex))}</td>
                        <td class="plc-watch-ops">
                          <button
                            class="chip-btn"
                            title="move up"
                            ?disabled=${i === 0}
                            @click=${() => this.moveWatchExpr(i, -1)}
                          >
                            ↑
                          </button>
                          <button
                            class="chip-btn"
                            title="move down"
                            ?disabled=${i === this.watchExprs.length - 1}
                            @click=${() => this.moveWatchExpr(i, 1)}
                          >
                            ↓
                          </button>
                          <button
                            class="chip-btn"
                            title="download the sampled history as CSV"
                            @click=${() => this.exportWatchCsv(ex)}
                          >
                            csv
                          </button>
                          <button
                            class="chip-btn"
                            title="remove this watch expression"
                            @click=${() => this.removeWatchExpr(i)}
                          >
                            ×
                          </button>
                        </td>
                      </tr>`,
                  )}
                </tbody>
              </table>`
            : nothing
        }
        ${
          !hub
            ? html`<p class="plc-dim">
                No live data connection — use the plug icon in the left rail to connect, then values
                stream in.
              </p>`
            : entries.length || q
              ? html`
                  <div class="plc-ops">
                    <input
                      class="fbd-in"
                      placeholder="filter catalog entries…"
                      .value=${this.watchCatFilter}
                      @input=${(e: Event) => {
                        this.watchCatFilter = (e.target as HTMLInputElement).value;
                        this.requestUpdate();
                      }}
                    />
                    <span class="plc-dim">${entries.length} entries</span>
                  </div>
                  <table class="plc-table">
                    <thead>
                      <tr>
                        <th>name</th>
                        <th>kind</th>
                        <th>value</th>
                        <th>trend</th>
                        <th>force</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${entries.map(
                        (e) => html`
                          <tr>
                            <td>
                              <span class="plc-entry-name">${e.name}</span>
                              <button
                                class="chip-btn plc-watch-add"
                                title="add to the watch expression list"
                                @click=${() => {
                                  if (!this.watchExprs.includes(e.name)) {
                                    this.watchExprs.push(e.name);
                                    this.save();
                                    this.requestUpdate();
                                  }
                                }}
                              >
                                +watch
                              </button>
                            </td>
                            <td>${e.kind}</td>
                            <td>${hub.values.get(e.name) ?? '—'}</td>
                            <td>${sparkline(hub.history.get(e.name) ?? [])}</td>
                            <td>
                              ${
                                entryWritable(e)
                                  ? html`<input
                                        class="fbd-in plc-force-in"
                                        placeholder="val"
                                        @keydown=${(ev: KeyboardEvent) => {
                                          if (ev.key === 'Enter') {
                                            this.onForce(e, ev.target as HTMLInputElement);
                                          }
                                        }}
                                      />
                                      <button
                                        class="chip-btn"
                                        title="force this variable to the entered value (persists until force-clear)"
                                        @click=${(ev: Event) =>
                                          this.onForce(
                                            e,
                                            (ev.target as HTMLElement)
                                              .previousElementSibling as HTMLInputElement,
                                          )}
                                      >
                                        set
                                      </button>`
                                  : /^plc\.image\.[IQM]\.ch\./.test(e.name)
                                    ? html`<input
                                          class="fbd-in plc-force-in"
                                          placeholder="force"
                                          title="force this channel (BOOL channels only; persists until force-clear)"
                                          @keydown=${(ev: KeyboardEvent) => {
                                            if (ev.key === 'Enter') {
                                              void this.onImageForce(
                                                e,
                                                ev.target as HTMLInputElement,
                                              );
                                            }
                                          }}
                                        />
                                        <button
                                          class="chip-btn"
                                          title="force this %I/%Q channel (BOOL channels only; persists until force-clear)"
                                          @click=${(ev: Event) =>
                                            void this.onImageForce(
                                              e,
                                              (ev.target as HTMLElement)
                                                .previousElementSibling as HTMLInputElement,
                                            )}
                                        >
                                          force
                                        </button>`
                                    : nothing
                              }
                            </td>
                          </tr>
                        `,
                      )}
                    </tbody>
                  </table>
                `
              : html`<p class="plc-dim">
                  No PLC variables published yet — they appear once a program is deployed and the IO
                  bridge (<code>tplc-io</code>) is connected.
                </p>`
        }
      </div>
    `;
  }

  // ---- alarms --------------------------------------------------------

  private static readonly SEV_NAMES = ['verbose', 'info', 'warning', 'error', 'critical'];
  private static readonly EV_STATE = ['?', 'raised', 'cleared', 'confirmed'];

  private sevName(sev: number): string {
    return TetherPlcIde.SEV_NAMES[sev] ?? `sev${sev}`;
  }

  private evStateName(st: number): string {
    return TetherPlcIde.EV_STATE[st] ?? `st${st}`;
  }

  private fmtNs(ns: bigint): string {
    const ms = Number(ns / 1000000n);
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    const pad = (v: number) => String(v).padStart(2, '0');
    return `${pad(h)}:${pad(m % 60)}:${pad(s % 60)}.${String(ms % 1000).padStart(3, '0')}`;
  }

  private confirmAlarm = async (id: number): Promise<void> => {
    await this.ctlOp(`ack #${id}`, () => this.ctl.evlogConfirm(id));
    void this.refreshCtl();
  };

  private armHist = async (): Promise<void> => {
    const names = this.histNamesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 8);
    if (!names.length) {
      this.flash('historian: enter up to 8 symbol names, comma-separated');
      return;
    }
    try {
      const total = await this.ctl.histConf(names);
      this.trendSamples = [];
      this.trendLastSeq = 0n;
      this.trendCh = 0;
      await this.refreshCtl();
      this.flash(`historian recording ${names.length} channel(s) — ${total} B per frame`);
    } catch (e) {
      this.ctlErr = `historian: ${e instanceof CtlError ? e.message : e}`;
      this.requestUpdate();
    }
  };

  /** byte range of channel i inside a packed trace frame. */
  private trendChanRange(): { off: number; len: number } | undefined {
    const chs = this.histChans;
    if (!chs?.length) return undefined;
    const i = Math.min(this.trendCh, chs.length - 1);
    let off = 0;
    for (let k = 0; k < i; k++) off += chs[k]!.len;
    return { off, len: chs[i]!.len };
  }

  private trendCodecFor(ch: HistChannel | undefined): ScalarCodec {
    if (!ch) return defaultCodec(4);
    const opts = codecsForSize(ch.len);
    if (this.trendCodecLabel) {
      const pick = opts.find((c) => c.label === this.trendCodecLabel);
      if (pick) return pick;
    }
    /* prefer a float codec for 4/8-byte channels — historian feeds
       are usually REAL/LREAL process values */
    const flt = opts.find((c) => c.label === 'REAL' || c.label === 'LREAL');
    return flt ?? defaultCodec(ch.len);
  }

  /** poll TRACE_READ for new frames; decode the selected channel. */
  private trendTick = async (): Promise<void> => {
    if (this.pane !== 'alarms' || !this.histChans?.length || !this.ctlOk) {
      if (this.trendTimer !== undefined) {
        clearInterval(this.trendTimer);
        this.trendTimer = undefined;
      }
      return;
    }
    const range = this.trendChanRange();
    if (!range) return;
    try {
      const r = await this.ctl.dbgTraceRead(this.trendLastSeq, 256);
      if (!r.frames.length) {
        this.requestUpdate();
        return;
      }
      const codec = this.trendCodecFor(this.histChans[this.trendCh]);
      for (const f of r.frames) {
        this.trendLastSeq = f.seq + 1n;
        if (f.data.length < range.off + range.len) continue;
        const bytes = f.data.slice(range.off, range.off + range.len);
        const v = Number(codec.decode(bytes));
        if (Number.isFinite(v)) {
          this.trendSamples.push(v);
          if (this.trendSamples.length > 240) this.trendSamples.shift();
        }
      }
      this.requestUpdate();
    } catch {
      /* transient ctl error — next tick retries */
    }
  };

  private ensureTrendTimer(): void {
    if (this.trendTimer !== undefined) return;
    this.trendTimer = window.setInterval(() => void this.trendTick(), 700);
  }

  private ensureImageTimer(): void {
    if (this.imageTimer !== undefined) return;
    void this.imageTick();
    this.imageTimer = window.setInterval(() => void this.imageTick(), 700);
  }

  /** poll raw %I/%Q bytes for the I/O Image section. */
  private async imageTick(): Promise<void> {
    const inSz = this.mapRows?.inSize ?? 64;
    const outSz = this.mapRows?.outSize ?? 64;
    try {
      [this.imgIn, this.imgOut] = await Promise.all([
        this.ctl.imageRead(0, 0, inSz),
        this.ctl.imageRead(1, 0, outSz),
      ]);
      this.requestUpdate();
    } catch {
      /* backend down — keep last bytes */
    }
  }

  // ---- Debug: I/O image + simulate -------------------------------------

  /** I/O Image — live %I/%Q dump with binding labels. Values come from
      IMAGE_READ; names from the project's `at` bindings. */
  /** resolved debug symbols for the input-sim rows, cached per binding
      name — null means the name is not in the running symmap (the row
      degrades to read-only). */
  private inputSimSyms = new Map<string, DbgSym | null>();

  /** resolve a binding to its debug symbol — qualified first, then the
      bare variable name (the symmap indexes both spellings in practice). */
  private async inputSimResolve(name: string): Promise<DbgSym | undefined> {
    if (this.inputSimSyms.has(name)) return this.inputSimSyms.get(name) ?? undefined;
    let sym: DbgSym | undefined;
    const bare = name.replace(/^⚙ /, '').split('.').pop()!;
    const qualified = name.replace(/^⚙ /, '');
    for (const cand of qualified === bare ? [bare] : [qualified, bare]) {
      try {
        sym = await this.ctl.dbgResolve(cand);
        break;
      } catch {
        /* try the next spelling */
      }
    }
    this.inputSimSyms.set(name, sym ?? null);
    return sym;
  }

  /** force/clear one input binding from the simulation panel. */
  private async inputSimForce(b: ProjectBinding, text: string): Promise<void> {
    const sym = await this.inputSimResolve(b.name);
    if (!sym) {
      this.flash(`${b.name}: not in the running program's symmap — deploy first?`);
      return;
    }
    const size = typeSize(b.type);
    const codec =
      IEC_SCALARS.find((c) => c.label === (b.type ?? '').toUpperCase() && c.size === size) ??
      defaultCodec(sym.size);
    let bytes: Uint8Array;
    try {
      bytes = codec.encode(text);
    } catch (e) {
      this.flash(`${b.name}: ${e instanceof Error ? e.message : e}`);
      return;
    }
    try {
      await this.ctl.dbgForce(sym.offset, bytes);
      this.flash(`${b.name} := ${text} — input forced (clear to release)`);
    } catch (e) {
      this.flash(`cannot force ${b.name}: ${e instanceof Error ? e.message : e}`);
    }
    this.forces = await this.ctl.dbgForceList().catch(() => this.forces);
    this.requestUpdate();
  }

  private async inputSimClear(b: ProjectBinding): Promise<void> {
    const sym = await this.inputSimResolve(b.name);
    if (!sym || !this.forces) return;
    const hit = this.forces.filter((f) => f.offset === sym.offset);
    for (const f of hit) await this.ctl.dbgForceClear(f.handle).catch(() => undefined);
    if (hit.length) this.flash(`${b.name}: force cleared`);
    this.forces = await this.ctl.dbgForceList().catch(() => this.forces);
    this.requestUpdate();
  }

  /** live value of a binding decoded from the polled image bytes. */
  private inputSimLive(b: ProjectBinding): string {
    const a = parseAt(b.at);
    const img = a?.region === 'Q' ? this.imgOut : this.imgIn;
    if (!a || !img) return '—';
    if (a.width === 'X') {
      const byte = img[a.byte];
      if (byte === undefined) return '—';
      return byte & (1 << (a.bit ?? 0)) ? '1' : '0';
    }
    const size = typeSize(b.type);
    const bytes = img.slice(a.byte, a.byte + size);
    if (bytes.length < size) return '—';
    const codec =
      IEC_SCALARS.find((c) => c.label === (b.type ?? '').toUpperCase() && c.size === size) ??
      defaultCodec(size);
    return safeDecode(codec, bytes);
  }

  /** Input simulation — every %I binding as a live row with one-click
      force. This is the no-hardware test loop: toggle inputs here and
      watch the logic react on the canvas/watch pane. */
  private inputSimCard(): TemplateResult | typeof nothing {
    const binds = projectIoBindingsEx(this.project).filter((b) => b.at.startsWith('%I'));
    if (!binds.length) return nothing;
    /* resolve once per binding in the background — the map gains a key
       (or null) after the first attempt, so this cannot loop */
    if (this.ctlOk !== false)
      for (const b of binds)
        if (!this.inputSimSyms.has(b.name))
          void this.inputSimResolve(b.name).then(() => this.requestUpdate());
    const forcedOffs = new Set((this.forces ?? []).map((f) => f.offset));
    const row = (b: ProjectBinding) => {
      const sym = this.inputSimSyms.get(b.name);
      const forced = sym ? forcedOffs.has(sym.offset) : false;
      const isBool = (b.type ?? '').toUpperCase() === 'BOOL' || b.at.startsWith('%IX');
      const live = this.inputSimLive(b);
      return html`<tr class=${forced ? 'plc-row-warn' : nothing}>
        <td>${b.name}</td>
        <td class="plc-dim">${b.at}</td>
        <td class="plc-dim">${b.type ?? ''}</td>
        <td class=${live === '1' ? 'plc-inpsim-on' : 'plc-dim'}>${live}</td>
        <td>
          ${
            isBool
              ? html`<button
                  class="chip-btn plc-inpsim-tgl ${live === '1' ? 'on' : ''}"
                  title=${
                    forced
                      ? 'forced — click again to flip the forced value'
                      : 'force this input — click toggles the forced value'
                  }
                  @click=${() => void this.inputSimForce(b, live === '1' ? 'FALSE' : 'TRUE')}
                >
                  ${live === '1' ? '1' : '0'}
                </button>`
              : html`<input
                    class="fbd-in plc-inpsim-val"
                    placeholder="value"
                    @keydown=${(e: KeyboardEvent) => {
                      if (e.key === 'Enter')
                        void this.inputSimForce(b, (e.target as HTMLInputElement).value);
                    }}
                  />
                  <button
                    class="chip-btn"
                    title="force the typed value"
                    @click=${(e: Event) => {
                      const inp = (e.target as HTMLElement).parentElement?.querySelector('input');
                      if (inp) void this.inputSimForce(b, (inp as HTMLInputElement).value);
                    }}
                  >
                    force
                  </button>`
          }
          ${
            forced
              ? html`<button
                  class="chip-btn"
                  title="clear the force — input follows the channel again"
                  @click=${() => void this.inputSimClear(b)}
                >
                  clear
                </button>`
              : nothing
          }
          ${
            sym === null
              ? html`<span
                  class="plc-dim"
                  title="the running program has no such symbol — deploy the project first"
                  >not deployed</span
                >`
              : nothing
          }
        </td>
      </tr>`;
    };
    return html`
      <h4>
        simulate inputs
        <span class="plc-dim">force %I values — no hardware needed; clears on force-clear</span>
      </h4>
      <table class="plc-table plc-inpsim">
        <tbody>
          ${binds.map(row)}
        </tbody>
      </table>
    `;
  }

  private ioImageSection(): TemplateResult {
    const binds = projectIoBindingsEx(this.project).filter(
      (b) => b.at.startsWith('%I') || b.at.startsWith('%Q'),
    );
    const dump = (region: 'I' | 'Q', bytes?: Uint8Array) => {
      if (!bytes?.length)
        return html`<p class="plc-dim">
          ${this.ctlOk === false ? 'backend offline — no image data' : `no %${region} bytes (size 0?)`}
        </p>`;
      const rows: TemplateResult[] = [];
      for (let off = 0; off < bytes.length; off += 16) {
        const chunk = bytes.subarray(off, Math.min(off + 16, bytes.length));
        const names = binds
          .filter((b) => {
            const a = parseAt(b.at);
            return a && a.region === region && a.byte >= off && a.byte < off + 16;
          })
          .map((b) => `${b.name}@${b.at}`)
          .join(' ');
        rows.push(
          html`<tr>
            <td class="plc-dim">%${region}${off.toString().padStart(4, '0')}</td>
            <td class="plc-hex">
              ${[...chunk].map((b) => b.toString(16).padStart(2, '0')).join(' ')}
            </td>
            <td class="plc-dim">${names}</td>
          </tr>`,
        );
      }
      return html`<table class="plc-table plc-imgtable">
        <tbody>
          ${rows}
        </tbody>
      </table>`;
    };
    return html`
      <div class="tile-scroll">
        <h3>
          I/O Image
          <span class="plc-dim">live %I/%Q process-image bytes (IMAGE_READ, 700ms)</span>
        </h3>
        ${this.ctlOk === false ? this.ctlOfflineNote() : nothing} ${this.inputSimCard()}
        <h4>%I <span class="plc-dim">inputs · ${this.mapRows?.inSize ?? 64} B</span></h4>
        ${dump('I', this.imgIn)}
        <h4>%Q <span class="plc-dim">outputs · ${this.mapRows?.outSize ?? 64} B</span></h4>
        ${dump('Q', this.imgOut)}
      </div>
    `;
  }

  /** Simulate — deterministic step-file runs against tether-plc-sim,
      no live target needed. Sources compile through the same path as
      build&deploy; the sim runs server-side via the sim_run meta-op. */
  private simulateSection(): TemplateResult {
    return html`
      <div class="tile-scroll">
        <h3>
          Simulate
          <span class="plc-dim">tether-plc-sim — deterministic steps, no target</span>
        </h3>
        <p class="plc-dim">
          Step format:
          <code
            >step &lt;n&gt; time=&lt;ns|ms|s&gt; in &lt;i&gt;=&lt;hex&gt; expect
            &lt;o&gt;=&lt;hex&gt;</code
          >
          — the project compiles, then the sim replays the steps against a fresh image and reports
          pass/fail per expectation.
        </p>
        <textarea
          class="fbd-textarea plc-simsteps"
          rows="10"
          spellcheck="false"
          .value=${this.simSteps}
          @input=${(e: Event) => (this.simSteps = (e.target as HTMLTextAreaElement).value)}
        ></textarea>
        <div class="plc-ops">
          <button
            class="chip-btn"
            title="compile the project and replay the step file in tether-plc-sim"
            ?disabled=${this.simBusy}
            @click=${() => void this.onSimRun()}
          >
            ${this.simBusy ? 'running…' : 'compile & run'}
          </button>
          ${this.simOut ? html`<span class="plc-dim">${this.simVerdict()}</span>` : nothing}
        </div>
        ${this.simOut ? html`<pre class="plc-dim plc-simlog">${this.simOut}</pre>` : nothing}
      </div>
    `;
  }

  private simVerdict(): string {
    const m = /(\d+) pass,\s*(\d+) fail/.exec(this.simOut);
    if (!m) return this.simOut.includes('exit 0') ? 'passed' : 'see output';
    return m[2] === '0' ? `✓ ${m[1]} passed` : `✗ ${m[2]} failed / ${m[1]} passed`;
  }

  private async onSimRun(): Promise<void> {
    this.simBusy = true;
    this.simOut = '';
    this.requestUpdate();
    try {
      await this.ensureLibSources();
      const { files } = projectSources(this.project);
      const r = await this.ctl.meta<{ exit: number; output: string; compile?: unknown }>(
        'sim_run',
        {
          files,
          steps: this.simSteps,
          in: this.mapRows?.inSize ?? 64,
          out: this.mapRows?.outSize ?? 64,
        },
      );
      this.simOut = (r.output ?? '(no output)').trimEnd();
      if (r.exit !== 0 && !this.simOut) this.simOut = `sim exited ${r.exit}`;
    } catch (e) {
      this.simOut = `sim_run failed: ${e instanceof Error ? e.message : e}`;
    } finally {
      this.simBusy = false;
      this.requestUpdate();
    }
  }

  // ---- alarm rules ----------------------------------------------------

  private alarmRules(): AlarmRule[] {
    if (!this.project.alarms) this.project.alarms = [];
    return this.project.alarms;
  }

  private setAlarmRule(i: number, k: keyof AlarmRule, v: string): void {
    const r = this.alarmRules()[i];
    if (!r) return;
    if (k === 'priority')
      (r as unknown as Record<string, number>).priority = Math.max(0, Math.min(3, Number(v) || 0));
    else if (k === 'op') (r as unknown as Record<string, string>).op = v;
    else (r as unknown as Record<string, string>)[k] = v;
    this.save();
    this.requestUpdate();
  }

  private addAlarmRule(): void {
    const rules = this.alarmRules();
    const id = Math.max(0, ...rules.map((r) => r.id)) + 1;
    rules.push(defaultRule(id));
    this.save();
    this.requestUpdate();
  }

  private delAlarmRule(i: number): void {
    this.alarmRules().splice(i, 1);
    this.save();
    this.requestUpdate();
  }

  /** (re)generate the AlarmRules FBD program + ensure a task runs it. */
  private buildAlarmProgram(): void {
    const rules = this.alarmRules();
    const pou = buildAlarmPou(rules);
    const idx = this.project.fbd.pous.findIndex((p) => p.name === 'AlarmRules');
    if (idx >= 0) this.project.fbd.pous[idx] = pou;
    else this.project.fbd.pous.push(pou);
    /* run it on the first task (create MAIN if none) */
    const fbd = this.project.fbd;
    if (!fbd.tasks.length) {
      fbd.tasks.push({ name: 'MAIN', period_ns: 100000000, priority: 0, programs: [] } as never);
    }
    const t = fbd.tasks[0]! as { programs?: string[] };
    t.programs = t.programs ?? [];
    if (!t.programs.includes('p_alarms') && !t.programs.includes('AlarmRules'))
      t.programs.push('p_alarms');
    this.save();
    this.flash(`AlarmRules program built (${rules.length} rules)`);
    this.selPou = pou.id;
    this.gotoActivity('program', 'fbd');
  }

  private alarmRulesEditor(): TemplateResult {
    const rules = this.alarmRules();
    return html`
      <div class="plc-ops">
        <button class="chip-btn" title="add an alarm rule" @click=${() => this.addAlarmRule()}>
          + rule
        </button>
        <button
          class="chip-btn primary"
          title="generate the AlarmRules FBD program from these rules and schedule it on a task"
          ?disabled=${!rules.length}
          @click=${() => this.buildAlarmProgram()}
        >
          build AlarmRules
        </button>
        ${
          rules.length
            ? html`<button
                class="chip-btn"
                title="remove all alarm rules"
                @click=${() => {
                  this.project.alarms = [];
                  this.save();
                  this.requestUpdate();
                }}
              >
                clear
              </button>`
            : nothing
        }
      </div>
      ${
        rules.length
          ? html`<table class="plc-table">
              <thead>
                <tr>
                  <th>name</th>
                  <th>signal</th>
                  <th>op</th>
                  <th>threshold</th>
                  <th>pri</th>
                  <th>msg</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${rules.map(
                  (r, i) =>
                    html`<tr>
                      <td>
                        <input
                          class="plc-mapcell"
                          .value=${r.name}
                          @change=${(e: Event) => this.setAlarmRule(i, 'name', (e.target as HTMLInputElement).value)}
                        />
                      </td>
                      <td>
                        <input
                          class="plc-mapcell"
                          style="width:12ch"
                          list="plc-sig-names"
                          .value=${r.signal}
                          placeholder="%IX0.0 / var"
                          @change=${(e: Event) => this.setAlarmRule(i, 'signal', (e.target as HTMLInputElement).value)}
                        />
                      </td>
                      <td>
                        <select
                          class="plc-mapcell"
                          .value=${r.op}
                          @change=${(e: Event) => this.setAlarmRule(i, 'op', (e.target as HTMLSelectElement).value)}
                        >
                          ${ALARM_OPS.map((o) => html`<option value=${o.op}>${o.op}</option>`)}
                        </select>
                      </td>
                      <td>
                        <input
                          class="plc-mapcell"
                          style="width:8ch"
                          .value=${r.threshold}
                          @change=${(e: Event) => this.setAlarmRule(i, 'threshold', (e.target as HTMLInputElement).value)}
                        />
                      </td>
                      <td>
                        <input
                          class="plc-mapcell"
                          type="number"
                          min="0"
                          max="3"
                          style="width:4ch"
                          .value=${String(r.priority)}
                          @change=${(e: Event) => this.setAlarmRule(i, 'priority', (e.target as HTMLInputElement).value)}
                        />
                      </td>
                      <td>
                        <input
                          class="plc-mapcell"
                          style="width:14ch"
                          .value=${r.message ?? ''}
                          @change=${(e: Event) => this.setAlarmRule(i, 'message', (e.target as HTMLInputElement).value)}
                        />
                      </td>
                      <td>
                        <button
                          class="chip-btn"
                          title="delete this alarm rule"
                          @click=${() => this.delAlarmRule(i)}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>`,
                )}
              </tbody>
            </table>`
          : html`<p class="plc-dim">
              no alarm rules yet — add a condition on a signal below, then click build to generate
              the AlarmRules program.
            </p>`
      }
    `;
  }

  /** Cross-activity navigation: ask the shell to switch activities
      (`plc-navigate` bubbles up to tether-shell) and apply locally as
      a fallback when no shell hosts the IDE. Program targets map onto
      editor tabs — 'st'/'fbd'/'curves' open the selected document. */
  private gotoActivity(activity: Activity, pane: Pane): void {
    this.activity = activity;
    this.pane = pane;
    if (activity === 'program') this.programNav(pane);
    this.dispatchEvent(
      new CustomEvent<{ activity: Activity; pane: Pane }>('plc-navigate', {
        detail: { activity, pane },
        bubbles: true,
        composed: true,
      }),
    );
  }

  /** Program-activity deep links: section ids translate to the tab the
      document opens in ('st' → ST tab of selPou, 'fbd' → FBD tab…). */
  private programNav(pane: Pane): void {
    if (pane === 'st') {
      if (this.selLib) this.openTab(this.selLib, 'lib');
      else if (this.selPou && this.selPou !== '__globals' && this.selPou !== '__devices')
        this.openTab(this.selPou, 'st');
    } else if (pane === 'fbd' || pane === 'explorer') {
      if (this.selPou === '__globals') this.openTab('__globals', 'globals');
      else if (this.selPou === '__devices') this.openTab('__devices', 'devices');
      else if (this.selPou) this.openTab(this.selPou, 'fbd');
    } else if (
      pane === 'curves' &&
      this.selPou &&
      this.selPou !== '__globals' &&
      this.selPou !== '__devices'
    ) {
      this.openTab(this.selPou, 'curve');
    } else if (pane === 'devices') {
      this.openTab('__devices', 'devices');
    }
  }

  /** Persistent "backend unreachable" banner for the Program activity —
      the IDE silently degrades to browser-local without it, which read
      as "my project vanished". Shows the probed URL and a jump to the
      Target setting. */
  private backendBanner(): TemplateResult {
    return html`<div class="plc-offbanner">
      <span class="fbd-warn">● backend unreachable</span>
      <code>${this.ctl.url}</code>
      <span class="plc-dim"
        >— deploy/check/library features need 'tplc serve'; the project stays browser-local until it
        answers.</span
      >
      <span class="spacer"></span>
      <button class="chip-btn" title="re-probe the backend" @click=${this.refreshCtl}>retry</button>
      <button
        class="chip-btn"
        title="open Configure → Target to point at a different backend"
        @click=${() => this.gotoActivity('configure', 'target')}
      >
        Configure → Target
      </button>
    </div>`;
  }

  /** Shared "no live target" note with a jump to Debug → Run. */
  private ctlOfflineNote(): TemplateResult {
    return html`<p class="plc-dim">
      Can't reach the running PLC — connect to a target on the
      <button
        class="chip-btn"
        title="open Debug → Run to connect to a running PLC target"
        @click=${() => {
          this.gotoActivity('debug', 'run');
          void this.refreshCtl();
        }}
      >
        Debug → Run
      </button>
      section first.
    </p>`;
  }

  /** Historian card — named debug channels → flight-recorder ring
      + sparkline trend. Lives in Debug → Events & Alarms. */
  private historianCard(chans: HistChannel[]): TemplateResult {
    return html`
      <h4>
        Historian
        <span class="plc-dim">named channels → flight-recorder ring</span>
      </h4>
      <div class="plc-ops">
        <input
          class="fbd-in wide"
          list="plc-sig-names"
          placeholder="symbols e.g. temp.sp, pv, cnt"
          .value=${this.histNamesInput}
          @input=${(e: Event) => (this.histNamesInput = (e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter') void this.armHist();
          }}
        />
        <button
          class="chip-btn"
          title="arm the historian: record the listed symbols into the trace ring"
          @click=${() => void this.armHist()}
        >
          arm
        </button>
        <button
          class="chip-btn"
          title="clear the historian flight-recorder ring"
          ?disabled=${!chans.length}
          @click=${() => void this.ctl.dbgTraceClear().then(() => this.refreshCtl())}
        >
          clear ring
        </button>
      </div>
      ${
        chans.length
          ? html`
              <table class="plc-table">
                <thead>
                  <tr>
                    <th>channel</th>
                    <th>off</th>
                    <th>len</th>
                  </tr>
                </thead>
                <tbody>
                  ${chans.map(
                    (c, i) => html`
                      <tr>
                        <td>${c.name}</td>
                        <td>${c.off.toString()}</td>
                        <td>${c.len}</td>
                        <td>
                          <input
                            type="radio"
                            name="trendch"
                            .checked=${this.trendCh === i}
                            @change=${() => {
                              this.trendCh = i;
                              this.trendSamples = [];
                              this.trendLastSeq = 0n;
                            }}
                          />
                        </td>
                      </tr>
                    `,
                  )}
                </tbody>
              </table>
              <div class="plc-ops">
                <span class="plc-dim">decode</span>
                ${codecsForSize(chans[this.trendCh]?.len ?? 0).map(
                  (c) => html`
                    <button
                      class="chip-btn ${
                        this.trendCodecFor(chans[this.trendCh]).label === c.label ? 'active' : ''
                      }"
                      title=${`decode channel bytes as ${c.label}`}
                      @click=${() => {
                        this.trendCodecLabel = c.label;
                        this.trendSamples = [];
                        this.trendLastSeq = 0n;
                        this.requestUpdate();
                      }}
                    >
                      ${c.label}
                    </button>
                  `,
                )}
              </div>
              <div class="plc-trend">
                ${sparkline(this.trendSamples, 320, 48)}
                <span class="plc-dim">
                  ${chans[this.trendCh]?.name ?? ''}
                  ${
                    this.trendSamples.length
                      ? `= ${this.trendSamples[this.trendSamples.length - 1]}`
                      : '—'
                  }
                  (${this.trendSamples.length} samples)
                </span>
              </div>
            `
          : html`<p class="plc-dim">no historian channels armed</p>`
      }
    `;
  }

  // ---- events (MQTT/HA message feed + history) ------------------------

  private mqttTransportName(t: number): string {
    return ['auto', 'tcp', 'ssl', 'ws', 'wss'][t] ?? `t${t}`;
  }

  private mqttConnLabel(c: MqttConn): string {
    const scheme =
      c.transport === 3
        ? 'ws'
        : c.transport === 4
          ? 'wss'
          : c.transport === 1
            ? 'tcp'
            : c.transport === 2
              ? 'ssl'
              : c.tls
                ? 'ssl'
                : 'tcp';
    return `${scheme}://${c.host}:${c.port}`;
  }

  /** payload as display text: UTF-8 when printable, hex otherwise. */
  private mqttPayloadText(p: Uint8Array): string {
    if (!p.length) return '—';
    try {
      const s = new TextDecoder('utf-8', { fatal: true }).decode(p);
      if (/^[\x20-\x7e\t\r\n]*$/.test(s)) return s;
      return hex(p.subarray(0, 48)) + (p.length > 48 ? '…' : '');
    } catch {
      return hex(p.subarray(0, 48)) + (p.length > 48 ? '…' : '');
    }
  }

  private fmtMs(tsMs: bigint): string {
    const d = new Date(Number(tsMs));
    const p = (n: number, w = 2) => String(n).padStart(w, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
  }

  /** merged journal view: newest first across all connections. */
  private mqttFeed(): { conn: MqttConn; e: MqttJournalEntry }[] {
    const rows: { conn: MqttConn; e: MqttJournalEntry }[] = [];
    for (const c of this.mqttConns ?? []) {
      for (const e of this.mqttJournals.get(c.handle)?.entries ?? []) rows.push({ conn: c, e });
    }
    rows.sort((a, b) => (a.e.tsMs < b.e.tsMs ? 1 : -1));
    return rows.slice(0, 200);
  }

  /** Events & Alarms — the Debug section: rules, live events, the
      merged journal stream, and the historian trend. */
  private eventsPane(): TemplateResult {
    const st = this.alarmStats;
    const live = this.alarms ?? [];
    const chans = this.histChans ?? [];
    return html`
      <div class="tile-scroll">
        <h3>
          Events &amp; Alarms
          ${
            st
              ? html`<span class="plc-dim">
                  live ${st.live} · raised ${st.raised} · cleared ${st.cleared} · confirmed
                  ${st.confirmed}${st.dropped ? ` · dropped ${st.dropped}` : ''}
                </span>`
              : nothing
          }
        </h3>
        ${this.ctlOk === false ? this.ctlOfflineNote() : nothing}
        <h4>Rules <span class="plc-dim">compiled into the AlarmRules program</span></h4>
        ${this.alarmRulesEditor()}
        <h4>Live events</h4>
        ${
          live.length
            ? html`
                <table class="plc-table">
                  <thead>
                    <tr>
                      <th>id</th>
                      <th>sev</th>
                      <th>state</th>
                      <th>event</th>
                      <th>text</th>
                      <th>raised</th>
                      <th>ack</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${live.map(
                      (e) => html`
                        <tr>
                          <td>#${e.id}</td>
                          <td>${this.sevName(e.severity)}</td>
                          <td>${this.evStateName(e.state)}</td>
                          <td>cls${e.cls}/evt${e.eventId}</td>
                          <td>${e.text}</td>
                          <td>${this.fmtNs(e.raisedNs)}</td>
                          <td>
                            ${
                              e.state === 1
                                ? html`<button
                                    class="chip-btn"
                                    title="acknowledge this alarm event"
                                    @click=${() => void this.confirmAlarm(e.id)}
                                  >
                                    ack
                                  </button>`
                                : '—'
                            }
                          </td>
                        </tr>
                      `,
                    )}
                  </tbody>
                </table>
              `
            : html`<p class="plc-dim">no live events</p>`
        }
        <h4>Journal <span class="plc-dim">program events + MQTT feed, merged</span></h4>
        ${this.mergedEvents()}
        ${chans.length || this.histNamesInput ? this.historianCard(chans) : nothing}
      </div>
    `;
  }

  /** Merged journal stream — alarm transitions + MQTT messages, one
      filterable timeline. Shared by the Debug section and the dock. */
  private mergedEvents(): TemplateResult {
    interface Row {
      ms: number;
      src: string;
      sev: string;
      text: string;
    }
    const rows: Row[] = [
      ...(this.alarmHist ?? []).map((r) => ({
        ms: Number(r.tsNs / 1_000_000n),
        src: `evt#${r.journalId}`,
        sev: this.sevName(r.severity),
        text: `${this.evStateName(r.state)} · cls${r.cls}/evt${r.eventId} · ${r.text}`,
      })),
      ...this.mqttFeed().map(({ conn, e }) => ({
        ms: Number(e.tsMs),
        src: `mqtt#${conn.handle}`,
        sev: e.qos ? `qos${e.qos}` : 'rx',
        text: `${e.topic} · ${this.mqttPayloadText(e.payload)}`,
      })),
    ].sort((a, b) => b.ms - a.ms);
    const q = this.evFilter.trim().toLowerCase();
    const shown = q
      ? rows.filter((r) => `${r.src} ${r.sev} ${r.text}`.toLowerCase().includes(q))
      : rows;
    return html`
      <input
        class="fbd-in wide"
        placeholder="filter source / severity / text…"
        .value=${this.evFilter}
        @input=${(e: Event) => {
          this.evFilter = (e.target as HTMLInputElement).value;
          this.requestUpdate();
        }}
      />
      ${
        shown.length
          ? html`<table class="plc-table">
              <thead>
                <tr>
                  <th>time</th>
                  <th>src</th>
                  <th>sev</th>
                  <th>event</th>
                </tr>
              </thead>
              <tbody>
                ${shown.slice(0, 200).map(
                  (r) =>
                    html`<tr>
                      <td>${this.fmtMs(BigInt(r.ms))}</td>
                      <td class="plc-dim">${r.src}</td>
                      <td>${r.sev}</td>
                      <td>${r.text}</td>
                    </tr>`,
                )}
              </tbody>
            </table>`
          : html`<p class="plc-dim">${q ? 'no matching events' : 'no events journaled yet'}</p>`
      }
    `;
  }

  /** MQTT broker connection table — shared by Debug → Events and
      Configure → Services. */
  private mqttBrokersCard(): TemplateResult {
    const conns = this.mqttConns ?? [];
    return html`
      <h4>MQTT brokers</h4>
      ${
        conns.length
          ? html`
              <table class="plc-table">
                <thead>
                  <tr>
                    <th>hdl</th>
                    <th>broker</th>
                    <th>transport</th>
                    <th>state</th>
                    <th>journaled</th>
                  </tr>
                </thead>
                <tbody>
                  ${conns.map(
                    (c) => html`
                      <tr>
                        <td>#${c.handle}</td>
                        <td>
                          ${this.mqttConnLabel(c)}<br /><span class="plc-dim"
                            >${c.clientId || '—'}</span
                          >
                        </td>
                        <td>
                          ${this.mqttTransportName(c.transport)}${c.tls ? ' 🔒' : ''} ·
                          mqtt${c.mqttVersion}
                        </td>
                        <td>
                          ${c.state === 2 ? 'connected' : c.state === 1 ? 'connecting' : 'down'}
                        </td>
                        <td>${this.mqttJournals.get(c.handle)?.total ?? 0}</td>
                      </tr>
                    `,
                  )}
                </tbody>
              </table>
            `
          : html`<p class="plc-dim">
              no MQTT brokers connected yet — the journal fills once a program uses an MQTT block
              (FB_MqttRx / FB_Mqtt / FB_HaEntity).
            </p>`
      }
    `;
  }

  /** ~1.5 s poll while an mqtt-backed section is open. */
  private mqttTick = async (): Promise<void> => {
    if ((this.pane !== 'events' && this.pane !== 'services') || !this.ctlOk) {
      if (this.mqttTimer !== undefined) {
        clearInterval(this.mqttTimer);
        this.mqttTimer = undefined;
      }
      return;
    }
    await this.refreshCtl();
  };

  private ensureMqttTimer(): void {
    if (this.mqttTimer !== undefined) return;
    this.mqttTimer = window.setInterval(() => void this.mqttTick(), 1500);
  }

  // ---- deploy --------------------------------------------------------

  // ---- Configure: target / discovery / i/o map ----------------------

  /** Target — which backend + machine the IDE is bound to. */
  private targetSection(): TemplateResult {
    const ctl = this.ctl;
    const hubState = this.hub?.client.state ?? 'disconnected';
    return html`
      <div class="tile-scroll">
        <h3>Target <span class="plc-dim">compile/deploy backend + machine connection</span></h3>
        <h4>plc backend</h4>
        <div class="plc-ctlbar">
          <input
            class="fbd-in wide"
            title="URL of the tplc serve backend on the PLC host"
            .value=${ctl.url}
            @change=${(e: Event) => this.setCtlUrl((e.target as HTMLInputElement).value)}
          />
          <button
            class="chip-btn"
            title="re-probe the backend and refresh connection status"
            @click=${this.refreshCtl}
          >
            refresh
          </button>
          ${
            this.ctlOk === undefined
              ? nothing
              : html`<span class="${this.ctlOk ? 'plc-ok' : 'fbd-warn'}"
                  >${this.ctlOk ? 'connected' : 'unreachable'}</span
                >`
          }
        </div>
        ${this.ctlErr ? html`<p class="fbd-warn">${this.ctlErr}</p>` : nothing}
        <p class="plc-dim">
          Deploy works through the <code>tplc serve</code> backend on the PLC host — the same
          service this page was loaded from.
        </p>
        <h4>machine connection</h4>
        <p class="plc-dim">${this.hub?.prefs.url ?? '—'} · ${hubState}</p>
        ${
          this.rt
            ? html`<p class="plc-dim">
                rt: up ${this.rt.uptimeS}s · ${this.rt.progCount} progs (${this.rt.runningCount}
                running) · master ${this.rt.masterStatus} plc
                ${this.rt.plcStatus}${this.rt.version ? ` · ${this.rt.version}` : ''}
              </p>`
            : nothing
        }
      </div>
    `;
  }

  /** Discovery — what the project talks to + bus-scan status. */
  private discoverySection(): TemplateResult {
    this.ensureBusData();
    if (!this.busIfacesFetched) void this.refreshIfaces();
    const devices = this.project.fbd.pous.flatMap((p) =>
      p.networks.flatMap((n) =>
        n.blocks.filter((b) => b.kind === 'device').map((b) => ({ pou: p.name, b })),
      ),
    );
    return html`
      <div class="tile-scroll">
        <h3>
          Discovery
          <span class="plc-dim">fieldbus terminals · endpoints</span>
        </h3>
        <p class="plc-dim">
          Home Assistant instances and signal onboarding now live in the <b>Home Assistant</b>
          configure tab.
        </p>
        <h4>
          project endpoints
          <span class="plc-dim">${devices.length ? ` · ${devices.length}` : ''}</span>
        </h4>
        ${
          devices.length
            ? html`<table class="plc-table">
                <thead>
                  <tr>
                    <th>pou</th>
                    <th>instance</th>
                    <th>device</th>
                    <th>endpoint</th>
                    <th>channels</th>
                  </tr>
                </thead>
                <tbody>
                  ${devices.map(
                    ({ pou, b }) =>
                      html`<tr>
                        <td>${pou}</td>
                        <td>${b.instance ?? b.name ?? ''}</td>
                        <td>${b.type_ref}</td>
                        <td class="plc-dim">${b.endpoint || '(file channel)'}</td>
                        <td>${b.pins?.length ?? 0}</td>
                      </tr>`,
                  )}
                </tbody>
              </table>`
            : html`<p class="plc-dim">
                no device blocks yet — drop a terminal from the FBD palette's device group, or add
                channels on the I/O Map section.
              </p>`
        }
        <h4>
          live buses
          <span class="plc-dim">
            ecpump artifacts in ${this.busData?.simdir ?? '…'} — named buses qualify endpoints as
            <code>pdo=&lt;bus&gt;/&lt;endpoint&gt;</code>
          </span>
        </h4>
        ${this.busDefaultCard()}
        ${(this.busData?.buses ?? [])
          .filter((b) => b.name !== 'default')
          .map((b) => this.busCard(b))}
        ${this.busAddRow()} ${this.staleEndpointBlock()}
        ${
          this.busData?.fleet ||
          this.busData?.bus ||
          (this.busData?.buses ?? []).some((b) => b.fleet || b.bus)
            ? html`<details class="plc-busraw">
                <summary class="plc-dim">
                  raw artifacts — .fleet (pump --fleet input) · .bus (pdo= endpoint catalog,
                  bus-qualified)
                </summary>
                ${
                  this.busData?.fleet
                    ? html`<pre class="plc-dim plc-simlog">${this.busData.fleet}</pre>`
                    : nothing
                }
                ${this.busData?.bus ? this.busCatalogTable(this.busData.bus) : nothing}
              </details>`
            : nothing
        }
        ${
          !this.busData?.topology &&
          !this.busData?.fleet &&
          !this.busData?.bus &&
          !(this.busData?.buses ?? []).length
            ? html`<p class="plc-dim">
                no artifacts yet — run a scan, or start a bus pump (<code
                  >tplc-ec-pump --simdir ${this.busData?.simdir ?? '…'}</code
                >).
              </p>`
            : nothing
        }
      </div>
    `;
  }

  private ensureBusData(): void {
    if (this.busData || this.busDataLoading) return;
    this.busDataLoading = true;
    void this.refreshBus().finally(() => {
      this.busDataLoading = false;
    });
  }

  /** GET /bus — ecpump's published artifacts (.topology/.fleet/.bus). */
  private async refreshBus(): Promise<void> {
    try {
      const r = await fetch(`${this.ctl.url}/bus`);
      if (!r.ok) return;
      this.busData = (await r.json()) as typeof this.busData;
      this.requestUpdate();
    } catch {
      /* backend down — leave stale/empty state */
    }
  }

  /** `iface_list` meta-op — host NICs for the raw-NIC select. Applies the
      sole-physical-NIC auto-pick (same rule the Tether examples use) as
      the transport default only while the user hasn't picked one. */
  private async refreshIfaces(): Promise<void> {
    this.busIfacesFetched = true;
    try {
      const r = await this.ctl.meta<{
        ifaces: { name: string; kind: string; state: string; mac: string; mtu: string }[];
        auto: string;
        raw_capable?: boolean;
      }>('iface_list');
      this.busIfaces = r.ifaces ?? [];
      this.busIfaceAuto = r.auto ?? '';
      this.busRawCapable = r.raw_capable ?? null;
      this.busIfaceErr = '';
    } catch (e) {
      /* no backend or op missing — UDP stays the default, NIC input
         falls back to free text */
      this.busIfaceErr = `NIC list unavailable (${e instanceof Error ? e.message : e}) — enter the interface name`;
    }
    this.requestUpdate();
  }

  /* ---------------- multi-bus manager ---------------- */

  /** Draft for one bus's link editor — created lazily. Key '' is the
      default (root) bus, '*' the "add bus" form, otherwise the bus
      name. */
  private busDraft(name: string): BusDraft {
    let d = this.busDrafts.get(name);
    if (!d) {
      d = {
        name,
        link: '',
        peer: '127.0.0.1',
        port: 34980,
        iface: '',
        hz: 500,
        ifaceCustom: false,
        scanBusy: false,
        log: '',
        primed: false,
      };
      this.busDrafts.set(name, d);
    }
    return d;
  }

  /** Draft prefilled once from a GET /bus entry's saved link config. */
  private busDraftFor(b: BusArtifact): BusDraft {
    const d = this.busDraft(b.name === 'default' ? '' : b.name);
    if (!d.primed) {
      d.primed = true;
      if (b.kind === 'raw' || b.kind === 'udp') d.link = b.kind;
      if (b.peer) d.peer = b.peer;
      if (b.port) d.port = b.port;
      if (b.iface) d.iface = b.iface;
      if (b.hz) d.hz = b.hz;
    }
    return d;
  }

  /** Effective transport for a draft — '' resolves like the old
      single-bus default: raw when the sole-physical-NIC auto-pick
      exists, else UDP. */
  private busLinkOf(d: BusDraft): 'udp' | 'raw' {
    return d.link || (this.busIfaceAuto ? 'raw' : 'udp');
  }

  /** The default (root) bus card — unqualified endpoints, artifacts
      in simdir directly. Can be configured + pump-managed like any
      named bus ('default' in buses.json). */
  private busDefaultCard(): TemplateResult | typeof nothing {
    const def = (this.busData?.buses ?? []).find((b) => b.name === 'default');
    const d = def ? this.busDraftFor(def) : this.busDraft('');
    const managed = def?.configured !== false && !!def;
    const hasArtifacts = !!(this.busData?.topology || this.busData?.fleet || this.busData?.bus);
    if (!def && !hasArtifacts) return nothing;
    return html` <div class="plc-buscard">
      <div class="plc-buscard-h">
        <b>default</b>
        <span class="plc-dim">
          root bus — endpoints unqualified ·
          ${hasArtifacts ? 'artifacts present' : 'no artifacts yet'}
        </span>
        ${def ? this.busStatusChip(def) : nothing}
        <span class="plc-ops" style="margin-left:auto">
          <button
            class="chip-btn"
            title="persist the link fields as the default bus config (buses.json)"
            @click=${() => void this.onBusSave('default', d)}
          >
            save
          </button>
          ${
            managed
              ? html` <button
                    class="chip-btn"
                    ?disabled=${!!def?.running}
                    title="start the managed tplc-ec-pump for the default bus"
                    @click=${() => void this.onBusStartStop('default', true)}
                  >
                    ▶ start
                  </button>
                  <button
                    class="chip-btn"
                    ?disabled=${!def?.running}
                    title="stop the managed pump"
                    @click=${() => void this.onBusStartStop('default', false)}
                  >
                    ■ stop
                  </button>`
              : nothing
          }
          ${
            def || hasArtifacts
              ? html`<button
                  class="chip-btn"
                  title="remove the default bus — stops its pump and deletes root bus artifacts"
                  @click=${() => void this.onBusDelete('default')}
                >
                  remove
                </button>`
              : nothing
          }
        </span>
      </div>
      ${this.busLinkFields(d)}
      <div class="plc-ops">
        <button
          class="chip-btn"
          title="run tplc-ec-pump --scan against the selected link into the root simdir"
          ?disabled=${d.scanBusy}
          @click=${() => void this.onBusScanFor(d)}
        >
          ${d.scanBusy ? 'scanning…' : 'scan bus'}
        </button>
        <button
          class="chip-btn"
          title="reload bus artifacts and the host NIC list"
          @click=${() => {
            void this.refreshBus();
            void this.refreshIfaces();
          }}
        >
          refresh
        </button>
      </div>
      ${d.log ? html`<pre class="plc-dim plc-simlog">${d.log}</pre>` : nothing}
      ${this.busTree('', this.busData?.topology)}
    </div>`;
  }

  /** Running/stopped/exited chip for a managed bus. */
  private busStatusChip(b: BusArtifact): TemplateResult {
    if (b.running)
      return html`<span class="plc-busstat plc-busstat-run" title="pump pid ${b.pid ?? '?'}">
        ● running${b.pid ? html` <span class="plc-dim">pid ${b.pid}</span>` : nothing}
      </span>`;
    if (b.exit !== undefined)
      return html`<span
        class="plc-busstat plc-busstat-exit"
        title=${b.logtail ? `pump exited:\n${b.logtail}` : `pump exited — see <simdir>/${b.name}/pump.log`}
        >exited ${b.exit}</span
      >`;
    return html`<span class="plc-busstat">stopped</span>`;
  }

  /** One named-bus card: link summary + pump status, editable link
      fields (scan tests them, save persists them as the bus config),
      lifecycle buttons, and that bus's terminal tree with
      bus-qualified endpoints. */
  private busCard(b: BusArtifact): TemplateResult {
    const d = this.busDraftFor(b);
    const managed = b.configured !== false;
    const linkDesc =
      b.kind === 'raw'
        ? `raw ${b.iface ?? ''}`
        : b.kind === 'udp'
          ? `udp ${b.peer ?? ''}:${b.port ?? ''}`
          : '';
    return html` <div class="plc-buscard">
      <div class="plc-buscard-h">
        <b>${b.name}</b>
        <span class="plc-dim">
          ${linkDesc}${b.hz ? ` · ${b.hz} Hz` : ''} · endpoints
          <code>${b.name}/&lt;endpoint&gt;</code>
        </span>
        ${this.busStatusChip(b)}
        ${
          managed
            ? nothing
            : html`<span
                class="plc-warn"
                title="artifact dir without a buses.json config — save the link fields to adopt it"
                >unmanaged</span
              >`
        }
        <span class="plc-ops" style="margin-left:auto">
          <button
            class="chip-btn"
            title="persist the link fields as this bus's config (buses.json) — restarts the pump when running"
            @click=${() => void this.onBusSave(b.name, d)}
          >
            save
          </button>
          ${
            managed
              ? html` <button
                    class="chip-btn"
                    ?disabled=${!!b.running}
                    title="start the managed tplc-ec-pump for this bus"
                    @click=${() => void this.onBusStartStop(b.name, true)}
                  >
                    ▶ start
                  </button>
                  <button
                    class="chip-btn"
                    ?disabled=${!b.running}
                    title="stop the managed pump"
                    @click=${() => void this.onBusStartStop(b.name, false)}
                  >
                    ■ stop
                  </button>
                  <button
                    class="chip-btn"
                    title="remove the bus config — the pump stops and <simdir>/${b.name}/ artifacts stay"
                    @click=${() => void this.onBusDelete(b.name)}
                  >
                    remove
                  </button>`
              : nothing
          }
        </span>
      </div>
      ${this.busLinkFields(d)}
      <div class="plc-ops">
        <button
          class="chip-btn"
          title="run tplc-ec-pump --scan on this bus's link — artifacts land in <simdir>/${b.name}/"
          ?disabled=${d.scanBusy}
          @click=${() => void this.onBusScanFor(d)}
        >
          ${d.scanBusy ? 'scanning…' : 'scan bus'}
        </button>
        ${
          b.running
            ? html`<span class="plc-dim">pump pid ${b.pid ?? ''} — artifacts refresh live</span>`
            : nothing
        }
      </div>
      ${d.log ? html`<pre class="plc-dim plc-simlog">${d.log}</pre>` : nothing}
      ${
        !b.running && b.logtail
          ? html`<pre class="plc-warn plc-simlog" style="white-space:pre-wrap">${b.logtail}</pre>`
          : nothing
      }
      ${this.busTree(b.name, b.topology ?? '')}
      ${
        b.fleet || b.bus
          ? html`<details class="plc-busraw">
              <summary class="plc-dim">raw artifacts — .fleet · .bus</summary>
              ${b.fleet ? html`<pre class="plc-dim plc-simlog">${b.fleet}</pre>` : nothing}
              ${b.bus ? this.busCatalogTable(b.bus) : nothing}
            </details>`
          : nothing
      }
    </div>`;
  }

  /** "+ bus" row — name + link fields + hz, saved via bus_save. A
      matching artifact dir is adopted (becomes managed). */
  private busAddRow(): TemplateResult {
    const d = this.busDraft('*');
    const name = this.busNewName.trim();
    const nameOk = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(name);
    return html` <div class="plc-buscard plc-buscard-new">
      <div class="plc-buscard-h">
        <b>+ bus</b>
        <span class="plc-dim">
          another NIC or UDP peer — its own pump process and endpoint namespace
        </span>
      </div>
      <div class="plc-ops plc-buslink">
        <input
          class="fbd-in"
          style="width:120px"
          placeholder="bus name"
          title="bus name — endpoints become pdo=<name>/<endpoint>; 'default' is the root bus"
          .value=${this.busNewName}
          @input=${(e: Event) => {
            this.busNewName = (e.target as HTMLInputElement).value;
            this.requestUpdate();
          }}
        />
        ${this.busLinkFields(d)}
        <button
          class="chip-btn"
          ?disabled=${!nameOk}
          title=${
            nameOk
              ? `save the bus config — 'default' is the unqualified root bus`
              : 'bus name: 1-32 chars of [A-Za-z0-9_.-]'
          }
          @click=${() => void this.onBusSaveNew()}
        >
          add bus
        </button>
      </div>
      ${d.log ? html`<pre class="plc-dim plc-simlog">${d.log}</pre>` : nothing}
    </div>`;
  }

  /** Project endpoints claimed by device blocks but present on no
      bus — the cross-bus version of the old per-tree stale list. */
  private staleEndpointBlock(): TemplateResult | typeof nothing {
    const claimed = this.deviceEndpointMap();
    if (!claimed.size) return nothing;
    const stale = [...claimed.entries()].filter(([k]) => !this.endpointOnBus(k));
    if (!stale.length) return nothing;
    return html`<h4 class="plc-warn">${stale.length} project endpoint(s) not on any bus</h4>
      ${stale.map(
        ([ep, ref]) =>
          html`<div class="plc-busterm plc-busterm-stale">
            <span class="plc-warn">⚠</span>
            <code>${ep}</code>
            <span class="plc-dim">claimed by ${ref.pouName}</span>
            <button
              class="chip-btn"
              title="open the block claiming this endpoint"
              @click=${() => this.jumpToDevice(ref)}
            >
              open
            </button>
          </div>`,
      )}`;
  }

  /** Every endpoint key present on any bus — unqualified for the
      default bus, '<bus>/<key>' for named buses. */
  private allBusEndpointKeys(): Set<string> {
    const s = new Set<string>();
    const add = (topo: string | null | undefined, prefix: string) => {
      for (const sl of parseBusTopology(topo ?? ''))
        if (sl.key) s.add(prefix ? `${prefix}/${sl.key}` : sl.key);
    };
    add(this.busData?.topology, '');
    for (const b of this.busData?.buses ?? []) if (b.name !== 'default') add(b.topology, b.name);
    return s;
  }

  /** true when a project endpoint names a key present on some bus.
      Unqualified claims also match a named bus's key — the same
      catalog-add-before-naming case `endpointClaim` recognizes. */
  private endpointOnBus(ep: string): boolean {
    const keys = this.allBusEndpointKeys();
    if (keys.has(ep)) return true;
    return !ep.includes('/') && [...keys].some((k) => k.endsWith(`/${ep}`));
  }

  /** Bus topology entries for tree rendering — the default bus first
      (unqualified), then each named bus (prefix = bus name). The
      'default' config's artifacts are the root fields, already
      covered, so it's skipped here. */
  private busTopologyEntries(): {
    name: string;
    prefix: string;
    topology?: string | null | undefined;
  }[] {
    const out: { name: string; prefix: string; topology?: string | null | undefined }[] = [
      { name: 'default', prefix: '', topology: this.busData?.topology },
    ];
    for (const b of this.busData?.buses ?? [])
      if (b.name !== 'default') out.push({ name: b.name, prefix: b.name, topology: b.topology });
    return out;
  }

  private discoveredDeviceSpecs(): DiscoveredDeviceSpec[] {
    const out: DiscoveredDeviceSpec[] = [];
    const seen = new Set<string>();
    const bindings = projectIoBindingsEx(this.project);
    for (const be of this.busTopologyEntries()) {
      if (!be.topology) continue;
      for (const slave of parseBusTopology(be.topology)) {
        const spec = mkDiscoveredDeviceEx(bindings, slave);
        if (!spec?.endpoint) continue;
        if (be.prefix) spec.endpoint = `${be.prefix}/${spec.endpoint}`;
        if (seen.has(spec.endpoint)) continue;
        seen.add(spec.endpoint);
        out.push(spec);
      }
    }
    return out;
  }

  /** Link picker fields shared by every bus card — transport seg
      (EtherCAT/UDP vs raw NIC), transport fields, cycle rate. */
  private busLinkFields(d: BusDraft): TemplateResult {
    const link = this.busLinkOf(d);
    const seg = (v: 'udp' | 'raw', label: string, title: string) =>
      html` <button
        class="chip-btn ${link === v ? 'active' : ''}"
        title=${title}
        @click=${() => {
          d.link = v;
          this.requestUpdate();
        }}
      >
        ${label}
      </button>`;
    return html` <div class="plc-ops plc-buslink">
      ${seg('udp', 'EtherCAT/UDP', 'UDP datagrams carrying Ethernet frames — no raw-socket privileges needed (slave-chain emulator, remote labs)')}
      ${seg('raw', 'raw NIC', 'AF_PACKET master on a physical NIC — the real EtherCAT path (needs CAP_NET_RAW / runec)')}
      ${link === 'udp' ? this.busUdpFields(d) : this.busRawFields(d)}
      <input
        class="fbd-in"
        style="width:56px"
        type="number"
        min="1"
        title="pump cycle rate (Hz)"
        .value=${String(d.hz)}
        @input=${(e: Event) => (d.hz = Math.max(1, parseInt((e.target as HTMLInputElement).value, 10) || 500))}
      />
      <span class="plc-dim" style="align-self:center">Hz</span>
    </div>`;
  }

  private busUdpFields(d: BusDraft): TemplateResult {
    /* the default bus keeps the historical id — named buses suffix */
    const dlId = d.name ? `plc-bus-peers-${d.name}` : 'plc-bus-peers';
    return html` <input
        class="fbd-in"
        style="width:110px"
        list=${dlId}
        title="UDP peer hosting the slave chain"
        placeholder="peer"
        .value=${d.peer}
        @input=${(e: Event) => (d.peer = (e.target as HTMLInputElement).value)}
      />
      <datalist id=${dlId}>
        <option value="127.0.0.1"></option>
        <option value="::1"></option>
        ${this.busPeerRecent.map((p) => html`<option value=${p}></option>`)}
      </datalist>
      <input
        class="fbd-in"
        style="width:70px"
        title="UDP port"
        type="number"
        .value=${String(d.port)}
        @input=${(e: Event) => (d.port = parseInt((e.target as HTMLInputElement).value, 10) || 34980)}
      />`;
  }

  private busRawFields(d: BusDraft): TemplateResult {
    const capWarn =
      this.busRawCapable === false
        ? html`<span
            class="plc-warn"
            style="align-self:center;cursor:help"
            title=${'raw EtherCAT (AF_PACKET) needs CAP_NET_RAW. Options: (a) install runec (github.com/ulikoehler/runec) — scans auto-elevate once it is on PATH; (b) run tplc serve via sudo; (c) sudo setcap cap_net_raw+ep tplc-ec-pump; or use EtherCAT/UDP'}
          >
            ⚠ no CAP_NET_RAW
          </span>`
        : nothing;
    const ifs = this.busIfaces;
    const iface = d.iface || this.busIfaceAuto;
    if (!ifs?.length || d.ifaceCustom)
      return html`${capWarn}<input
          class="fbd-in"
          style="width:110px"
          title="raw NIC name (e.g. enp3s0)"
          placeholder="iface"
          .value=${iface}
          @input=${(e: Event) => (d.iface = (e.target as HTMLInputElement).value)}
        />${
          ifs?.length
            ? html`<button
                class="chip-btn"
                title="back to detected NICs"
                @click=${() => {
                  d.ifaceCustom = false;
                  this.requestUpdate();
                }}
              >
                list
              </button>`
            : this.busIfaceErr
              ? html`<span class="plc-dim plc-busiface-err" title=${this.busIfaceErr}
                  >NIC list unavailable — manual entry</span
                >`
              : nothing
        }`;
    const opt = (i: (typeof ifs)[number]) =>
      html`<option value=${i.name} ?selected=${i.name === iface}>
        ${i.name} · ${i.kind} · ${i.state}${i.name === this.busIfaceAuto ? ' · auto' : ''} ·
        ${i.mac}
      </option>`;
    const phys = ifs.filter((i) => i.kind === 'ethernet' || i.kind === 'wireless');
    const virt = ifs.filter((i) => i.kind !== 'ethernet' && i.kind !== 'wireless');
    return html`${capWarn}<select
        class="fbd-in"
        title="raw NIC — AF_PACKET EtherCAT master"
        @change=${(e: Event) => {
          const v = (e.target as HTMLSelectElement).value;
          if (v === '__custom') d.ifaceCustom = true;
          else d.iface = v;
          this.requestUpdate();
        }}
      >
        <option value="" ?selected=${!iface}>pick NIC…</option>
        ${phys.length ? html`<optgroup label="physical">${phys.map(opt)}</optgroup>` : nothing}
        ${virt.length ? html`<optgroup label="virtual">${virt.map(opt)}</optgroup>` : nothing}
        <option value="__custom">other…</option>
      </select>`;
  }

  /** bus_scan for one bus's draft — named buses write into
      <simdir>/<name>/, the default bus into simdir root. */
  private async onBusScanFor(d: BusDraft): Promise<void> {
    const link = this.busLinkOf(d);
    const busName = d.name === '*' ? this.busNewName.trim() : d.name;
    if (d.name === '*' && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(busName)) {
      d.log = 'scan needs a valid bus name first (or save the bus, then scan from its card)';
      this.requestUpdate();
      return;
    }
    const busParam = busName && busName !== 'default' ? busName : undefined;
    if (link === 'raw' && !(d.iface || this.busIfaceAuto).trim()) {
      d.log = 'pick an interface first (or switch to EtherCAT/UDP)';
      this.requestUpdate();
      return;
    }
    d.scanBusy = true;
    d.log = '';
    this.requestUpdate();
    try {
      const r = await this.ctl.meta<{
        exit: number;
        stderr: string;
        stdout?: string;
        timed_out?: boolean;
        fleet: string;
      }>('bus_scan', {
        ...(busParam ? { bus: busParam } : {}),
        ...(link === 'raw'
          ? { iface: (d.iface || this.busIfaceAuto).trim() }
          : { peer: d.peer, port: d.port }),
      });
      d.log = [r.stdout?.trim(), r.stderr?.trim()].filter(Boolean).join('\n');
      if (r.exit !== 0 && !r.timed_out)
        d.log += `${d.log ? '\n' : ''}(scan exited ${r.exit} — EtherCAT discovery needs a live bus or UDP slave chain)`;
      if (link === 'udp' && d.peer.trim() && !this.busPeerRecent.includes(d.peer.trim())) {
        this.busPeerRecent = [d.peer.trim(), ...this.busPeerRecent].slice(0, 6);
      }
      await this.refreshBus();
    } catch (e) {
      d.log = `bus scan failed: ${e instanceof Error ? e.message : e}`;
    } finally {
      d.scanBusy = false;
      this.requestUpdate();
    }
  }

  /** bus_save — persist a bus config; '' maps to the 'default' root
      bus. Restarts a running pump automatically when the link changed. */
  private async onBusSave(name: string, d: BusDraft): Promise<void> {
    const link = this.busLinkOf(d);
    const busName = name === '' ? 'default' : name;
    try {
      await this.ctl.meta('bus_save', {
        name: busName,
        kind: link,
        ...(link === 'raw'
          ? { iface: (d.iface || this.busIfaceAuto).trim() }
          : { peer: d.peer.trim(), port: d.port }),
        hz: d.hz,
      });
      this.flash(`bus '${busName}' saved`);
      await this.refreshBus();
    } catch (e) {
      d.log = `save failed: ${e instanceof Error ? e.message : e}`;
      this.requestUpdate();
    }
  }

  /** Add-bus form submit — validates the name then saves. */
  private async onBusSaveNew(): Promise<void> {
    const name = this.busNewName.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(name)) {
      this.busDraft('*').log = 'bus name: 1-32 chars of [A-Za-z0-9_.-]';
      this.requestUpdate();
      return;
    }
    await this.onBusSave(name, this.busDraft('*'));
    this.busNewName = '';
  }

  private async onBusStartStop(name: string, start: boolean): Promise<void> {
    try {
      await this.ctl.meta(start ? 'bus_start' : 'bus_stop', { name });
      this.flash(start ? `bus '${name}' starting` : `bus '${name}' stopping`);
    } catch (e) {
      this.flash(`${start ? 'start' : 'stop'} failed: ${e instanceof Error ? e.message : e}`);
    }
    await this.refreshBus();
  }

  private async onBusDelete(name: string): Promise<void> {
    try {
      await this.ctl.meta('bus_delete', { name });
      this.flash(`bus '${name}' removed`);
    } catch (e) {
      this.flash(`remove failed: ${e instanceof Error ? e.message : e}`);
    }
    await this.refreshBus();
  }

  /** Device blocks in the project claiming a bus endpoint — the
      project↔bus diff base for mapped/conflict badges and the
      "add" buttons. */
  private deviceEndpointMap(): Map<string, { pouId: string; pouName: string; net: number }> {
    const m = new Map<string, { pouId: string; pouName: string; net: number }>();
    for (const pou of this.project.fbd.pous)
      pou.networks.forEach((net, i) => {
        for (const b of net.blocks)
          if (b.kind === 'device' && b.endpoint)
            m.set(b.endpoint, { pouId: pou.id, pouName: pou.name, net: i });
      });
    return m;
  }

  /** The device block claiming `ep`, if any. Exact matches win; a
      bus-qualified endpoint also claims an unqualified block with the
      same key when the root bus does not own that key — that is a
      terminal added from the offline catalog/palette before the bus
      was named, not a second physical terminal. A block qualified with
      a *different* bus is deliberately not a match. */
  private endpointClaim(ep: string): { pouId: string; pouName: string; net: number } | undefined {
    const map = this.deviceEndpointMap();
    const exact = map.get(ep);
    if (exact) return exact;
    if (!ep.includes('/')) return undefined;
    const key = endpointKey(ep);
    if (this.allBusEndpointKeys().has(key)) return undefined;
    return map.get(key);
  }

  /** .topology → segmented bus tree for ONE bus: EK1100 groups =
      physical locations, terminals show channels/endpoint/coverage
      and add themselves as device blocks in one click. @p prefix is
      the bus name ('' for the default bus) — device endpoints are
      stored bus-qualified as '<bus>/<endpoint>'. */
  private busTree(prefix = '', topology?: string | null): TemplateResult | typeof nothing {
    const text = topology ?? this.busData?.topology;
    if (!text) return nothing;
    const slaves = parseBusTopology(text);
    if (!slaves.length) return html`<pre class="plc-dim plc-simlog">${text}</pre>`;

    const qual = (k: string) => (prefix && k ? `${prefix}/${k}` : k);
    const segs = busSegments(slaves);
    const unmapped = segs
      .flatMap((g) => g.terminals)
      .filter((t) => t.key && !this.endpointClaim(qual(t.key)) && t.supported !== false);

    return html`
      <h4>
        bus ${prefix || 'default'}
        <span class="plc-dim">${slaves.length} slave(s) · ${segs.length} segment(s)</span>
        ${
          unmapped.length > 1
            ? html`<button
                class="chip-btn"
                title="create device blocks for every unmapped terminal — auto %I/%Q allocation + PDO endpoint"
                @click=${() => this.addAllBusDevices(unmapped, undefined, prefix)}
              >
                + add ${unmapped.length} unmapped
              </button>`
            : nothing
        }
      </h4>
      ${segs.map(
        (seg) => html`
          <div class="plc-busseg">
            <h5 class="plc-busseg-h">
              ${
                seg.coupler
                  ? html`◆ ${seg.coupler.part || 'EK1100'} — segment ${seg.idx}
                      <span class="plc-dim"
                        >${seg.coupler.key ?? ''}${seg.coupler.name ? ` · ${seg.coupler.name}` : ''}</span
                      >`
                  : html`◇ no coupler — chain head`
              }
            </h5>
            ${
              seg.terminals.length
                ? seg.terminals.map((t) => this.busTermRow(t, undefined, prefix))
                : html`<div class="plc-dim plc-busterm">no terminals</div>`
            }
          </div>
        `,
      )}
    `;
  }

  /** Libraries that model external entities/devices rather than pure
      control logic — listed in the FBD workbench Devices panel. */
  private static ENTITY_LIBS = ENTITY_LIB_RE;

  /** The Devices document (workbench tab + rail entry): everything that
      can become a block — the live EtherCAT bus, service entities
      (HomeAssistant, MQTT, IO-Link, …) and the offline terminal
      catalog. Inserts land in the chosen target POU's FBD network. */
  private devicesDoc(): TemplateResult {
    this.ensureBusData();
    const pou =
      this.project.fbd.pous.find((p) => p.id === this.devTargetPou) ?? this.busDeviceTarget();
    const entities = this.catGroups.filter((g) =>
      g.items.some((i) => i.lib && TetherPlcIde.ENTITY_LIBS.test(i.lib)),
    );
    if (!pou) {
      return html`<div class="plc-dev-doc tile-scroll">
        <h3>Devices</h3>
        <p class="plc-dim">
          no POU yet — add a program with <b>+PRG</b> in the Explorer first; device blocks live
          inside a program's FBD network.
        </p>
      </div>`;
    }
    return html`
      <div class="plc-dev-doc tile-scroll">
        <div class="plc-dev-head">
          <h3>Devices</h3>
          <span class="plc-dim">live bus · entities · terminals →</span>
          <select
            title="target POU — added blocks land in this program's FBD network"
            @change=${(e: Event) => {
              this.devTargetPou = (e.target as HTMLSelectElement).value;
              sessionStorage.setItem('plc.devTarget', this.devTargetPou);
            }}
          >
            ${this.project.fbd.pous.map(
              (p) => html`<option value=${p.id} ?selected=${p.id === pou.id}>${p.name}</option>`,
            )}
          </select>
          <button
            class="chip-btn"
            title="reload bus artifacts"
            @click=${() => void this.refreshBus()}
          >
            refresh
          </button>
        </div>
        ${this.busTopologyEntries().map((be) => {
          const slaves = be.topology ? parseBusTopology(be.topology) : [];
          if (!slaves.length) return nothing;
          const segs = busSegments(slaves);
          const qual = (k: string) => (be.prefix && k ? `${be.prefix}/${k}` : k);
          const unmapped = segs
            .flatMap((g) => g.terminals)
            .filter((t) => t.key && !this.endpointClaim(qual(t.key)) && t.supported !== false);
          return html`<div class="plc-dev-sec">
            <h5 class="plc-busseg-h">
              EtherCAT bus ${be.name}
              <span class="plc-dim">${slaves.length} slave(s) · ${segs.length} segment(s)</span>
              ${
                unmapped.length > 1
                  ? html`<button
                      class="chip-btn"
                      title="wired blocks for every unmapped terminal"
                      @click=${() => this.addAllBusDevices(unmapped, pou, be.prefix)}
                    >
                      + add ${unmapped.length}
                    </button>`
                  : nothing
              }
            </h5>
            ${segs.map(
              (seg) => html`
                ${
                  seg.coupler
                    ? html`<div class="plc-dim plc-dev-seg">
                        ◆ ${seg.coupler.part || 'EK1100'} — segment ${seg.idx}
                      </div>`
                    : nothing
                }
                ${seg.terminals.map((t) => this.busTermRow(t, pou, be.prefix))}
              `,
            )}
          </div>`;
        })}
        ${this.haBusAdded ? this.haSection(pou) : this.haBusAddRow()}
        ${
          entities.length
            ? html`<div class="plc-dev-sec">
                <h5 class="plc-busseg-h">
                  entities <span class="plc-dim">homeassistant · mqtt · fieldbus services</span>
                </h5>
                ${entities.map(
                  (g) => html`
                    <div class="plc-dim plc-dev-seg">${g.name}</div>
                    <div class="plc-dev-items">
                      ${g.items.map(
                        (i) =>
                          html`<button
                            class="chip-btn"
                            title=${i.hint}
                            @click=${() => this.addEntityBlock(i, pou)}
                          >
                            + ${i.label}
                          </button>`,
                      )}
                    </div>
                  `,
                )}
              </div>`
            : nothing
        }
        <div class="plc-dev-sec">
          <h5 class="plc-busseg-h">
            terminal catalog <span class="plc-dim">offline design — no scan needed</span>
          </h5>
          <div class="plc-dev-items">
            ${TERMINALS.map(
              (t) =>
                html`<span class="plc-dev-term">
                  <button
                    class="chip-btn"
                    title="${t.label}${t.pdoKey ? ` — pdo ${t.pdoKey}.cN` : ' — file-transport channel'}"
                    @click=${() => {
                      if (this.addTerminalDevice(t, false, pou)) {
                        this.save();
                        this.flash(`added ${t.part} — ${pou.name}`);
                      }
                    }}
                  >
                    + ${t.part}
                  </button>
                  <button
                    class="chip-btn plc-dev-zap"
                    title="add ${t.part} wired — declared vars + wires per channel"
                    @click=${() => {
                      if (this.addTerminalDevice(t, true, pou)) {
                        this.save();
                        this.flash(`added ${t.part} wired`);
                      }
                    }}
                  >
                    ⚡
                  </button>
                </span>`,
            )}
          </div>
        </div>
      </div>
    `;
  }

  private busTermRow(s: BusSlave, pou?: Pou, prefix = ''): TemplateResult {
    const qual = (k: string) => (prefix && k ? `${prefix}/${k}` : k);
    const ep = s.key ? qual(s.key) : '';
    const ref = ep ? this.endpointClaim(ep) : undefined;
    const uns = s.supported === false;
    const hex = (v?: number) =>
      v !== undefined ? `0x${v.toString(16).toUpperCase().padStart(8, '0')}` : '?';
    return html`
      <div class="plc-busterm ${uns ? 'plc-busterm-uns' : ''}">
        <span class="plc-dim">${s.i}</span>
        <b>${s.part || 'unknown'}</b>
        <span>${channelSummary(s)}</span>
        ${s.name ? html`<span class="plc-dim" title=${s.name}>${s.name}</span>` : nothing}
        <span class="plc-dim">${ep}</span>
        ${s.tx ? html`<span class="plc-dim" title="tx PDO bytes → %I">tx${s.tx}</span>` : nothing}
        ${s.rx ? html`<span class="plc-dim" title="rx PDO bytes → %Q">rx${s.rx}</span>` : nothing}
        ${
          uns
            ? html`<span
                class="plc-warn"
                title="on the bus but not in Tether's fleet catalog — add the part to BeckhoffFleet.hpp fleetModuleCatalog"
                >unsupported ${hex(s.vendor)}/${hex(s.product)}</span
              >`
            : ref
              ? html`<button
                  class="chip-btn plc-busterm-ok"
                  title="endpoint claimed by a device block in ${ref.pouName} — click to open"
                  @click=${() => this.jumpToDevice(ref)}
                >
                  mapped ✓
                </button>`
              : s.key
                ? html`<button
                      class="chip-btn"
                      title="create a device block: ${channelSummary(s)} pins, auto %I/%Q base, endpoint ${ep}"
                      @click=${() => {
                        if (this.addBusDevice(s, false, pou, prefix)) {
                          this.save();
                          this.flash(`added ${s.part} as device — ${ep}`);
                        }
                      }}
                    >
                      + device
                    </button>
                    <button
                      class="chip-btn"
                      title="autoconnect: device block + a declared POU var per channel, wired to the pin — usable from ST/FBD by name"
                      @click=${() => {
                        if (this.addBusDevice(s, true, pou, prefix)) {
                          this.save();
                          this.flash(
                            `added ${s.part} wired — ${(s.di ?? 0) + (s.do ?? 0) + (s.ai ?? 0) + (s.ao ?? 0)} channel(s) linked`,
                          );
                        }
                      }}
                    >
                      ⚡ wire
                    </button>`
                : nothing
        }
      </div>
    `;
  }

  /** Target POU for discovery-add: the open editor's POU, else the
      first program, else the first POU. */
  private busDeviceTarget(): Pou | undefined {
    return (
      this.project.fbd.pous.find((p) => p.id === this.selPou) ??
      this.project.fbd.pous.find((p) => p.kind === 'program') ??
      this.project.fbd.pous[0]
    );
  }

  /** Network a device/entity insert lands in: the selected network
      when it's the open FBD one, else the first FBD network (created
      if the POU has none). */
  private deviceTargetNet(pou: Pou): number {
    if (pou.id === this.selPou && pou.networks[this.selNet]?.kind === 'fbd') return this.selNet;
    let ni = pou.networks.findIndex((n) => n.kind === 'fbd');
    if (ni < 0) {
      pou.networks.push({
        id: `net${pou.networks.length + 1}`,
        kind: 'fbd',
        label: 'devices',
        comments: [],
        assocs: [],
        labels: [],
        jumps: [],
        returns: [],
        blocks: [],
        wires: [],
      });
      ni = pou.networks.length - 1;
    }
    return ni;
  }

  /** Swap a pou object so canvas's .pou dirty-check re-renders. */
  private commitPou(pou: Pou): void {
    const pi = this.project.fbd.pous.findIndex((p) => p === pou);
    if (pi >= 0) this.project.fbd.pous[pi] = { ...pou, networks: [...pou.networks] };
  }

  private deviceInsertBaseY(net: Network): number {
    const rows = (b: Block): number => {
      if (b.kind === 'variable') return 4;
      if (b.kind === 'device' || b.kind === 'st')
        return (Math.max(2, (b.pins?.length ?? 0) + 1) * 12) / 7;
      return 8;
    };
    return net.blocks.reduce((y, b) => Math.max(y, b.pos.y + Math.ceil(rows(b)) + 2), 2);
  }

  /** Insert a device block for a discovered terminal or catalog
      template into `pou`'s target FBD network. With `wire`, every
      channel additionally gets a declared POU var + a variable block
      wired to the channel pin — the TwinCAT-style "link all"
      autoconnect. Copy-on-write on pou+network so the canvas
      re-renders. */
  private insertDeviceSpec(spec: DiscoveredDeviceSpec, wire: boolean, pou?: Pou): boolean {
    const p = pou ?? this.busDeviceTarget();
    if (!p) {
      this.flash('add a POU first — discovered terminals become device blocks');
      return false;
    }
    /* One physical terminal = one device block. Without this guard a
       second ⚡ wire / + add click appends a duplicate block and a
       fresh set of `_2`, `_3`, … autoconnect variables. */
    if (spec.endpoint) {
      const ref = this.endpointClaim(spec.endpoint);
      if (ref) {
        this.flash(`${spec.endpoint} already mapped in ${ref.pouName} — open it instead`);
        return false;
      }
    }
    const ni = this.deviceTargetNet(p);
    const net = p.networks[ni]!;
    let nextId = nextNodeId(p);
    const allocId = () => nextId++;
    const baseY = this.deviceInsertBaseY(net);
    const blk: Block = {
      id: allocId(),
      kind: 'device',
      type_ref: spec.type_ref,
      pos: { x: 20, y: baseY },
      params: spec.params ?? {},
      exec_order: 0,
      negated: [],
      comment: spec.comment,
      endpoint: spec.endpoint || undefined,
      pins: spec.pins,
    };
    const blocks: Block[] = [blk];
    const wires: typeof net.wires = [];

    /* autoconnect: one declared POU var + variable block per channel,
       wired to the device pin. var_output pins (bus→logic) write to
       'out' vars; var_input pins (logic→bus) read from 'in' vars.  */
    if (wire) {
      const declared = new Set(p.interface.map((v) => v.name.toUpperCase()));
      const stem = spec.endpoint ? spec.endpoint.replace(/[^A-Za-z0-9_]/g, '') : spec.type_ref;
      spec.pins.forEach((pin, pi) => {
        let name = `${stem}_${pin.name}`;
        let k = 2;
        while (declared.has(name.toUpperCase())) name = `${stem}_${pin.name}_${k++}`;
        declared.add(name.toUpperCase());
        p.interface.push({ name, kind: 'var', type: pin.type });
        const sink = pin.kind === 'var_output';
        const vb: Block = {
          id: allocId(),
          kind: 'variable',
          type_ref: '',
          role: sink ? 'out' : 'in',
          name,
          pos: sink ? { x: 42, y: baseY + pi * 4 } : { x: 2, y: baseY + pi * 4 },
          params: {},
          exec_order: 0,
          negated: [],
          comment: '',
        };
        blocks.push(vb);
        wires.push(
          sink
            ? {
                id: allocId(),
                src: { block: blk.id, port: pin.name },
                dsts: [{ block: vb.id, port: '' }],
              }
            : {
                id: allocId(),
                src: { block: vb.id, port: '' },
                dsts: [{ block: blk.id, port: pin.name }],
              },
        );
      });
    }

    p.networks[ni] = {
      ...net,
      blocks: [...net.blocks, ...blocks],
      wires: [...net.wires, ...wires],
    };
    this.commitPou(p);
    return true;
  }

  private addBusDevice(s: BusSlave, wire = false, pou?: Pou, busPrefix = ''): boolean {
    const spec = mkDiscoveredDevice(this.project, s);
    if (!spec) return false;
    /* named buses qualify the endpoint: pdo=<bus>/<endpoint> resolves
       to <simdir>/<bus>/<endpoint>.tx|.rx on the pump side. */
    if (busPrefix && s.key) spec.endpoint = `${busPrefix}/${s.key}`;
    return this.insertDeviceSpec(spec, wire, pou);
  }

  private addTerminalDevice(t: TerminalSpec, wire = false, pou?: Pou): boolean {
    /* Prefer the live bus terminal for this part: its endpoint is
       bus-qualified (`<bus>/<key>`) and its pins are bit-exact, so the
       project↔bus diff recognizes it. Only fall back to the offline
       suggestion when the part is not on any bus. */
    const live = this.discoveredDeviceSpecs().filter(
      (s) => s.endpoint && s.type_ref.toUpperCase() === t.part.toUpperCase(),
    );
    const free = live.find((s) => !this.endpointClaim(s.endpoint));
    if (free) return this.insertDeviceSpec(free, wire, pou);
    /* every live terminal of this part is claimed (or there is none) —
       fall back to the offline catalog so extra terminals stay
       designable without a second physical claim */
    const spec = mkTerminalDevice(this.project, t);
    if (!spec) return false;
    return this.insertDeviceSpec(spec, wire, pou);
  }

  // ---- Home Assistant discovery + signal onboarding ----------------

  private activeHaInstance(): HaInstanceConfig | undefined {
    return this.haInstances.find((i) => i.id === this.haActiveId) ?? this.haInstances[0];
  }

  /** Write the active working copy back into its named instance. */
  private syncHaInstance(): void {
    const cur = this.haInstances.find((i) => i.id === this.haActiveId);
    if (!cur) return;
    const idx = this.haInstances.findIndex((i) => i.id === cur.id);
    const next = [...this.haInstances];
    next[idx] = {
      ...cur,
      url: this.haUrl,
      broker: { ...this.haBroker, haUrl: this.haUrl, haToken: '' },
    };
    this.haInstances = next;
    saveHaInstances(next);
    /* legacy scalar keys stay as a compatibility mirror for older
       devices-doc code and tests. */
    localStorage.setItem('plc.ha.url', this.haUrl);
    localStorage.setItem('plc.ha.broker', JSON.stringify({ ...this.haBroker, haToken: '' }));
  }

  private captureHaSnapshot(id = this.haActiveId): void {
    if (!id) return;
    this.haSnapshots.set(id, {
      token: this.haToken,
      entities: this.haEntities,
      scanning: this.haScanning,
      err: this.haErr,
      filter: this.haFilter,
      domain: this.haDomain,
      sel: new Set(this.haSel),
      sigSel: new Set(this.haSigSel),
    });
  }

  private patchHaSnapshot(
    id: string,
    patch: Partial<{
      token: string;
      entities?: HaEntity[];
      scanning: boolean;
      err: string;
      filter: string;
      domain: string;
      sel: Set<string>;
      sigSel: Set<string>;
    }>,
  ): void {
    const old = this.haSnapshots.get(id) ?? {
      token: '',
      entities: undefined,
      scanning: false,
      err: '',
      filter: '',
      domain: '',
      sel: new Set<string>(),
      sigSel: new Set<string>(),
    };
    this.haSnapshots.set(id, { ...old, ...patch });
  }

  private restoreHaSnapshot(id: string): void {
    const snap = this.haSnapshots.get(id);
    this.haToken = snap?.token ?? sessionStorage.getItem(haTokenKey(id)) ?? '';
    this.haEntities = snap?.entities;
    this.haScanning = snap?.scanning ?? false;
    this.haErr = snap?.err ?? '';
    this.haFilter = snap?.filter ?? '';
    this.haDomain = snap?.domain ?? '';
    this.haSel = new Set(snap?.sel ?? []);
    this.haSigSel = new Set(snap?.sigSel ?? []);
  }

  private selectHaInstance(id: string): void {
    if (!id || id === this.haActiveId) return;
    this.captureHaSnapshot();
    this.syncHaInstance();
    const inst = this.haInstances.find((i) => i.id === id);
    if (!inst) return;
    this.haActiveId = id;
    localStorage.setItem('plc.ha.active', id);
    this.haUrl = inst.url;
    this.haBroker = { ...inst.broker };
    this.restoreHaSnapshot(id);
    this.haProbe = { state: 'idle' };
    this.scheduleHaProbe();
    this.requestUpdate();
  }

  private uniqueHaInstanceId(name: string): string {
    const base = (objIdFromVar(name) || 'home').replace(/_/g, '-');
    let id = base;
    let k = 2;
    while (this.haInstances.some((i) => i.id === id)) id = `${base}-${k++}`;
    return id;
  }

  private addHaInstance(): void {
    const name = this.haInstName.trim() || `Home Assistant ${this.haInstances.length + 1}`;
    const inst: HaInstanceConfig = {
      id: this.uniqueHaInstanceId(name),
      name,
      url: HA_BROKER_DEFAULT.haUrl,
      broker: { ...HA_BROKER_DEFAULT },
    };
    this.captureHaSnapshot();
    this.syncHaInstance();
    this.haInstances = [...this.haInstances, inst];
    saveHaInstances(this.haInstances);
    this.haBusAdded = true;
    localStorage.setItem('plc.ha.bus', '1');
    this.haInstName = '';
    const prior = this.haActiveId;
    this.haActiveId = '';
    this.selectHaInstance(inst.id);
    if (!prior) this.restoreHaSnapshot(inst.id);
    this.flash(`added Home Assistant instance ${name}`);
  }

  private async removeActiveHaInstance(): Promise<void> {
    const inst = this.activeHaInstance();
    if (!inst) return;
    if (
      !(await this.confirmModal(
        `Remove Home Assistant instance "${inst.name}"?`,
        'Already-generated FBD blocks keep their copied connection parameters. The instance configuration, scan state, and session token are removed.',
        'remove instance',
      ))
    )
      return;
    this.haInstances = this.haInstances.filter((i) => i.id !== inst.id);
    saveHaInstances(this.haInstances);
    this.haSnapshots.delete(inst.id);
    sessionStorage.removeItem(haTokenKey(inst.id));
    this.haActiveId = this.haInstances[0]?.id ?? '';
    localStorage.setItem('plc.ha.active', this.haActiveId);
    const next = this.activeHaInstance();
    if (next) {
      this.haUrl = next.url;
      this.haBroker = { ...next.broker };
      this.restoreHaSnapshot(next.id);
    } else {
      this.haUrl = HA_BROKER_DEFAULT.haUrl;
      this.haBroker = { ...HA_BROKER_DEFAULT };
      this.haToken = '';
      this.haEntities = undefined;
      this.haErr = '';
      this.haSel = new Set();
      this.haSigSel = new Set();
      this.haProbe = { state: 'idle' };
    }
    this.haBusAdded = this.haInstances.length > 0;
    localStorage.setItem('plc.ha.bus', this.haBusAdded ? '1' : '0');
    this.requestUpdate();
  }

  private renameActiveHaInstance(name: string): void {
    const inst = this.activeHaInstance();
    const n = name.trim();
    if (!inst || !n) return;
    const idx = this.haInstances.findIndex((i) => i.id === inst.id);
    const next = [...this.haInstances];
    next[idx] = { ...inst, name: n };
    this.haInstances = next;
    saveHaInstances(next);
  }

  private setHaUrl(v: string): void {
    this.haUrl = v.trim();
    this.syncHaInstance();
  }

  private setHaToken(v: string): void {
    this.haToken = v.trim();
    if (this.haActiveId) sessionStorage.setItem(haTokenKey(this.haActiveId), this.haToken);
  }

  private setHaBroker(patch: Partial<HaBroker>): void {
    const next = { ...this.haBroker, ...patch };
    if (
      !Object.prototype.hasOwnProperty.call(patch, 'url') &&
      ('host' in patch || 'port' in patch || 'transport' in patch || 'useTls' in patch)
    ) {
      next.url = formatMqttUrl(next);
    }
    this.haBroker = next;
    this.syncHaInstance();
    this.scheduleHaProbe();
  }

  private setHaBrokerUrl(raw: string): void {
    const url = raw.trim();
    const parts = parseMqttUrl(url);
    const patch: Partial<HaBroker> = { url };
    if (parts) {
      patch.host = parts.host;
      patch.port = parts.port;
      patch.transport = parts.transport;
      patch.useTls = parts.useTls;
      if (parts.hasAuth) {
        patch.user = parts.user;
        patch.pass = parts.pass;
      }
    }
    this.setHaBroker(patch);
  }

  /* ---- live MQTT broker probe (mqtt_probe meta-op) ----------------- */

  /** Debounced auto-probe: any committed broker edit re-checks the
      connection shortly after, so the status line is live feedback
      rather than a manual step. */
  private scheduleHaProbe(): void {
    if (this.haProbeTimer !== undefined) window.clearTimeout(this.haProbeTimer);
    const url = this.haBroker.url.trim();
    if (!url || !parseMqttUrl(url)) {
      this.haProbe = { state: 'idle' };
      return;
    }
    this.haProbeTimer = window.setTimeout(() => void this.runHaProbe(), 700);
  }

  private async runHaProbe(): Promise<void> {
    const seq = ++this.haProbeSeq;
    const broker = { ...this.haBroker };
    if (!broker.url.trim() || !parseMqttUrl(broker.url)) {
      this.haProbe = { state: 'idle' };
      return;
    }
    this.haProbe = { state: 'testing' };
    try {
      const r: MqttProbeResult = await probeMqttBroker(this.ctl, broker);
      if (seq !== this.haProbeSeq) return; // a newer probe superseded this one
      this.haProbe = r.connected
        ? {
            state: 'ok',
            detail: r.detail,
            transport: `${r.transport}${r.tls ? ' + TLS' : ''} · mqtt v${r.mqttVersion}`,
            ms: r.elapsedMs,
          }
        : { state: 'fail', detail: r.detail };
    } catch (e) {
      if (seq !== this.haProbeSeq) return;
      this.haProbe = {
        state: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /** Devices-document entry point: instances are configured in the HA
      tab, but this keeps the old one-click onboarding path. */
  private addHaBus(): void {
    if (!this.haInstances.length) {
      this.haInstName = 'Home Assistant';
      this.addHaInstance();
    }
    this.gotoActivity('configure', 'homeassistant');
  }

  private removeHaBus(): void {
    void this.removeActiveHaInstance();
  }

  /** "+ Home Assistant bus" card — the add row for the discovery bus. */
  private haBusAddRow(): TemplateResult {
    return html`
      <div class="plc-ha-card plc-ha-add">
        <div class="plc-buscard-h">
          <b>+ Home Assistant instance</b>
          <span class="plc-dim">
            open the Home Assistant tab — discover entities and add them as PLC signals
          </span>
        </div>
        <div class="plc-ops">
          <button
            class="chip-btn"
            title="add/configure a Home Assistant instance"
            @click=${() => this.addHaBus()}
          >
            + add HA instance
          </button>
          <span class="plc-dim">
            needs an HA URL + long-lived access token; import uses HA
            <code>mqtt_statestream</code>
          </span>
        </div>
      </div>
    `;
  }

  private async haScan(): Promise<void> {
    const id = this.haActiveId;
    this.haScanning = true;
    this.haErr = '';
    if (id) this.patchHaSnapshot(id, { scanning: true, err: '' });
    try {
      const ents = await discoverHa(this.ctl, this.haUrl, this.haToken);
      if (id && id !== this.haActiveId) {
        this.patchHaSnapshot(id, { entities: ents, scanning: false, err: '', sel: new Set() });
      } else {
        this.haEntities = ents;
        this.haSel = new Set();
      }
      this.flash(`Home Assistant: ${ents.length} entities`);
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      if (id && id !== this.haActiveId) {
        this.patchHaSnapshot(id, { entities: undefined, scanning: false, err });
      } else {
        this.haEntities = undefined;
        this.haErr = err;
      }
    } finally {
      if (!id || id === this.haActiveId) this.haScanning = false;
    }
  }

  private haFiltered(): HaEntity[] {
    const q = this.haFilter.trim().toLowerCase();
    return (this.haEntities ?? []).filter(
      (e) =>
        (!this.haDomain || e.domain === this.haDomain) &&
        (!q || e.entity_id.toLowerCase().includes(q) || e.name.toLowerCase().includes(q)),
    );
  }

  private toggleHaSel(id: string, on: boolean): void {
    const s = new Set(this.haSel);
    if (on) s.add(id);
    else s.delete(id);
    this.haSel = s;
  }

  private toggleHaSigSel(key: string, on: boolean): void {
    const s = new Set(this.haSigSel);
    if (on) s.add(key);
    else s.delete(key);
    this.haSigSel = s;
  }

  /** PLC variables that can be exposed as new HA entities — the target
      POU's own interface (so the generated variable block resolves). */
  private haSignalRows(pou: Pou): IfaceVar[] {
    return pou.interface.filter(
      (v) => v.kind === 'var' || v.kind === 'var_output' || v.kind === 'var_in_out',
    );
  }

  /** Auto-choose: one signal → FB_HaEntity; several → one FB_HaBridge
      group (single MQTT connection). */
  private addHaBindings(bindings: HaBinding[], pou?: Pou, broker?: HaBroker): void {
    if (!bindings.length) return;
    if (bindings.length === 1) this.addHaEntityBlock(bindings[0]!, pou, broker);
    else this.addHaGroupBlock(bindings, pou, broker);
  }

  /** Ensure a POU variable exists (case-insensitive) and return its name. */
  private ensurePouVar(pou: Pou, name: string, ty: string): string {
    const want = name || 'HaSignal';
    const have = pou.interface.find((v) => v.name.toUpperCase() === want.toUpperCase());
    if (have && have.type.toUpperCase() === ty.toUpperCase()) return have.name;
    let n = want;
    let k = 2;
    while (pou.interface.some((v) => v.name.toUpperCase() === n.toUpperCase()))
      n = `${want}_${k++}`;
    pou.interface.push({ name: n, kind: 'var', type: ty });
    return n;
  }

  private uniqueHaInstance(net: Network, base: string): string {
    const used = new Set(net.blocks.map((b) => (b.instance ?? '').toUpperCase()));
    let k = 1;
    while (used.has(`${base}${k}`.toUpperCase())) k++;
    return `${base}${k}`;
  }

  /** Insert one FB_HaEntity + variable block(s) for a binding. */
  private addHaEntityBlock(b: HaBinding, pou?: Pou, brokerOverride?: HaBroker): boolean {
    const p = pou ?? this.busDeviceTarget();
    if (!p) {
      this.flash('add a POU first — HA signals become blocks in a program');
      return false;
    }
    const ni = this.deviceTargetNet(p);
    const net = p.networks[ni]!;
    let nextId = nextNodeId(p);
    const allocId = () => nextId++;
    const baseY = this.deviceInsertBaseY(net);
    const binding: HaBinding = { ...b, var: this.ensurePouVar(p, b.var, b.ty) };
    const blk: Block = {
      id: allocId(),
      kind: 'fb',
      type_ref: 'FB_HaEntity',
      instance: this.uniqueHaInstance(net, 'ha'),
      pos: { x: 30, y: baseY },
      params: haEntityParams(binding, brokerOverride ?? this.haBroker),
      exec_order: 0,
      negated: [],
      comment: `Home Assistant ${kindLabel(binding.kind)} — ${binding.name}`,
    };
    const blocks: Block[] = [blk];
    const wires: Wire[] = [];
    const addVar = (role: 'in' | 'out', port: string, x: number) => {
      const vb: Block = {
        id: allocId(),
        kind: 'variable',
        type_ref: '',
        role,
        name: binding.var,
        pos: { x, y: baseY + 4 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: '',
      };
      blocks.push(vb);
      wires.push(
        role === 'out'
          ? {
              id: allocId(),
              src: { block: blk.id, port },
              dsts: [{ block: vb.id, port: '' }],
            }
          : {
              id: allocId(),
              src: { block: vb.id, port: '' },
              dsts: [{ block: blk.id, port }],
            },
      );
    };
    const inField =
      binding.kind === 1 || binding.kind === 2 ? 'BVal' : binding.kind === 5 ? 'Txt' : 'Value';
    const outField =
      binding.kind === 4
        ? 'Event'
        : binding.kind === 6
          ? 'RxTxt'
          : binding.kind === 7
            ? binding.ty === 'BOOL'
              ? 'OutBVal'
              : binding.ty.toUpperCase().startsWith('STRING')
                ? 'OutTxt'
                : 'OutValue'
            : binding.kind === 1 || binding.kind === 2
              ? 'OutBVal'
              : binding.kind === 5
                ? 'OutTxt'
                : 'OutValue';
    if (binding.direction === 'plc_to_ha' || binding.direction === 'both') addVar('in', inField, 2);
    if (binding.direction === 'ha_to_plc' || binding.direction === 'both')
      addVar('out', outField, 56);
    p.networks[ni] = {
      ...net,
      blocks: [...net.blocks, ...blocks],
      wires: [...net.wires, ...wires],
    };
    this.commitPou(p);
    void this.attachLibSrc('homeassistant', 'ha_entity.st');
    this.save();
    this.flash(`added HA ${kindLabel(binding.kind)} — ${binding.name} (${binding.var})`);
    return true;
  }

  /** Insert several bindings as one inline-ST block driving a single
      FB_HaBridge, with every signal exposed as a pin. */
  private addHaGroupBlock(bindings: HaBinding[], pou?: Pou, brokerOverride?: HaBroker): boolean {
    const p = pou ?? this.busDeviceTarget();
    if (!p) {
      this.flash('add a POU first — HA signals become blocks in a program');
      return false;
    }
    const ni = this.deviceTargetNet(p);
    const net = p.networks[ni]!;
    let nextId = nextNodeId(p);
    const allocId = () => nextId++;
    const baseY = this.deviceInsertBaseY(net);
    const bs = bindings.map((b) => ({ ...b, var: this.ensurePouVar(p, b.var, b.ty) }));
    const broker: HaBroker = {
      ...(brokerOverride ?? this.haBroker),
      haUrl: brokerOverride?.haUrl || this.haUrl,
      haToken: brokerOverride?.haToken || this.haToken,
    };
    const g = haTransportGroup(bs, broker);
    const blk: Block = {
      id: allocId(),
      kind: 'st',
      type_ref: 'ST',
      pos: { x: 30, y: baseY },
      params: { CODE: g.code },
      exec_order: 0,
      negated: [],
      comment: `Home Assistant — ${bs.length} signals (${broker.link === 'mqtt' ? 'FB_HaBridge' : 'FB_HaSync ' + broker.link})`,
      pins: g.pins,
    };
    const blocks: Block[] = [blk];
    const wires: Wire[] = [];
    g.signals.forEach((pin) => {
      const b = bs[pin.binding]!;
      const vb: Block = {
        id: allocId(),
        kind: 'variable',
        type_ref: '',
        role: pin.kind === 'var_output' ? 'out' : 'in',
        name: b.var,
        pos: { x: pin.kind === 'var_output' ? 56 : 2, y: baseY + pin.binding * 4 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: '',
      };
      blocks.push(vb);
      wires.push(
        pin.kind === 'var_output'
          ? {
              id: allocId(),
              src: { block: blk.id, port: pin.name },
              dsts: [{ block: vb.id, port: '' }],
            }
          : {
              id: allocId(),
              src: { block: vb.id, port: '' },
              dsts: [{ block: blk.id, port: pin.name }],
            },
      );
    });
    p.networks[ni] = {
      ...net,
      blocks: [...net.blocks, ...blocks],
      wires: [...net.wires, ...wires],
    };
    this.commitPou(p);
    void this.attachLibSrc('homeassistant', 'ha_bridge.st');
    this.save();
    this.flash(`added Home Assistant group — ${bs.length} signals`);
    return true;
  }

  private haAutoKind(ty: string): number {
    return ty.toUpperCase() === 'BOOL' ? 1 : ty.toUpperCase().startsWith('STRING') ? 5 : 0;
  }

  private exposeHaVar(pou: Pou, v: IfaceVar): void {
    const kind = this.haSignalKind >= 0 ? this.haSignalKind : this.haAutoKind(v.type);
    const b = signalBinding(
      v.name,
      v.type,
      kind,
      this.haSignalName.trim() || undefined,
      this.haSignalUnit.trim() || undefined,
      this.haSignalDevCls.trim() || undefined,
      0,
      kind === 3 ? 100 : 0,
      kind === 3 ? 1 : 0,
    );
    this.addHaBindings([b], pou);
  }

  private exposeHaSelected(pou: Pou): void {
    const rows = this.haSignalRows(pou).filter((v) => this.haSigSel.has(v.name));
    if (!rows.length) return;
    const bindings = rows.map((v) => {
      const kind = this.haSignalKind >= 0 ? this.haSignalKind : this.haAutoKind(v.type);
      return signalBinding(
        v.name,
        v.type,
        kind,
        this.haSignalName.trim() || undefined,
        this.haSignalUnit.trim() || undefined,
        this.haSignalDevCls.trim() || undefined,
        0,
        kind === 3 ? 100 : 0,
        kind === 3 ? 1 : 0,
      );
    });
    this.addHaBindings(bindings, pou);
    this.haSigSel = new Set();
  }

  /** Create a new POU variable and expose it as an HA entity. */
  private createHaSignal(pou: Pou): void {
    const name = this.haNewName.trim();
    if (!name) {
      this.flash('enter a signal name');
      return;
    }
    const vName = this.ensurePouVar(pou, name, this.haNewType);
    const v = pou.interface.find((x) => x.name === vName);
    if (!v) return;
    this.exposeHaVar(pou, v);
    this.haNewName = '';
  }

  /** Target POU for HA insertion in the Configure tab. Unlike the
      Devices document there is no open editor context, so the explicit
      target selector wins. */
  private haTargetPou(): Pou | undefined {
    return (
      this.project.fbd.pous.find((p) => p.id === this.devTargetPou) ??
      this.project.fbd.pous.find((p) => p.kind === 'program') ??
      this.project.fbd.pous[0]
    );
  }

  private haTargetPicker(pou?: Pou): TemplateResult {
    return html`
      <div class="plc-ha-target">
        <span class="plc-dim">target POU for FBD insertion</span>
        <select
          title="target POU — newly inserted HA blocks land in this program's FBD network"
          @change=${(e: Event) => {
            this.devTargetPou = (e.target as HTMLSelectElement).value;
            sessionStorage.setItem('plc.devTarget', this.devTargetPou);
          }}
        >
          ${this.project.fbd.pous.map(
            (p) => html`<option value=${p.id} ?selected=${p.id === pou?.id}>${p.name}</option>`,
          )}
        </select>
      </div>
    `;
  }

  /** Broker config for an instance. The active instance uses the live
      working copy; inactive catalog inserts use that instance's saved
      connection plus its session token. */
  private haBrokerForInstance(id: string): HaBroker {
    const inst = this.haInstances.find((i) => i.id === id);
    if (!inst) return { ...this.haBroker, haUrl: this.haUrl, haToken: this.haToken };
    if (id === this.haActiveId)
      return { ...this.haBroker, haUrl: this.haUrl, haToken: this.haToken };
    return {
      ...inst.broker,
      haUrl: inst.url,
      haToken: this.haSnapshots.get(id)?.token ?? sessionStorage.getItem(haTokenKey(id)) ?? '',
    };
  }

  private addHaCatalogSignal(
    role: 'input' | 'output',
    binding: HaBinding,
    addToFbd: boolean,
    pou: Pou,
  ): void {
    const instance = this.haActiveId || 'default';
    this.project.haSignals = [...(this.project.haSignals ?? []), { instance, role, binding }];
    if (addToFbd) {
      this.addHaBindings([binding], pou, this.haBrokerForInstance(instance));
    } else {
      this.save();
      this.flash(
        `added ${binding.name} to the ${role} catalog — use + FBD when the logic should own it`,
      );
    }
  }

  private removeHaCatalogSignal(ix: number): void {
    const rows = [...(this.project.haSignals ?? [])];
    rows.splice(ix, 1);
    this.project.haSignals = rows;
    this.save();
    this.requestUpdate();
  }

  /** Create a new HA-controlled input entity definition. Switch is the
      common case (an HA dashboard switch commanding PLC logic); number,
      text, button, and event cover the other HA→PLC channel kinds. */
  private createHaInput(pou: Pou): void {
    const label = this.haInputName.trim();
    if (!label) {
      this.flash('enter an input name');
      return;
    }
    const kind = this.haInputKind;
    const varName = identFrom(label);
    const b = signalBinding(varName, tyForKind(kind), kind, label);
    this.addHaCatalogSignal('input', b, this.haInputAddFbd, pou);
    this.haInputName = '';
  }

  /** Create one of the two PLC→HA output entity shapes HA supports in
      this integration: numeric sensor or boolean binary_sensor. */
  private createHaOutput(pou: Pou): void {
    const label = this.haOutputName.trim();
    if (!label) {
      this.flash('enter an output name');
      return;
    }
    const kind = this.haOutputKind === 1 ? 1 : 0;
    const varName = identFrom(label);
    const b = signalBinding(
      varName,
      tyForKind(kind),
      kind,
      label,
      this.haSignalUnit.trim() || undefined,
      this.haSignalDevCls.trim() || undefined,
    );
    this.addHaCatalogSignal('output', b, this.haOutputAddFbd, pou);
    this.haOutputName = '';
  }

  private insertHaCatalogSignal(entry: { instance: string; binding: HaBinding }, pou: Pou): void {
    this.addHaBindings([entry.binding], pou, this.haBrokerForInstance(entry.instance));
  }

  private haCatalogTable(role: 'input' | 'output', pou: Pou): TemplateResult {
    const rows = (this.project.haSignals ?? [])
      .map((entry, ix) => ({ entry, ix }))
      .filter(({ entry }) => entry.instance === this.haActiveId && entry.role === role);
    if (!rows.length) {
      return html`<p class="plc-dim">
        no cataloged ${role}s for this instance yet — create one above, then insert it here or leave
        it as a project definition.
      </p>`;
    }
    return html`
      <table class="plc-table plc-ha-table">
        <thead>
          <tr>
            <th>name</th>
            <th>entity</th>
            <th>kind</th>
            <th>type</th>
            <th></th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(
            ({ entry, ix }) =>
              html`<tr>
                <td>${entry.binding.name}</td>
                <td class="plc-dim">${entry.binding.objId}</td>
                <td>${kindLabel(entry.binding.kind)}</td>
                <td class="plc-dim">${entry.binding.ty}</td>
                <td>
                  <button
                    class="chip-btn"
                    title="insert this cataloged signal into ${pou.name}'s FBD network"
                    @click=${() => this.insertHaCatalogSignal(entry, pou)}
                  >
                    + FBD
                  </button>
                </td>
                <td>
                  <button
                    class="chip-btn"
                    title="remove this catalog entry (already-inserted FBD blocks are not touched)"
                    @click=${() => this.removeHaCatalogSignal(ix)}
                  >
                    remove
                  </button>
                </td>
              </tr>`,
          )}
        </tbody>
      </table>
    `;
  }

  private haScanStrip(): TemplateResult {
    return html`
      <div class="plc-ha-scanline">
        <span class="plc-dim">${this.haUrl}</span>
        <button
          class="chip-btn"
          ?disabled=${this.haScanning}
          title="fetch /api/states from this Home Assistant instance"
          @click=${() => void this.haScan()}
        >
          ${this.haScanning ? 'scanning…' : this.haEntities ? 'rescan' : 'scan'}
        </button>
        ${
          this.haEntities
            ? html`<span class="plc-ok">${this.haEntities.length} entities</span>`
            : html`<span class="plc-dim">not scanned</span>`
        }
        <button
          class="chip-btn"
          title="edit this instance's REST URL, token, and MQTT broker"
          @click=${() => {
            this.haSubtab = 'connection';
          }}
        >
          connection
        </button>
      </div>
      ${this.haErr ? html`<p class="fbd-warn">${this.haErr}</p>` : nothing}
    `;
  }

  /** HA tab → Inputs: create HA-controlled inputs, catalog them or put
      them straight into FBD, and import already-existing HA entities. */
  private haInputsPane(pou: Pou): TemplateResult {
    return html`
      <section class="plc-ha-pane">
        <h4>new input from Home Assistant</h4>
        <p class="plc-dim">
          Creates a new HA-controlled entity definition. The default <b>switch</b> appears in Home
          Assistant as a dashboard switch once the generated logic is deployed; number/text are
          bidirectional setpoints, button/event are momentary HA→PLC inputs.
        </p>
        <div class="plc-ha-filter">
          <input
            class="fbd-in plc-ha-name"
            placeholder="input name — e.g. Kitchen switch"
            .value=${this.haInputName}
            @input=${(e: Event) => {
              this.haInputName = (e.target as HTMLInputElement).value;
            }}
          />
          <select
            title="HA-controlled input kind"
            @change=${(e: Event) => {
              this.haInputKind = Number((e.target as HTMLSelectElement).value);
            }}
          >
            ${HA_KINDS.filter((k) => [2, 3, 5, 4, 6].includes(k.kind)).map(
              (k) =>
                html`<option value=${k.kind} ?selected=${k.kind === this.haInputKind}>
                  ${k.label} — ${k.hint}
                </option>`,
            )}
          </select>
          <label class="plc-ha-check">
            <input
              type="checkbox"
              .checked=${this.haInputAddFbd}
              @change=${(e: Event) => {
                this.haInputAddFbd = (e.target as HTMLInputElement).checked;
              }}
            />
            add to FBD now
          </label>
          <button
            class="chip-btn"
            ?disabled=${!this.haInputName.trim()}
            title="create the input definition for this HA instance"
            @click=${() => this.createHaInput(pou)}
          >
            + create input
          </button>
        </div>
        <h5 class="plc-busseg-h">
          input catalog
          <span class="plc-dim">instance-scoped definitions available for FBD insertion</span>
        </h5>
        ${this.haCatalogTable('input', pou)}
        <h4>existing inputs from Home Assistant</h4>
        <p class="plc-dim">
          Scan this instance, tick entities, and import them as read-only PLC inputs through HA's
          <code>mqtt_statestream</code>. Existing entity ids are never re-published over MQTT.
        </p>
        ${this.haScanStrip()}
        ${
          this.haEntities
            ? this.haEntityTable(this.haFiltered(), pou)
            : html`<p class="plc-dim">scan to list entities from this Home Assistant instance.</p>`
        }
      </section>
    `;
  }

  /** HA tab → Outputs: the two PLC→HA output kinds plus exposure of
      existing POU variables. */
  private haOutputsPane(pou: Pou): TemplateResult {
    const rows = this.haSignalRows(pou);
    return html`
      <section class="plc-ha-pane">
        <h4>new output to Home Assistant</h4>
        <p class="plc-dim">
          PLC outputs are published into HA as one of two read-only entity kinds:
          <b>sensor</b> for numeric values and <b>binary_sensor</b> for ON/OFF state.
        </p>
        <div class="plc-ha-filter">
          <input
            class="fbd-in plc-ha-name"
            placeholder="output name — e.g. Oven temperature"
            .value=${this.haOutputName}
            @input=${(e: Event) => {
              this.haOutputName = (e.target as HTMLInputElement).value;
            }}
          />
          <select
            title="PLC→HA output kind"
            @change=${(e: Event) => {
              this.haOutputKind = Number((e.target as HTMLSelectElement).value);
            }}
          >
            <option value="0" ?selected=${this.haOutputKind === 0}>sensor — numeric output</option>
            <option value="1" ?selected=${this.haOutputKind === 1}>
              binary_sensor — boolean output
            </option>
          </select>
          <input
            class="fbd-in plc-ha-small"
            placeholder="unit"
            title="optional HA unit, for example °C — validated by HA against device class"
            .value=${this.haSignalUnit}
            @input=${(e: Event) => {
              this.haSignalUnit = (e.target as HTMLInputElement).value;
            }}
          />
          <input
            class="fbd-in plc-ha-small"
            placeholder="device class"
            title="optional HA device class, for example temperature"
            .value=${this.haSignalDevCls}
            @input=${(e: Event) => {
              this.haSignalDevCls = (e.target as HTMLInputElement).value;
            }}
          />
          <label class="plc-ha-check">
            <input
              type="checkbox"
              .checked=${this.haOutputAddFbd}
              @change=${(e: Event) => {
                this.haOutputAddFbd = (e.target as HTMLInputElement).checked;
              }}
            />
            add to FBD now
          </label>
          <button
            class="chip-btn"
            ?disabled=${!this.haOutputName.trim()}
            title="create the output definition for this HA instance"
            @click=${() => this.createHaOutput(pou)}
          >
            + create output
          </button>
        </div>
        <h5 class="plc-busseg-h">
          output catalog
          <span class="plc-dim">instance-scoped definitions available for FBD insertion</span>
        </h5>
        ${this.haCatalogTable('output', pou)}
        <h4>existing PLC variables</h4>
        <p class="plc-dim">
          Expose variables already present in ${pou.name}. BOOL variables become binary_sensor;
          numeric variables become sensor.
        </p>
        ${
          rows.length
            ? html`<table class="plc-table plc-ha-table">
                <thead>
                  <tr>
                    <th>variable</th>
                    <th>type</th>
                    <th>HA output</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map((v) => {
                    const kind = v.type.toUpperCase() === 'BOOL' ? 1 : 0;
                    return html`<tr>
                      <td>${v.name}</td>
                      <td class="plc-dim">${v.type}</td>
                      <td>${kindLabel(kind)}</td>
                      <td>
                        <button
                          class="chip-btn"
                          title="expose ${v.name} as a new HA ${kindLabel(kind)}"
                          @click=${() => {
                            const b = signalBinding(v.name, v.type, kind);
                            this.addHaCatalogSignal('output', b, true, pou);
                          }}
                        >
                          + expose
                        </button>
                      </td>
                    </tr>`;
                  })}
                </tbody>
              </table>`
            : html`<p class="plc-dim">
                ${pou.name} has no variables yet — add an interface variable first.
              </p>`
        }
      </section>
    `;
  }

  /** HA tab → Connection: per-instance identity, REST credentials, and
      the MQTT/WebSocket endpoint copied into generated blocks. */
  private haConnectionPane(): TemplateResult {
    const inst = this.activeHaInstance();
    if (!inst) return html`<p class="plc-dim">no instance selected</p>`;
    return html`
      <section class="plc-ha-pane">
        <h4>instance</h4>
        <div class="plc-ha-filter">
          <label class="plc-ha-field">
            name
            <input
              class="fbd-in"
              .value=${inst.name}
              @change=${(e: Event) => this.renameActiveHaInstance((e.target as HTMLInputElement).value)}
            />
          </label>
          <button
            class="chip-btn"
            title="remove this named Home Assistant instance"
            @click=${() => void this.removeActiveHaInstance()}
          >
            remove instance
          </button>
        </div>
        <h4>REST scan connection</h4>
        <p class="plc-dim">
          Enter the HA URL and a long-lived access token (HA
          <i>Profile → Security → Long-lived access tokens</i>). Tokens stay session-scoped and are
          not written to the project.
        </p>
        <div class="plc-ha-conn">
          <input
            class="fbd-in wide"
            title="Home Assistant URL (REST API, e.g. http://homeassistant.local:8123)"
            placeholder="http://homeassistant.local:8123"
            .value=${this.haUrl}
            @change=${(e: Event) => this.setHaUrl((e.target as HTMLInputElement).value)}
          />
          <input
            class="fbd-in wide"
            type="password"
            title="Long-lived access token (HA Profile → Security). Kept for this browser session only."
            placeholder="long-lived access token"
            .value=${this.haToken}
            @change=${(e: Event) => this.setHaToken((e.target as HTMLInputElement).value)}
          />
          <button
            class="chip-btn"
            ?disabled=${this.haScanning}
            title="fetch /api/states and normalize entities"
            @click=${() => void this.haScan()}
          >
            ${this.haScanning ? 'scanning…' : 'scan'}
          </button>
        </div>
        ${this.haErr ? html`<p class="fbd-warn">${this.haErr}</p>` : nothing}
        <details class="plc-ha-broker" open>
          <summary class="plc-dim">
            MQTT broker / device — ${this.haBroker.dev} @ ${mqttEndpointLabel(this.haBroker)}
          </summary>
          ${this.haBrokerCard()}
        </details>
      </section>
    `;
  }

  /** Configure → Home Assistant: named instances as top-level tabs and
      input/output/connection workflows as subtabs beneath the selected
      instance. */
  private homeassistantSection(): TemplateResult {
    const pou = this.haTargetPou();
    if (!this.haInstances.length) {
      return html`
        <div class="tile-scroll">
          <h3>Home Assistant <span class="plc-dim">named instances · inputs · outputs</span></h3>
          <div class="plc-ha-card plc-ha-add">
            <div class="plc-buscard-h">
              <b>+ Home Assistant instance</b>
              <span class="plc-dim"
                >REST scan + MQTT/WebSocket link — multiple named HA installations are
                supported</span
              >
            </div>
            <div class="plc-ha-filter">
              <input
                class="fbd-in"
                placeholder="instance name — e.g. Home"
                .value=${this.haInstName}
                @input=${(e: Event) => {
                  this.haInstName = (e.target as HTMLInputElement).value;
                }}
              />
              <button
                class="chip-btn"
                title="add a named Home Assistant instance"
                @click=${() => this.addHaInstance()}
              >
                + add instance
              </button>
            </div>
          </div>
        </div>
      `;
    }
    const inst = this.activeHaInstance()!;
    return html`
      <div class="tile-scroll">
        <h3>
          Home Assistant
          <span class="plc-dim">named instances · inputs · outputs</span>
        </h3>
        <div class="plc-ha-insttabs" role="tablist" aria-label="Home Assistant instances">
          ${this.haInstances.map(
            (i) =>
              html`<button
                class="chip-btn plc-ha-insttab ${i.id === inst.id ? 'active' : ''}"
                role="tab"
                aria-selected=${i.id === inst.id ? 'true' : 'false'}
                title="open instance ${i.name} — ${i.url}"
                @click=${() => this.selectHaInstance(i.id)}
              >
                ${i.name}
              </button>`,
          )}
          <input
            class="fbd-in plc-ha-newinst"
            placeholder="+ instance name"
            .value=${this.haInstName}
            @input=${(e: Event) => {
              this.haInstName = (e.target as HTMLInputElement).value;
            }}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === 'Enter') this.addHaInstance();
            }}
          />
          <button
            class="chip-btn"
            title="add a named Home Assistant instance"
            @click=${() => this.addHaInstance()}
          >
            + add
          </button>
        </div>
        <div class="plc-ha-subtabs" role="tablist" aria-label="Home Assistant workflows">
          ${(
            [
              ['inputs', 'inputs'],
              ['outputs', 'outputs'],
              ['connection', 'connection'],
            ] as [HaSubtab, string][]
          ).map(
            ([id, label]) =>
              html`<button
                class="chip-btn plc-ha-subtab ${this.haSubtab === id ? 'active' : ''}"
                role="tab"
                aria-selected=${this.haSubtab === id ? 'true' : 'false'}
                title="open the ${label} workflow for ${inst.name}"
                @click=${() => {
                  this.haSubtab = id;
                }}
              >
                ${label}
              </button>`,
          )}
          <span class="spacer"></span>
          ${pou ? this.haTargetPicker(pou) : nothing}
        </div>
        ${
          this.haSubtab === 'connection'
            ? this.haConnectionPane()
            : !pou
              ? html`<p class="fbd-warn">
                  add a program with <b>+PRG</b> before inserting HA signals into FBD.
                </p>`
              : this.haSubtab === 'inputs'
                ? this.haInputsPane(pou)
                : this.haOutputsPane(pou)
        }
      </div>
    `;
  }

  /** Home Assistant section of the Devices document: REST discovery,
      entity import, and project-signal export. */
  private haSection(pou: Pou, asBus = false): TemplateResult {
    const ents = this.haEntities;
    const filtered = this.haFiltered();
    const rows = this.haSignalRows(pou);
    const sel = this.haSel;
    return html`
      <div class=${asBus ? 'plc-ha-card plc-ha' : 'plc-dev-sec plc-ha'}>
        <h5 class="plc-busseg-h">
          Home Assistant
          <span class="plc-dim"
            >${this.activeHaInstance()?.name ?? 'instance'} · discovery · signals · target
            ${pou.name}</span
          >
          <button
            class="chip-btn"
            title="open the dedicated Home Assistant configuration tab"
            @click=${() => this.gotoActivity('configure', 'homeassistant')}
          >
            configure
          </button>
          ${
            asBus
              ? html`<span class="plc-busstat"
                    >${this.haEntities ? `${this.haEntities.length} entities` : 'not scanned'}</span
                  >
                  <button
                    class="chip-btn"
                    title="remove this Home Assistant discovery bus"
                    @click=${() => this.removeHaBus()}
                  >
                    remove
                  </button>`
              : nothing
          }
        </h5>
        <p class="plc-dim plc-ha-help">
          <b>1.</b> Enter the HA URL and a long-lived access token (HA
          <i>Profile → Security → Long-lived access tokens</i>), then <b>scan</b>. <b>2.</b> Tick
          entities and press <b>import selected</b> to mirror their state into PLC variables — this
          is read-only and needs HA's <code>mqtt_statestream</code> integration. <b>3.</b> To create
          <i>new</i> HA entities from PLC variables, use the <b>PLC signals</b> table below (pick a
          kind, optionally name/unit/device class, then <b>+ expose</b>). The broker under
          <b>MQTT broker / device</b> is what the generated blocks connect to.
        </p>
        <div class="plc-ha-conn">
          <input
            class="fbd-in wide"
            title="Home Assistant URL (REST API, e.g. http://homeassistant.local:8123)"
            placeholder="http://homeassistant.local:8123"
            .value=${this.haUrl}
            @change=${(e: Event) => this.setHaUrl((e.target as HTMLInputElement).value)}
          />
          <input
            class="fbd-in wide"
            type="password"
            title="Long-lived access token (HA Profile → Security). Kept for this tab only."
            placeholder="long-lived access token"
            .value=${this.haToken}
            @change=${(e: Event) => this.setHaToken((e.target as HTMLInputElement).value)}
          />
          <button
            class="chip-btn"
            ?disabled=${this.haScanning}
            title="fetch /api/states and normalize entities"
            @click=${() => void this.haScan()}
          >
            ${this.haScanning ? 'scanning…' : 'scan'}
          </button>
        </div>
        ${this.haErr ? html`<p class="fbd-warn">${this.haErr}</p>` : nothing}
        <details
          class="plc-ha-broker"
          ?open=${this.haBroker.host === HA_BROKER_DEFAULT.host && !this.haBroker.user}
        >
          <summary class="plc-dim">
            MQTT broker / device — ${this.haBroker.dev} @
            ${mqttEndpointLabel(this.haBroker)}${
              this.haBroker.user ? '' : ' — click to configure URL / credentials / TLS'
            }
          </summary>
          ${this.haBrokerCard()}
        </details>
        ${
          ents
            ? this.haEntityTable(filtered, pou)
            : html`<p class="plc-dim">
                scan to list Home Assistant entities. Importing mirrors an existing entity's state
                into a PLC variable (HA <code>mqtt_statestream</code>); the PLC-signals table below
                creates new HA entities via MQTT discovery.
              </p>`
        }
        <h5 class="plc-busseg-h">
          PLC signals
          <span class="plc-dim">expose ${pou.name} variables as new HA entities</span>
        </h5>
        <div class="plc-ha-filter">
          <select
            title="HA entity kind — defaults from the variable type"
            @change=${(e: Event) => {
              this.haSignalKind = Number((e.target as HTMLSelectElement).value);
            }}
          >
            <option value="-1" ?selected=${this.haSignalKind === -1}>
              auto — infer from the variable type
            </option>
            ${HA_KINDS.map(
              (k) =>
                html`<option value=${k.kind} ?selected=${k.kind === this.haSignalKind}>
                  ${k.label} — ${k.hint}
                </option>`,
            )}
          </select>
          <input
            class="fbd-in"
            placeholder="name (optional)"
            .value=${this.haSignalName}
            @change=${(e: Event) => {
              this.haSignalName = (e.target as HTMLInputElement).value;
            }}
          />
          <input
            class="fbd-in"
            placeholder="unit"
            .value=${this.haSignalUnit}
            @change=${(e: Event) => {
              this.haSignalUnit = (e.target as HTMLInputElement).value;
            }}
          />
          <input
            class="fbd-in"
            placeholder="device class"
            .value=${this.haSignalDevCls}
            @change=${(e: Event) => {
              this.haSignalDevCls = (e.target as HTMLInputElement).value;
            }}
          />
          <button
            class="chip-btn"
            ?disabled=${this.haSigSel.size === 0}
            title="expose the selected variables (1 → FB_HaEntity, several → one FB_HaBridge)"
            @click=${() => this.exposeHaSelected(pou)}
          >
            expose selected${this.haSigSel.size ? ` (${this.haSigSel.size})` : ''}
          </button>
        </div>
        <div class="plc-ha-filter">
          <input
            class="fbd-in"
            placeholder="new signal name"
            .value=${this.haNewName}
            @change=${(e: Event) => {
              this.haNewName = (e.target as HTMLInputElement).value;
            }}
          />
          <select
            title="IEC type of the new POU variable"
            @change=${(e: Event) => {
              this.haNewType = (e.target as HTMLSelectElement).value;
            }}
          >
            ${['LREAL', 'REAL', 'BOOL', 'INT', 'DINT', 'STRING[63]'].map(
              (t) => html`<option value=${t} ?selected=${t === this.haNewType}>${t}</option>`,
            )}
          </select>
          <button
            class="chip-btn"
            ?disabled=${!this.haNewName.trim()}
            title="declare the variable in ${pou.name} and expose it immediately"
            @click=${() => this.createHaSignal(pou)}
          >
            + create &amp; expose
          </button>
        </div>
        ${
          rows.length
            ? html`<table class="plc-table plc-ha-table">
                <thead>
                  <tr>
                    <th></th>
                    <th>variable</th>
                    <th>type</th>
                    <th>suggested kind</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map((v) => {
                    const suggested = this.haAutoKind(v.type);
                    return html`<tr>
                      <td>
                        <input
                          type="checkbox"
                          .checked=${this.haSigSel.has(v.name)}
                          @change=${(e: Event) =>
                            this.toggleHaSigSel(v.name, (e.target as HTMLInputElement).checked)}
                        />
                      </td>
                      <td>${v.name}</td>
                      <td class="plc-dim">${v.type}</td>
                      <td class="plc-dim">${kindLabel(suggested)}</td>
                      <td>
                        <button
                          class="chip-btn"
                          title="expose ${v.name} as a new HA entity"
                          @click=${() => this.exposeHaVar(pou, v)}
                        >
                          + expose
                        </button>
                      </td>
                    </tr>`;
                  })}
                </tbody>
              </table>`
            : html`<p class="plc-dim">
                ${pou.name} has no variables yet — add an interface variable first.
              </p>`
        }
      </div>
    `;
  }

  /** One labelled form field — the single field system for the whole
      broker card so labels/inputs align on the shared grid and never
      overlap. `ctl` is the input/select/checkbox itself. */
  private haField(
    label: string,
    title: string,
    ctl: TemplateResult,
    cls = '',
  ): TemplateResult {
    return html`<label class="plc-ha-field ${cls}" title=${title}>
      <span class="plc-ha-flabel">${label}</span>${ctl}
    </label>`;
  }

  private haBrokerCard(): TemplateResult {
    const b = this.haBroker;
    const urlBad = b.url.trim() !== '' && !parseMqttUrl(b.url);
    /* effective TLS mirrors the runtime: transport ssl/wss always;
       auto honours useTls; explicit tcp/ws ignore it. */
    const tlsActive = b.transport === 2 || b.transport === 4 || (b.transport === 0 && b.useTls);
    const textIn = (
      key: keyof HaBroker,
      label: string,
      val: string,
      opts: { title?: string } = {},
    ) =>
      this.haField(
        label,
        opts.title ?? '',
        html`<input
          class="fbd-in"
          .value=${val}
          @change=${(e: Event) =>
            this.setHaBroker({ [key]: (e.target as HTMLInputElement).value })}
        />`,
      );
    const probe = this.haProbe;
    return html`
      <div class="plc-ha-grid">
        ${this.haField(
          'mqtt url',
          'mqtt://, mqtts://, ws://, wss:// (http(s):// = MQTT over WebSocket); user:pass@ may be embedded — port and TLS are derived from the scheme',
          html`<input
            class="fbd-in plc-ha-urlin"
            placeholder="wss://user:pass@broker.example/mqtt"
            .value=${b.url}
            @change=${(e: Event) => this.setHaBrokerUrl((e.target as HTMLInputElement).value)}
          />`,
          'plc-ha-url',
        )}
        ${textIn('dev', 'device', b.dev, {
          title: 'MQTT client/device name published in discovery',
        })}
        ${textIn('host', 'host', b.host, {
          title: 'broker host — ws/wss may carry a /path suffix (e.g. broker.example/mqtt)',
        })}
        ${this.haField(
          'port',
          'broker port — defaults per scheme (1883/8883/80/443)',
          html`<input
            class="fbd-in"
            type="number"
            .value=${String(b.port)}
            @change=${(e: Event) =>
              this.setHaBroker({
                port: Number((e.target as HTMLInputElement).value) || this.haBroker.port,
              })}
          />`,
        )}
        ${textIn('user', 'user', b.user, {
          title: 'MQTT username — overrides user:pass@ embedded in the URL',
        })}
        ${this.haField(
          'password',
          'MQTT password — kept in the instance config, never sent anywhere but the broker probe',
          html`<input
            class="fbd-in"
            type="password"
            .value=${b.pass}
            @change=${(e: Event) =>
              this.setHaBroker({ pass: (e.target as HTMLInputElement).value })}
          />`,
        )}
        ${this.haField(
          'transport',
          'auto picks from useTls/port; ws/wss = MQTT over WebSocket',
          html`<select
            @change=${(e: Event) =>
              this.setHaBroker({ transport: Number((e.target as HTMLSelectElement).value) })}
          >
            <option value="0" ?selected=${b.transport === 0}>auto</option>
            <option value="1" ?selected=${b.transport === 1}>tcp</option>
            <option value="2" ?selected=${b.transport === 2}>ssl (TLS)</option>
            <option value="3" ?selected=${b.transport === 3}>ws</option>
            <option value="4" ?selected=${b.transport === 4}>wss (TLS)</option>
          </select>`,
        )}
        ${this.haField(
          'mqtt version',
          'protocol level used by the generated blocks',
          html`<select
            @change=${(e: Event) =>
              this.setHaBroker({ mqttVer: Number((e.target as HTMLSelectElement).value) })}
          >
            <option value="5" ?selected=${b.mqttVer === 5}>5</option>
            <option value="3" ?selected=${b.mqttVer === 3}>3.1.1</option>
          </select>`,
        )}
        ${this.haField(
          'TLS',
          'use TLS for auto/tcp transports (ssl/wss transports are always TLS)',
          html`<span class="plc-ha-checkrow"
            ><input
              type="checkbox"
              .checked=${b.useTls}
              @change=${(e: Event) =>
                this.setHaBroker({ useTls: (e.target as HTMLInputElement).checked })}
            />
            enabled</span
          >`,
        )}
        ${this.haField(
          'insecure TLS',
          'skip broker certificate verification — test/self-signed brokers only',
          html`<span class="plc-ha-checkrow"
            ><input
              type="checkbox"
              ?disabled=${!tlsActive}
              .checked=${b.insecure}
              @change=${(e: Event) =>
                this.setHaBroker({ insecure: (e.target as HTMLInputElement).checked })}
            />
            skip verify</span
          >`,
        )}
        ${this.haField(
          'ca file',
          'CA certificate path on the PLC runtime host — empty uses the system trust store',
          html`<input
            class="fbd-in"
            ?disabled=${!tlsActive}
            placeholder="(system trust store)"
            .value=${b.ca}
            @change=${(e: Event) => this.setHaBroker({ ca: (e.target as HTMLInputElement).value })}
          />`,
        )}
        ${this.haField(
          'cert file',
          'client certificate path — only for brokers requiring mutual TLS',
          html`<input
            class="fbd-in"
            ?disabled=${!tlsActive}
            placeholder="(mutual TLS)"
            .value=${b.cert}
            @change=${(e: Event) => this.setHaBroker({ cert: (e.target as HTMLInputElement).value })}
          />`,
        )}
        ${this.haField(
          'key file',
          'client key path — pairs with the cert file',
          html`<input
            class="fbd-in"
            ?disabled=${!tlsActive}
            .value=${b.key}
            @change=${(e: Event) => this.setHaBroker({ key: (e.target as HTMLInputElement).value })}
          />`,
        )}
        ${this.haField(
          'cycle s',
          'service scan time in seconds',
          html`<input
            class="fbd-in"
            type="number"
            step="0.01"
            .value=${String(b.cycle)}
            @change=${(e: Event) =>
              this.setHaBroker({ cycle: Number((e.target as HTMLInputElement).value) || 0.1 })}
          />`,
        )}
        ${this.haField(
          'link',
          'runtime transport — mqtt = broker blocks; api/auto add the HA REST path',
          html`<select
            @change=${(e: Event) =>
              this.setHaBroker({ link: (e.target as HTMLSelectElement).value as HaBroker['link'] })}
          >
            <option value="mqtt" ?selected=${b.link === 'mqtt'}>mqtt</option>
            <option value="auto" ?selected=${b.link === 'auto'}>auto (mqtt+api)</option>
            <option value="api" ?selected=${b.link === 'api'}>api (REST)</option>
          </select>`,
        )}
      </div>
      <div class="plc-ha-probe" role="status">
        <button
          class="chip-btn"
          ?disabled=${probe.state === 'testing' || urlBad}
          title="open a real MQTT connection and check the CONNACK — verifies reachability and credentials"
          @click=${() => void this.runHaProbe()}
        >
          ${probe.state === 'testing' ? 'testing…' : 'test connection'}
        </button>
        ${
          probe.state === 'testing'
            ? html`<span class="plc-dim">connecting…</span>`
            : probe.state === 'ok'
              ? html`<span class="plc-ok"
                  >connected · ${probe.transport} · ${probe.detail} (${probe.ms} ms)</span
                >`
              : probe.state === 'fail'
                ? html`<span class="plc-ha-probefail" title=${probe.detail}
                    >failed — ${probe.detail}</span
                  >`
                : urlBad
                  ? html`<span class="plc-ha-probefail">unsupported MQTT URL</span>`
                  : html`<span class="plc-dim">not tested yet</span>`
        }
      </div>
      ${
        urlBad
          ? html`<p class="fbd-warn">
              unsupported MQTT URL — use mqtt://, mqtts://, ws://, wss://, or
              http(s)://host[:port][/path]
            </p>`
          : html`<p class="plc-dim">
              mqtt/mqtts use plain or TLS MQTT; ws/wss and http/https use MQTT over WebSocket. A URL
              path such as <code>/mqtt</code> is preserved for the WebSocket upgrade. The probe
              verifies the full CONNECT → CONNACK exchange, including credentials.
            </p>`
      }
      ${
        b.link !== 'mqtt'
          ? html`<p class="plc-dim">
              ${
                b.link === 'auto'
                  ? 'auto: MQTT first, REST fallback — entity creation stays MQTT discovery.'
                  : 'api: REST only (http://) — needs the URL + long-lived token above; entity creation is unavailable.'
              }
            </p>`
          : ''
      }
    `;
  }

  private haEntityTable(ents: HaEntity[], pou: Pou): TemplateResult {
    if (!ents.length) {
      return html`<p class="plc-dim">
        no entities match — ${this.haEntities?.length ?? 0} discovered
      </p>`;
    }
    const sel = this.haSel;
    return html`
      <div class="plc-ha-filter">
        <input
          class="fbd-in"
          placeholder="filter entities…"
          .value=${this.haFilter}
          @input=${(e: Event) => {
            this.haFilter = (e.target as HTMLInputElement).value;
          }}
        />
        <select
          @change=${(e: Event) => {
            this.haDomain = (e.target as HTMLSelectElement).value;
          }}
        >
          <option value="">all domains</option>
          ${['sensor', 'binary_sensor', 'switch', 'light', 'number', 'text', 'button', 'event'].map(
            (d) => html`<option value=${d} ?selected=${d === this.haDomain}>${d}</option>`,
          )}
        </select>
        <button
          class="chip-btn"
          ?disabled=${sel.size === 0}
          title="mirror the selected entities into PLC variables (HA MQTT statestream)"
          @click=${() => {
            const all = this.haEntities ?? [];
            const bs = all.filter((e) => sel.has(e.entity_id)).map((e) => importBinding(e));
            this.addHaBindings(bs, pou);
            this.haSel = new Set();
          }}
        >
          import selected${sel.size ? ` (${sel.size})` : ''}
        </button>
      </div>
      <table class="plc-table plc-ha-table">
        <thead>
          <tr>
            <th></th>
            <th>entity</th>
            <th>state</th>
            <th>unit</th>
            <th>kind</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${ents.slice(0, 300).map(
            (e) =>
              html`<tr>
                <td>
                  <input
                    type="checkbox"
                    .checked=${sel.has(e.entity_id)}
                    @change=${(ev: Event) =>
                      this.toggleHaSel(e.entity_id, (ev.target as HTMLInputElement).checked)}
                  />
                </td>
                <td>${e.entity_id}<br /><span class="plc-dim">${e.name}</span></td>
                <td>${e.state}</td>
                <td>${e.unit ?? ''}</td>
                <td class="plc-dim">${kindLabel(7)}</td>
                <td>
                  <button
                    class="chip-btn"
                    title="mirror ${e.entity_id} into a PLC variable (requires HA mqtt_statestream)"
                    @click=${() => this.addHaBindings([importBinding(e)], pou)}
                  >
                    + import
                  </button>
                </td>
              </tr>`,
          )}
        </tbody>
      </table>
      ${
        ents.length > 300
          ? html`<p class="plc-dim">showing 300 of ${ents.length} — filter to narrow</p>`
          : nothing
      }
    `;
  }

  /** Place a catalog entity FB (FB_HaEntity, mqtt blocks, IO-Link, …)
      into the open FBD network + auto-attach its library source —
      the same flow the canvas palette uses. */
  private addEntityBlock(i: PaletteItem, pou: Pou): void {
    const ni = this.deviceTargetNet(pou);
    const net = pou.networks[ni]!;
    const used = new Set(net.blocks.map((b) => b.instance ?? ''));
    let k = 1;
    while (used.has(`i${k}`)) k++;
    const blk: Block = {
      id: nextNodeId(pou),
      kind: i.kind === 'function' ? 'function' : 'fb',
      type_ref: i.type,
      instance: `i${k}`,
      pos: { x: 2 + (net.blocks.length % 5) * 20, y: 2 },
      params: {},
      exec_order: 0,
      negated: [],
      comment: '',
    };
    pou.networks[ni] = { ...net, blocks: [...net.blocks, blk] };
    this.commitPou(pou);
    if (i.lib && i.srcFile) void this.attachLibSrc(i.lib, i.srcFile);
    this.save();
    this.flash(`added ${i.type}`);
  }

  /** Fetch + attach a library source (need-libsrc flow, callable from
      panels outside the canvas). */
  private attachLibSrc(lib: string, file: string): Promise<void> {
    const stem = libStem(file);
    const have = Object.keys(this.project.stSources).some(
      (k) => k.toUpperCase() === stem.toUpperCase(),
    );
    if (have) return Promise.resolve();
    return fetchLibSrc(this.ctl, lib, file).then((src) => {
      if (!src) {
        this.flash(`could not fetch ${file} from the backend — attach the .st source manually`);
        return;
      }
      this.project.stSources[stem] = src;
      this.save();
      this.requestUpdate();
      this.flash(`attached ${file}`);
    });
  }

  private addAllBusDevices(slaves: BusSlave[], pou?: Pou, busPrefix = ''): void {
    let n = 0;
    for (const s of slaves) if (this.addBusDevice(s, true, pou, busPrefix)) n++;
    if (n) this.save();
    this.flash(n ? `added + wired ${n} terminal(s)` : 'nothing to add');
  }

  /** mapped ✓ → open the POU/network containing the claiming block. */
  private jumpToDevice(ref: { pouId: string; net: number }): void {
    this.gotoActivity('program', 'explorer');
    this.selNet = ref.net;
    this.openTab(ref.pouId, 'fbd');
  }

  private busCatalogTable(text: string): TemplateResult {
    const eps = parseBusCatalog(text);
    return html`
      <table class="plc-table">
        <thead>
          <tr>
            <th>dir</th>
            <th>endpoint</th>
            <th>bytes</th>
          </tr>
        </thead>
        <tbody>
          ${eps.map(
            (e) =>
              html`<tr>
                <td>${e.tx ? 'tx→%I' : 'rx→%Q'}</td>
                <td>${e.key}</td>
                <td>${e.size}</td>
              </tr>`,
          )}
        </tbody>
      </table>
    `;
  }

  /** I/O Mapping — deploy map moved out of the old Deploy pane. */
  private iomapSection(): TemplateResult {
    this.ensureBusData();
    return html`
      <div class="tile-scroll">
        <h3>
          I/O Mapping
          <span class="plc-dim">process image ↔ transport channels, saved with the project</span>
        </h3>
        ${this.ioMapCard()}
      </div>
    `;
  }

  // ---- Configure: libraries / services / commissioning --------------

  /** Libraries — sources resolved into the project. */
  private librariesSection(): TemplateResult {
    const libs = this.catalogLibs ?? [];
    const groupCount = this.catGroups.length;
    return html`
      <div class="tile-scroll">
        <h3>Libraries <span class="plc-dim">sources compiled into the project</span></h3>
        ${this.libraryRows()}
        <h4>installed catalog</h4>
        ${
          libs.length
            ? html`<p class="plc-dim">
                ${libs.map((l) => l.name).join(', ')} — ${groupCount} source file
                group${groupCount === 1 ? '' : 's'}. Blocks you use resolve automatically: their
                source is fetched and embedded when a block, pin, or ST reference appears — nothing
                to attach by hand.
              </p>`
            : html`<p class="plc-dim">
                no installed-library catalog — start <code>tplc serve</code> with a libraries dir
                (<code>--libdir</code>) and the blocks appear in the FBD palette with automatic
                source resolution.
              </p>`
        }
      </div>
    `;
  }

  /** Services — runtime service connections (MQTT brokers, …). */
  private servicesSection(): TemplateResult {
    return html`
      <div class="tile-scroll">
        <h3>Services <span class="plc-dim">runtime service connections</span></h3>
        ${this.ctlOk === false ? this.ctlOfflineNote() : nothing} ${this.mqttBrokersCard()}
      </div>
    `;
  }

  /** Sections that host re-homed rail tiles (commissioning,
      diagnostics, explore) — the tile elements mount in updated(). */
  private tilesSection(name: string): TemplateResult {
    return html`
      <div class="tile-scroll">
        <h3>${name}</h3>
        <div class="plc-tiles"></div>
      </div>
    `;
  }

  // ---- Debug: run control / task runtime ----------------------------

  /** Run-control header — always visible while the Debug activity is
      active: program state + deploy/start/stop actions. The detailed
      cards stay in the Run section below. */
  private runHeader(): TemplateResult {
    const ctl = this.ctl;
    const p = this.prog;
    const state = p ? (['stopped', 'running', 'fault'][p.state] ?? `s${p.state}`) : 'no program';
    const retainKb =
      p?.retainDirtyBytes !== undefined
        ? `${(Number(p.retainDirtyBytes) / 1024).toFixed(1)}kB`
        : '';
    return html`
      <div class="plc-runbar">
        <span class="plc-runstate ${p ? `s${p.state}` : ''}">
          ${p ? icon('circle-dot') : icon('circle')} ${state}
        </span>
        <span class="plc-dim">
          ${p ? `${p.name}${p.epoch !== undefined ? ` · epoch ${p.epoch}` : ''}${p.version ? ` · ${p.version}` : ''}${p.deployedAtNs ? ` · deployed ${new Date(Number(p.deployedAtNs / 1_000_000n)).toLocaleTimeString()}` : ''}` : 'connect to a target — Debug → Run refreshes'}
        </span>
        <span class="spacer"></span>
        <input type="file" id="plc-pkg" accept=".tplc" hidden @change=${this.onPkgFile} />
        <button
          class="chip-btn"
          title="compile the project and deploy the .tplc package to the connected target"
          ?disabled=${this.compiling}
          @click=${() => void this.onBuildDeploy()}
        >
          ${this.compiling ? 'building…' : html`${icon('save')} build & deploy`}
        </button>
        <button
          class="chip-btn"
          title="deploy a pre-built .tplc package file instead of compiling"
          @click=${() => this.querySelector<HTMLInputElement>('#plc-pkg')?.click()}
        >
          ${icon('file-input')} .tplc…
        </button>
        <button
          class="chip-btn"
          title="start the deployed program on the target"
          @click=${() => this.ctlOp('start', () => ctl.progStart())}
        >
          ${icon('play')} start
        </button>
        <button
          class="chip-btn"
          title="stop the running program on the target"
          @click=${() => this.ctlOp('stop', () => ctl.progStop())}
        >
          ${icon('square')} stop
        </button>
        <button
          class="chip-btn"
          title="rollback to the previously deployed program version"
          @click=${() => this.ctlOp('rollback', () => ctl.progRollback())}
        >
          ${icon('rotate-ccw')} rollback
        </button>
        ${
          this.deployFrac !== undefined
            ? html`<span class="plc-dim">uploading ${(this.deployFrac * 100).toFixed(0)}%</span>`
            : nothing
        }
        ${retainKb ? html`<span class="plc-dim" title="dirty retain bytes">retain ${retainKb}</span>` : nothing}
        ${
          p?.shadowState !== undefined
            ? html`<span class="plc-dim">shadow ${p.shadowState}</span>`
            : nothing
        }
      </div>
    `;
  }

  /** Run — program/task detail tables (the old Deploy pane's run
      half; its configuration passengers live under Configure). */
  private runSection(): TemplateResult {
    return html`
      <div class="tile-scroll">
        <h3>Run <span class="plc-dim">program + task detail</span></h3>
        <div class="plc-ctlbar">
          <span class="plc-dim">backend</span>
          <code>${this.ctl.url}</code>
          ${
            this.ctlOk === undefined
              ? nothing
              : html`<span class="${this.ctlOk ? 'plc-ok' : 'fbd-warn'}"
                  >${this.ctlOk ? 'connected' : 'unreachable'}</span
                >`
          }
          <button
            class="chip-btn"
            title="re-probe the backend and refresh program/task state"
            @click=${this.refreshCtl}
          >
            refresh
          </button>
        </div>
        ${this.ctlOk === false ? this.ctlOfflineNote() : nothing}
        ${this.ctlErr ? html`<p class="fbd-warn">${this.ctlErr}</p>` : nothing}
        ${this.prog ? this.progTable(this.prog) : nothing} ${this.shadowCard()}
        ${this.retain ? this.retainCard(this.retain) : nothing} ${this.odCard()}
        ${this.journalCard()}
        ${this.rt ? html`<p class="plc-dim">rt: up ${this.rt.uptimeS}s · ${this.rt.progCount} progs (${this.rt.runningCount} running) · master ${this.rt.masterStatus} plc ${this.rt.plcStatus}${this.rt.version ? ` · ${this.rt.version}` : ''}</p>` : nothing}
      </div>
    `;
  }

  /** Tasks (runtime) — suspend/step/resume + trigger/watch channels. */
  private tasksRtSection(): TemplateResult {
    return html`
      <div class="tile-scroll">
        <h3>Tasks <span class="plc-dim">runtime control — suspend, step, triggers</span></h3>
        ${this.ctlOk === false ? this.ctlOfflineNote() : nothing}
        ${
          this.dbg
            ? this.debugCard(this.dbg)
            : html`<p class="plc-dim">
                no debug state yet — connect to a running PLC (Debug → Run → refresh).
              </p>`
        }
      </div>
    `;
  }

  /* ---------------- project pane ---------------- */

  private projInfoLoaded = false;
  private projInfoProbed = false;
  private projEdit: Record<string, string> = {};
  /* project-file mirroring: stSources stems that back a real project
     file (fileMap) write edits back via project_file_put, debounced */
  private fileDirty = new Set<string>();
  private fileSyncTimer?: number;
  private filePreview?: { path: string; content: string };

  private async refreshProjectPane(): Promise<void> {
    this.projBusy = true;
    try {
      const [info, files, entries, commits, recent, branch] = await Promise.all([
        remoteProjectInfo(this.ctl),
        pa.projectFiles(this.ctl),
        pa.gitStatus(this.ctl),
        pa.gitLog(this.ctl, 30),
        pa.projectsRecent(this.ctl),
        pa.gitBranch(this.ctl),
      ]);
      this.projInfo = info;
      this.projFiles = files;
      this.gitEntries = entries;
      this.gitCommits = commits;
      this.projRecent = recent;
      this.gitBranch = branch;
      if (info) {
        const m = info.manifest ?? {};
        this.projEdit = {
          name: m.name ?? info.name ?? '',
          description: m.description ?? '',
          sources: (m.sources ?? []).join(', '),
          libs: (m.libs ?? []).join(', '),
          taskPeriodNs: m.taskPeriodNs?.toString() ?? '',
          imageIn: m.imageIn?.toString() ?? '',
          imageOut: m.imageOut?.toString() ?? '',
        };
      }
      this.projInfoLoaded = true;
    } finally {
      this.projBusy = false;
      this.publishPlcState();
      this.requestUpdate();
    }
  }

  /** Open a project file from the Project pane. `.st` sources mirror
      into stSources as a file-backed lib tab (edits write back via
      project_file_put); other text files preview inline. */
  private async openProjectFile(path: string): Promise<void> {
    const f = await pa.projectFileGet(this.ctl, path);
    if (!f) {
      this.flash(`cannot read ${path} — is a project open on the backend?`);
      return;
    }
    if (!/\.st$/i.test(path)) {
      this.filePreview = { path, content: f.content };
      this.requestUpdate();
      return;
    }
    const base = (path.split('/').pop() ?? path).replace(/\.st$/i, '');
    const sanitize = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_') || 'src';
    let stem = sanitize(base);
    for (
      let n = 2;
      this.project.stSources[stem] !== undefined && this.project.fileMap?.[stem] !== path;
      n++
    )
      stem = `${sanitize(base)}_${n}`;
    /* only (re)import when the stem isn't already this file's mirror —
       re-clicking an open file must not clobber in-flight edits */
    if (this.project.stSources[stem] === undefined || this.project.fileMap?.[stem] !== path) {
      this.project.stSources[stem] = f.content;
      (this.project.fileMap ??= {})[stem] = path;
      this.save();
    }
    this.openTab(stem, 'lib');
  }

  private queueFileSync(key: string): void {
    this.fileDirty.add(key);
    if (this.fileSyncTimer !== undefined) clearTimeout(this.fileSyncTimer);
    this.fileSyncTimer = window.setTimeout(() => void this.flushFileSync(), 800);
  }

  /** push dirty file-backed stSources back to their project paths. */
  private async flushFileSync(): Promise<void> {
    this.fileSyncTimer = undefined;
    const keys = [...this.fileDirty];
    this.fileDirty.clear();
    for (const k of keys) {
      const path = this.project.fileMap?.[k];
      const src = this.project.stSources[k];
      if (path && src !== undefined) await pa.projectFilePut(this.ctl, path, src).catch(() => {});
    }
  }

  /** Adopt backend project info as THE open project: swap the IDE
      document to its manifest.ui (when present), reset editor tabs —
      the IDE scope is exactly one project at a time. */
  private adoptProjectInfo(info: pa.ProjectInfo, verb: string): void {
    this.projInfo = info;
    const rp = plcProjectFromJson(info.manifest?.ui);
    if (rp) {
      this.project = rp;
      this.selPou = rp.fbd.pous[0]?.id ?? '';
      this.selNet = 0;
      this.selLib = undefined;
      this.tabs = [];
      this.activeTab = undefined;
      saveProject(rp);
    }
    this.projPickerOpen = false;
    this.flash(`${verb}: ${info.name} (${info.root})`);
    void this.refreshProjectPane();
    this.publishPlcState();
    this.requestUpdate();
  }

  private async projOpenDir(path: string): Promise<void> {
    this.projBusy = true;
    try {
      const info = await pa.projectOpen(this.ctl, path);
      this.adoptProjectInfo(info, 'project opened');
    } catch (e) {
      this.flash(`open failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.projBusy = false;
      this.requestUpdate();
    }
  }

  /** Create + open a new project workspace at `path` (scaffolds
      .tplc/, src/, git repo via the backend). */
  private async projCreateDir(path: string): Promise<void> {
    this.projBusy = true;
    try {
      const info = await pa.projectNew(this.ctl, path, this.projPickerName.trim() || undefined);
      this.adoptProjectInfo(info, 'project created');
    } catch (e) {
      this.flash(`create failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.projBusy = false;
      this.requestUpdate();
    }
  }

  /** Public hook for the shell navbar project selector. */
  openProjectPicker(): void {
    this.projPickerOpen = true;
    void this.refreshProjectPane();
    this.requestUpdate();
  }

  /** Project/workspace picker — the single place projects are
      selected or created (shell navbar + Configure → Project). */
  private projectPicker(): TemplateResult {
    const info = this.projInfo;
    const current = info?.root ?? '';
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) {
            this.projPickerOpen = false;
            this.requestUpdate();
          }
        }}
      >
        <div class="plc-tpl-dialog">
          <div class="plc-tpl-title">Project &amp; workspace</div>
          <div class="plc-tpl-sub">
            ${
              info
                ? html`Current: <strong>${info.name}</strong> · <code>${info.root}</code>`
                : html`No backend project open — the IDE document lives in this browser only.`
            }
          </div>
          ${
            this.projRecent.length
              ? html`<div class="plc-tpl-sub">Recent workspaces</div>
                  <div class="plc-projrecent-list">
                    ${this.projRecent.map(
                      (r) => html`
                        <button
                          class="plc-projrecent${r === current ? ' current' : ''}"
                          title=${r === current ? 'current project' : `open ${r}`}
                          ?disabled=${this.projBusy || r === current}
                          @click=${() => void this.projOpenDir(r)}
                        >
                          ${r}${r === current ? ' ✓' : ''}
                        </button>
                      `,
                    )}
                  </div>`
              : nothing
          }
          <div class="plc-ctlbar">
            <input
              class="fbd-in wide"
              placeholder="/path/to/project  (open existing or create new)"
              .value=${this.projPickerPath}
              @input=${(ev: Event) => {
                this.projPickerPath = (ev.target as HTMLInputElement).value;
              }}
            />
            <input
              class="fbd-in"
              placeholder="name (optional)"
              .value=${this.projPickerName}
              @input=${(ev: Event) => {
                this.projPickerName = (ev.target as HTMLInputElement).value;
              }}
            />
            <button
              class="chip-btn"
              title="open the project at this path (adopts or initializes .tplc/project.json)"
              ?disabled=${this.projBusy || !this.projPickerPath.trim()}
              @click=${() => void this.projOpenDir(this.projPickerPath.trim())}
            >
              open
            </button>
            <button
              class="chip-btn primary"
              title="create a new project workspace at this path — scaffolds .tplc/, src/main.st and a git repo"
              ?disabled=${this.projBusy || !this.projPickerPath.trim()}
              @click=${() => void this.projCreateDir(this.projPickerPath.trim())}
            >
              new project
            </button>
          </div>
          <div class="plc-tpl-foot">
            <button
              class="chip-btn"
              title="project settings — manifest, files and git live under Configure → Project"
              @click=${() => {
                this.projPickerOpen = false;
                this.gotoActivity('configure', 'project');
              }}
            >
              project settings…
            </button>
            <button
              class="chip-btn"
              title="close the picker"
              @click=${() => {
                this.projPickerOpen = false;
                this.requestUpdate();
              }}
            >
              close
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private async projSaveManifest(): Promise<void> {
    const info = this.projInfo;
    if (!info) return;
    const e = this.projEdit;
    const csv = (s: string) =>
      s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    const manifest: pa.ProjectManifest = {
      ...(info.manifest ?? {}),
      name: e.name || info.name,
      description: e.description || undefined,
      sources: csv(e.sources ?? ''),
      libs: csv(e.libs ?? ''),
      taskPeriodNs: e.taskPeriodNs ? Number(e.taskPeriodNs) : undefined,
      imageIn: e.imageIn ? Number(e.imageIn) : undefined,
      imageOut: e.imageOut ? Number(e.imageOut) : undefined,
      ui: this.project,
    };
    try {
      await pa.projectSave(this.ctl, manifest);
      this.flash('project manifest saved');
    } catch (err) {
      this.flash(`save failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  private async projGitCommit(): Promise<void> {
    const msg = this.gitMsg.trim();
    if (!msg) return;
    try {
      const short = await pa.gitCommit(this.ctl, msg);
      this.gitMsg = '';
      this.flash(short ? `committed ${short}` : 'commit failed');
      await this.refreshProjectPane();
    } catch (e) {
      this.flash(`commit failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  private async projGitDiff(path?: string): Promise<void> {
    this.gitDiffText = await pa.gitDiff(this.ctl, path);
    this.requestUpdate();
  }

  private projectPane(): TemplateResult {
    if (!this.projInfoLoaded && !this.projBusy) void this.refreshProjectPane();
    const info = this.projInfo;
    const e = this.projEdit;
    const field = (key: string, label: string, ph = '') => html`
      <label class="plc-projfield"
        >${label}
        <input
          class="fbd-in"
          .value=${e[key] ?? ''}
          placeholder=${ph}
          @input=${(ev: Event) => {
            this.projEdit = { ...this.projEdit, [key]: (ev.target as HTMLInputElement).value };
          }}
      /></label>
    `;
    return html`
      <div class="tile-scroll">
        <h3>Project</h3>
        ${
          info
            ? html`<div class="plc-dim">
                <strong>${info.name}</strong> · ${info.root}
                ${info.git ? html`· git <code>${info.branch || '?'}</code>` : html`· no git`}
              </div>`
            : html`<p class="fbd-warn">
                No project open — the IDE document persists in this browser only. Open a project
                directory to get file persistence + git versioning.
              </p>`
        }

        <h4>Open project</h4>
        <div class="plc-ctlbar">
          <input
            class="fbd-in wide"
            placeholder="/path/to/project"
            .value=${this.projOpenPath}
            @input=${(ev: Event) => {
              this.projOpenPath = (ev.target as HTMLInputElement).value;
            }}
          />
          <button
            class="chip-btn"
            title="open the project directory at the entered path"
            ?disabled=${this.projBusy || !this.projOpenPath.trim()}
            @click=${() => void this.projOpenDir(this.projOpenPath.trim())}
          >
            open
          </button>
          <button
            class="chip-btn"
            title="reload project info, file list, and git status"
            ?disabled=${this.projBusy}
            @click=${() => void this.refreshProjectPane()}
          >
            refresh
          </button>
        </div>
        ${
          this.projRecent.length
            ? html`<div class="plc-dim">recent:</div>
                ${this.projRecent.map(
                  (r) =>
                    html`<div class="plc-projrecent" @click=${() => void this.projOpenDir(r)}>
                      ${r}
                    </div>`,
                )}`
            : nothing
        }
        ${
          info
            ? html`
                <h4>Manifest</h4>
                <div class="plc-projgrid">
                  ${field('name', 'name')} ${field('description', 'description')}
                  ${field('sources', 'sources', 'src/main.st, src/other.st')}
                  ${field('libs', 'library dirs', 'libs, ../TetherPLC/libraries/tempctrl')}
                  ${field('taskPeriodNs', 'task period ns', '10000000')}
                  ${field('imageIn', 'image %I bytes', '64')}
                  ${field('imageOut', 'image %Q bytes', '64')}
                </div>
                <button
                  class="chip-btn"
                  title="write the manifest fields (.tplc/project.json) to the project directory"
                  @click=${() => void this.projSaveManifest()}
                >
                  save manifest
                </button>
                <span class="plc-dim"> (ui document is saved automatically on edit)</span>

                <h4>Files (${this.projFiles.length})</h4>
                <div class="plc-projfiles">
                  ${this.projFiles.slice(0, 200).map(
                    (f) =>
                      html`<div class="plc-projfile" title=${f.path}>
                        <code>${f.path}</code> <span class="plc-dim">${f.size} B</span>
                        <button
                          class="chip-btn"
                          title="open this file — .st sources become editable project sources; others preview"
                          @click=${() => void this.openProjectFile(f.path)}
                        >
                          open
                        </button>
                        <button
                          class="chip-btn"
                          title="show the git diff for this file"
                          @click=${() =>
                            void pa.gitDiff(this.ctl, f.path).then((d) => {
                              this.gitDiffText = d;
                              this.requestUpdate();
                            })}
                        >
                          diff
                        </button>
                      </div>`,
                  )}
                </div>
                ${
                  this.filePreview
                    ? html`<h4>${this.filePreview.path}</h4>
                        <pre class="plc-diff">${this.filePreview.content}</pre>`
                    : nothing
                }

                <h4>Git ${info.git ? html`<code>${this.gitBranch}</code>` : nothing}</h4>
                ${
                  this.gitEntries.length
                    ? html`<div class="plc-projgit">
                        ${this.gitEntries.map(
                          (g) =>
                            html`<div class="plc-progmeta">
                              <code>${g.status}</code> ${g.path}
                              <button
                                class="chip-btn"
                                title="show the git diff for this file"
                                @click=${() =>
                                  void pa.gitDiff(this.ctl, g.path).then((d) => {
                                    this.gitDiffText = d;
                                    this.requestUpdate();
                                  })}
                              >
                                diff
                              </button>
                            </div>`,
                        )}
                      </div>`
                    : html`<div class="plc-ok">working tree clean</div>`
                }
                <div class="plc-ctlbar">
                  <input
                    class="fbd-in wide"
                    placeholder="commit message"
                    .value=${this.gitMsg}
                    @input=${(ev: Event) => {
                      this.gitMsg = (ev.target as HTMLInputElement).value;
                    }}
                    @keydown=${(ev: KeyboardEvent) => {
                      if (ev.key === 'Enter') void this.projGitCommit();
                    }}
                  />
                  <button
                    class="chip-btn"
                    title="commit all working-tree changes with the typed message"
                    ?disabled=${!this.gitMsg.trim()}
                    @click=${() => void this.projGitCommit()}
                  >
                    commit all
                  </button>
                </div>
                ${
                  this.gitDiffText != null
                    ? html`<pre class="plc-diff">${this.gitDiffText || '(no diff)'}</pre>`
                    : nothing
                }
                <h4>History</h4>
                <div class="plc-projgit">
                  ${this.gitCommits.map(
                    (c) =>
                      html`<div class="plc-progmeta">
                        <code>${c.short}</code> ${c.message}
                        <span class="plc-dim"
                          >${c.author} · ${new Date(c.time * 1000).toLocaleString()}</span
                        >
                      </div>`,
                  )}
                </div>
              `
            : nothing
        }
      </div>
    `;
  }

  private progTable(p: ProgStatus): TemplateResult {
    return html`
      <h4>
        program ${p.name}
        <span class="plc-dim"
          >${['stopped', 'running', 'fault'][p.state] ?? p.state} · ${p.cycles}
          cycles${p.epoch !== undefined ? ` · epoch ${p.epoch}` : ''}</span
        >
      </h4>
      <table class="plc-table">
        <thead>
          <tr>
            <th>task</th>
            <th>state</th>
            <th>period</th>
            <th>runs</th>
            <th>overruns</th>
            <th>exec avg/max</th>
            <th>faults</th>
            <th>debug</th>
          </tr>
        </thead>
        <tbody>
          ${p.tasks.map(
            (t, i) =>
              html`<tr
                title=${`release jitter: ${t.late} late start(s)${t.lastLateNs !== undefined ? `, worst ${t.lastLateNs} ns` : ''} — scheduling noise, not deadline misses`}
              >
                <td>${t.name}</td>
                <td>${['idle', 'sched', 'susp'][t.state] ?? t.state}</td>
                <td>${Number(t.periodNs) / 1e6} ms</td>
                <td>${t.runs}</td>
                <td class=${Number(t.overruns ?? 0n) > 0n ? 'fbd-warn' : nothing}>
                  ${t.overruns !== undefined ? t.overruns : '—'}
                </td>
                <td class="plc-dim">
                  ${
                    t.execAvgNs !== undefined
                      ? `${fmtDur(t.execAvgNs)} / ${fmtDur(t.execMaxNs ?? 0n)}`
                      : '—'
                  }
                </td>
                <td>${t.faults}</td>
                <td class="plc-task-dbg">
                  ${
                    t.state === 2
                      ? html`<button
                            class="chip-btn"
                            title="resume the suspended task"
                            @click=${() => this.ctlOp('resume', () => this.ctl.taskResume(i))}
                          >
                            resume</button
                          ><button
                            class="chip-btn"
                            title="step the suspended task once"
                            @click=${() => this.ctlOp('step', () => this.ctl.taskStep(i, 1))}
                          >
                            step</button
                          ><button
                            class="chip-btn"
                            title="step the suspended task 10 times"
                            @click=${() => this.ctlOp('step×10', () => this.ctl.taskStep(i, 10))}
                          >
                            +10
                          </button>`
                      : html`<button
                          class="chip-btn"
                          title="suspend this task until resumed or stepped"
                          ?disabled=${p.state !== 1}
                          @click=${() => this.ctlOp('suspend', () => this.ctl.taskSuspend(i))}
                        >
                          suspend
                        </button>`
                  }
                </td>
              </tr>`,
          )}
        </tbody>
      </table>
      ${this.progMeta(p)}
    `;
  }

  /** v2+ program metadata: version, deploy time, fault/force/retain
      and online-change quarantine state — omitted when all default */
  private progMeta(p: ProgStatus): TemplateResult | typeof nothing {
    const parts: string[] = [];
    if (p.version) parts.push(`v${p.version}`);
    if (p.deployedAtNs)
      parts.push(`deployed ${new Date(Number(p.deployedAtNs / 1000000n)).toLocaleString()}`);
    if (p.lastFaultCode)
      parts.push(
        `last fault rc=${p.lastFaultCode}` +
          (p.faultCycle !== undefined ? ` @cycle ${p.faultCycle}` : ''),
      );
    if (p.forceCount) parts.push(`${p.forceCount} force(s) active`);
    if (p.retainDirtyBytes) parts.push(`retain dirty ${p.retainDirtyBytes} B`);
    if (p.swapStage)
      parts.push(
        `swap stage ${p.swapStage}` + (p.quarantineLeft ? ` (${p.quarantineLeft} left)` : ''),
      );
    if (!parts.length) return nothing;
    return html`<div class="plc-dim plc-progmeta">${parts.join(' · ')}</div>`;
  }

  private shadowCard(): TemplateResult | typeof nothing {
    if (!this.ctlOk || !this.prog) return nothing;
    const sh = this.shadow;
    const diffs = this.shadowDiffs ?? [];
    const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');
    return html`
      <h4>
        shadow run
        ${
          sh?.loaded
            ? html`<span class="plc-dim"
                >${sh.name} ${sh.uuid?.slice(0, 8)} ·
                ${['stopped', 'running', 'fault'][sh.state ?? 0] ?? sh.state} · ${sh.cycles} cycles
                · ${sh.missed} missed · ${sh.diffCount} diffs
                ${sh.diffCount ? html`· last @ cycle ${sh.lastDiffCycle}` : nothing}</span
              >`
            : html`<span class="plc-dim">none loaded</span>`
        }
      </h4>
      <div class="plc-ops">
        <input type="file" id="plc-shpkg" accept=".tplc" hidden @change=${this.onShadowPkgFile} />
        <button
          class="chip-btn"
          ?disabled=${this.prog.state !== 1}
          title="deploy a .tplc package and run it as the shadow candidate"
          @click=${() => this.querySelector<HTMLInputElement>('#plc-shpkg')?.click()}
        >
          ${sh?.loaded ? 'reload…' : 'deploy as shadow…'}
        </button>
        ${
          sh?.loaded
            ? html`<button
                  class="chip-btn"
                  title="atomically adopt the shadow program and its live state"
                  @click=${() => this.onShadowPromote()}
                >
                  promote</button
                ><button
                  class="chip-btn"
                  title="re-run active→shadow state migration"
                  @click=${() => this.ctlOp('shadow reset', () => this.ctl.shadowReset())}
                >
                  reset</button
                ><button
                  class="chip-btn"
                  title="unload the shadow candidate program"
                  @click=${() => this.ctlOp('shadow drop', () => this.ctl.shadowDrop())}
                >
                  drop
                </button>`
            : nothing
        }
      </div>
      ${
        sh?.loaded
          ? html`<p class="plc-dim">
              outputs private · diffs are post-%Q byte runs · watch a candidate var as
              <code>SHADOW.&lt;sym&gt;</code>
            </p>`
          : nothing
      }
      ${
        diffs.length
          ? html`<table class="plc-table">
              <thead>
                <tr>
                  <th>cycle</th>
                  <th>img+off</th>
                  <th>active</th>
                  <th>shadow</th>
                </tr>
              </thead>
              <tbody>
                ${diffs.map(
                  (d) =>
                    html`<tr>
                      <td>${d.cycle}</td>
                      <td>0x${d.imgOff.toString(16)}</td>
                      <td><code>${hex(d.active)}</code></td>
                      <td><code>${hex(d.shadow)}</code></td>
                    </tr>`,
                )}
              </tbody>
            </table>`
          : nothing
      }
    `;
  }

  /** upload + deploy a .tplc, then load it as the shadow candidate. */
  private onShadowPkgFile = async (e: Event): Promise<void> => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.deployFrac = 0;
    this.requestUpdate();
    try {
      const uuid = await this.ctl.deploy(bytes, 0, (f) => {
        this.deployFrac = f;
        this.requestUpdate();
      });
      await this.ctl.shadowLoad(uuid);
      this.ctlErr = '';
      this.flash(
        `shadow candidate loaded: ${file.name} (${uuid.slice(0, 8)}) — it now runs beside the active program`,
      );
      await this.refreshCtl();
    } catch (e2) {
      this.ctlErr = `online change: ${e2 instanceof Error ? e2.message : e2}`;
    } finally {
      this.deployFrac = undefined;
      this.requestUpdate();
    }
  };

  /** confirm-with-summary, then adopt the shadow as the active program. */
  private async onShadowPromote(): Promise<void> {
    const sh = this.shadow;
    if (!sh?.loaded) return;
    const n = this.shadowDiffs?.length ?? 0;
    const sum =
      `shadow ${sh.name ?? ''} (${sh.uuid?.slice(0, 8)}) becomes the active program.\n\n` +
      `cycles ${sh.cycles} · missed ${sh.missed} · ` +
      `${sh.diffCount} diff${sh.diffCount === 1n ? '' : 's'} ` +
      `(${n} shown)\n\n` +
      `the shadow's live state is adopted atomically; rollback stays armed.`;
    if (!(await this.confirmModal('Promote shadow program?', sum, 'promote'))) return;
    void this.ctlOp('shadow promote', async () => {
      const r = await this.ctl.shadowPromote();
      this.flash(`shadow program promoted — running epoch ${r.epoch}`);
    });
  }

  private debugCard(d: DbgState): TemplateResult {
    const s = this.dbgSym;
    /* SHADOW.<sym> resolutions carry the shadow program uuid — compare
       against the shadow identity, not the active one */
    const stale = s && s.uuid !== (this.dbgSymShadow ? this.shadow?.uuid : d.uuid);
    return html`
      <h4>
        debug
        <span class="plc-dim">
          blob ${d.blobSize}B · retain
          ${d.retainLen > 0n ? ` off ${d.retainOff} len ${d.retainLen}` : ' none'} · ${d.symCount}
          symbols
        </span>
      </h4>
      <div class="plc-ops">
        <input
          class="fbd-in"
          list="plc-sig-names"
          placeholder="symbol name (e.g. ctu1.CV, SHADOW.cnt)"
          .value=${this.dbgSymName}
          @input=${(e: Event) => (this.dbgSymName = (e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => e.key === 'Enter' && void this.onDbgResolve()}
        />
        <button
          class="chip-btn"
          title="resolve the symbol name to a debug address"
          @click=${() => void this.onDbgResolve()}
        >
          resolve
        </button>
        ${
          s
            ? html`<span class="${stale ? 'fbd-warn' : 'plc-dim'}">
                  ${this.dbgSymShadow ? 'shadow ' : ''}sym ${s.symIdx} kind ${s.kind} region
                  ${s.region} access ${s.access} · off ${s.offset} size
                  ${s.size}B${stale ? ' · STALE epoch' : ''}
                </span>
                <button
                  class="chip-btn"
                  title="read the resolved symbol's current value"
                  @click=${() => void this.onDbgRead()}
                >
                  read
                </button>
                ${
                  !this.dbgSymShadow
                    ? html`<input
                          class="fbd-in"
                          placeholder="hex (e.g. 07000000)"
                          .value=${this.dbgWriteHex}
                          @input=${(e: Event) =>
                            (this.dbgWriteHex = (e.target as HTMLInputElement).value)}
                        />
                        ${this.codecPicker()}
                        <input
                          class="fbd-in"
                          placeholder=${this.dbgCodec ? `${this.dbgCodec} value` : 'typed value'}
                          .value=${this.dbgTypedVal}
                          @input=${(e: Event) => {
                            this.dbgTypedVal = (e.target as HTMLInputElement).value;
                            this.dbgTypedDirty = true;
                          }}
                        />
                        <button
                          class="chip-btn"
                          title="write the entered value (hex or typed) to the resolved symbol"
                          @click=${() => void this.onDbgWrite()}
                        >
                          write
                        </button>
                        <input
                          class="fbd-in plc-brk-task"
                          title="optional bit mask (hex, same byte count)"
                          placeholder="mask"
                          .value=${this.dbgMaskHex}
                          @input=${(e: Event) =>
                            (this.dbgMaskHex = (e.target as HTMLInputElement).value)}
                        />
                        <button
                          class="chip-btn plc-force-btn"
                          title="force the symbol to the entered value until force-clear (or the chosen expiry)"
                          @click=${() => void this.onDbgForce()}
                        >
                          force
                        </button>
                        <select
                          class="fbd-in"
                          .value=${this.dbgForceTtl}
                          title="force expiry — the runtime keeps forces until cleared, so the IDE auto-clears them client-side (only while this page is open)"
                          @change=${(e: Event) =>
                            (this.dbgForceTtl = (e.target as HTMLSelectElement).value)}
                        >
                          <option value="0">until cleared</option>
                          <option value="1">1 min</option>
                          <option value="5">5 min</option>
                          <option value="15">15 min</option>
                          <option value="60">1 h</option>
                        </select>`
                    : html`<span class="plc-dim">shadow blob is read-only</span>`
                }
                <button
                  class="chip-btn"
                  title="stage as a flight-recorder channel"
                  @click=${() => this.onTraceChAdd()}
                >
                  + rec
                </button>
                <button
                  class="chip-btn"
                  title="stage as a watch item"
                  @click=${() => this.onWatchChAdd()}
                >
                  + watch
                </button>`
            : nothing
        }
      </div>
      ${this.dbgHex ? html`<code class="plc-dbg-hex">${this.dbgHex}</code>` : nothing}
      ${this.dbgRawVal ? html`<code class="plc-dbg-hex">${this.dbgRawVal}</code>` : nothing}
      ${
        this.forces && this.forces.length > 0
          ? html`<div class="plc-forces">
              ${this.forces.map((f) => {
                const exp = this.forceExpiry.get(f.handle);
                return html`<span
                  class="plc-force-tag"
                  title=${exp !== undefined ? `auto-clears at ${new Date(exp).toLocaleTimeString()} (client-side expiry)` : 'persists until force-clear'}
                >
                  off ${f.offset} =
                  ${[...f.bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}
                  ${
                    f.mask && f.mask.some((m) => m !== 0xff)
                      ? html` & ${[...f.mask].map((m) => m.toString(16).padStart(2, '0')).join('')}`
                      : nothing
                  }
                  ${
                    exp !== undefined
                      ? html`<span class="plc-dim"
                          >· exp ${new Date(exp).toLocaleTimeString()}</span
                        >`
                      : nothing
                  }
                  <button
                    class="chip-btn"
                    title="clear this force"
                    @click=${() => {
                      this.forceExpiry.delete(f.handle);
                      void this.ctlOp('force clear', () => this.ctl.dbgForceClear(f.handle));
                    }}
                  >
                    ×
                  </button>
                </span>`;
              })}
              <button
                class="chip-btn"
                title="clear all active forces"
                @click=${() => {
                  this.forceExpiry.clear();
                  void this.ctlOp('force clear', () => this.ctl.dbgForceClear());
                }}
              >
                clear all
              </button>
            </div>`
          : nothing
      }
      ${
        s && [1, 2, 4, 8].includes(s.size)
          ? html`<div class="plc-ops">
              <select
                class="fbd-in"
                .value=${this.brkKind}
                @change=${(e: Event) => (this.brkKind = (e.target as HTMLSelectElement).value)}
              >
                <option value="0">break task</option>
                <option value="1">capture on</option>
              </select>
              <input
                class="fbd-in plc-brk-task"
                .value=${this.brkTask}
                @input=${(e: Event) => (this.brkTask = (e.target as HTMLInputElement).value)}
              />
              <span class="plc-dim">when ${this.dbgSymName || 'sym'}</span>
              <select
                class="fbd-in"
                .value=${this.brkCmp}
                @change=${(e: Event) => (this.brkCmp = (e.target as HTMLSelectElement).value)}
              >
                ${DBG_CMP.map((c, i) => html`<option value=${i}>${c}</option>`)}
              </select>
              <input
                class="fbd-in"
                placeholder="value"
                .value=${this.brkVal}
                @input=${(e: Event) => (this.brkVal = (e.target as HTMLInputElement).value)}
              />
              <button
                class="chip-btn"
                title="arm a breakpoint or capture trigger on the resolved symbol"
                @click=${() => void this.onDbgBreak()}
              >
                arm
              </button>
              <input
                class="fbd-in"
                placeholder="or expr: counter % 50 == 0 && flag"
                .value=${this.brkExpr}
                @input=${(e: Event) => (this.brkExpr = (e.target as HTMLInputElement).value)}
              />
              <button
                class="chip-btn"
                title="arm expression trigger (paths resolve at arm time)"
                @click=${() => void this.onDbgBreakExpr()}
              >
                arm expr
              </button>
            </div>`
          : nothing
      }
      ${
        this.breaks && this.breaks.length > 0
          ? html`<div class="plc-forces">
              ${this.breaks.map(
                (b) =>
                  html`<span class="plc-force-tag">
                    h${b.handle} ${b.kind ? 'cap' : 'brk'} ${b.stale ? 'stale ' : ''}task
                    ${b.taskIdx}
                    ${
                      b.cmp === 0xff
                        ? html`expr ${b.src ? html`<code>${b.src}</code>` : ''}`
                        : html`blob[${b.offset}..${b.len}] ${DBG_CMP[b.cmp] ?? b.cmp} ${b.value}`
                    }
                    · hits ${b.hits}
                    <button
                      class="chip-btn"
                      title="clear this breakpoint or capture"
                      @click=${() =>
                        this.ctlOp('break clear', () => this.ctl.dbgBreakClear(b.handle))}
                    >
                      ×
                    </button>
                  </span>`,
              )}
              <button
                class="chip-btn"
                title="clear all breakpoints and captures"
                @click=${() => this.ctlOp('break clear', () => this.ctl.dbgBreakClear())}
              >
                clear all
              </button>
            </div>`
          : nothing
      }
      ${
        this.traceChs.length > 0
          ? html`<div class="plc-forces">
              <span class="plc-dim">record:</span>
              ${this.traceChs.map(
                (c, i) =>
                  html`<span class="plc-force-tag">
                    ${c.name} ${c.off}:${c.len}
                    <button
                      class="chip-btn"
                      title="remove this channel from the record list"
                      @click=${() => {
                        this.traceChs.splice(i, 1);
                        this.requestUpdate();
                      }}
                    >
                      ×
                    </button>
                  </span>`,
              )}
              <button
                class="chip-btn"
                title="arm the flight recorder for the staged channels"
                @click=${() => void this.onTraceArm()}
              >
                record
              </button>
              <label class="plc-dim">
                <input
                  type="checkbox"
                  .checked=${this.traceNoFreeze}
                  @change=${(e: Event) =>
                    (this.traceNoFreeze = (e.target as HTMLInputElement).checked)}
                />
                don't freeze on trigger
              </label>
            </div>`
          : nothing
      }
      ${
        this.trace && this.trace.channels > 0
          ? html`<div class="plc-forces">
              <span class="plc-force-tag">
                rec ${this.trace.written} frames · ${this.trace.avail} in ring ·
                ${this.trace.frameLen}B/frame ${this.trace.frozen ? ' · FROZEN' : nothing}
              </span>
              <button
                class="chip-btn"
                title="read recorded frames from the trace ring"
                @click=${() => void this.onTraceRead()}
              >
                read
              </button>
              <button
                class="chip-btn"
                title="stop recording and clear the trace ring"
                @click=${() => this.ctlOp('trace clear', () => this.ctl.dbgTraceClear())}
              >
                stop
              </button>
            </div>`
          : nothing
      }
      ${
        this.watchChs.length > 0
          ? html`<div class="plc-forces">
              <span class="plc-dim">watch items:</span>
              ${this.watchChs.map(
                (c, i) =>
                  html`<span class="plc-force-tag">
                    ${c.name} ${c.off}:${c.len}
                    <button
                      class="chip-btn"
                      title="remove this item from the watch list"
                      @click=${() => {
                        this.watchChs.splice(i, 1);
                        this.requestUpdate();
                      }}
                    >
                      ×
                    </button>
                  </span>`,
              )}
              <button
                class="chip-btn"
                title="register the staged items as a watch group on the target"
                @click=${() => void this.onWatchAdd()}
              >
                add watch
              </button>
            </div>`
          : nothing
      }
      ${
        this.watches && this.watches.length > 0
          ? html`<div class="plc-forces">
              ${this.watches.map(
                (wt) =>
                  html`<span class="plc-force-tag">
                    watch h${wt.handle} ${wt.items}×${wt.totalLen}B
                    ${wt.rateHz ? ` · ${wt.rateHz}Hz` : ''} ${wt.stale ? ' · STALE' : ''}
                    ${this.watchVals.get(wt.handle)?.map((v) => html` =${v}`)}
                    <button
                      class="chip-btn"
                      title="one-shot read"
                      @click=${() => void this.onWatchGet(wt.handle)}
                    >
                      get
                    </button>
                    <button
                      class="chip-btn"
                      title=${wt.rateHz ? 'stop streaming' : 'stream at 10 Hz'}
                      @click=${() =>
                        this.ctlOp('watch stream', () =>
                          this.ctl.dbgWatchStream(wt.handle, wt.rateHz ? 0 : 10),
                        )}
                    >
                      ${wt.rateHz ? 'stop' : 'stream'}
                    </button>
                    <button
                      class="chip-btn"
                      title="remove this watch group"
                      @click=${() => this.ctlOp('watch rm', () => this.ctl.dbgWatchRemove(wt.handle))}
                    >
                      ×
                    </button>
                  </span>`,
              )}
            </div>`
          : nothing
      }
      ${this.traceChart()}
      ${
        this.traceLines
          ? html`<details class="plc-trace-raw">
              <summary class="plc-dim">raw frames</summary>
              <code class="plc-dbg-hex">${this.traceLines.map((l) => html`${l}<br />`)}</code>
            </details>`
          : nothing
      }
      <div class="plc-forces">
        <button
          class="chip-btn"
          title="what the last swap's migrate rules did"
          @click=${() => void this.onStateDiff()}
        >
          state diff
        </button>
        ${
          this.stateDiff
            ? html`<span class="plc-dim">
                ${this.stateDiff.sameLayout ? 'same-layout' : 'migrated'} ·
                ${this.stateDiff.rules.length} rules</span
              >`
            : nothing
        }
      </div>
      ${
        this.stateDiff
          ? html`<div class="plc-forces">
              ${this.stateDiff.rules.map(
                (r) =>
                  html`<span class="plc-force-tag">
                    ${DBG_DIFF_KIND[r.kind] ?? r.kind} ${r.oldName || '-'}[${r.oldOff}:${r.oldLen}]
                    → ${r.newName || '-'}[${r.newOff}:${r.newLen}]
                    ${r.sev === 1 ? ' · degraded' : nothing} ${r.sev === 2 ? ' · deny' : nothing}
                  </span>`,
              )}
            </div>`
          : nothing
      }
    `;
  }

  private async onStateDiff(): Promise<void> {
    try {
      this.stateDiff = await this.ctl.dbgStateDiff();
      this.ctlErr = '';
    } catch (e) {
      this.stateDiff = undefined;
      this.ctlErr = `state diff: ${e instanceof CtlError ? e.message : e}`;
    }
    this.requestUpdate();
  }

  private async onDbgResolve(): Promise<void> {
    const name = this.dbgSymName.trim();
    try {
      this.dbgSym = await this.ctl.dbgResolve(name);
      this.dbgSymShadow = name.startsWith('SHADOW.');
      this.dbgHex = undefined;
      this.dbgRawVal = '';
      this.dbgTypedVal = '';
      this.dbgTypedDirty = false;
      this.dbgCodec = this.dbgSym ? codecForSym(this.dbgSym).label : '';
      this.ctlErr = '';
    } catch (e) {
      /* multi-program packages qualify every var PROGRAM.var — probe
         the project's programs and adopt the hit, so the user learns
         the qualified spelling instead of just failing with 410 */
      const progs = this.project.fbd.pous.filter((p) => p.kind === 'program').map((p) => p.name);
      let hit: string | undefined;
      if (
        !name.startsWith('SHADOW.') &&
        progs.length > 1 &&
        !progs.some((pn) => name.startsWith(`${pn}.`))
      ) {
        for (const pn of progs) {
          try {
            this.dbgSym = await this.ctl.dbgResolve(`${pn}.${name}`);
            hit = `${pn}.${name}`;
            break;
          } catch {
            /* next program */
          }
        }
      }
      if (hit) {
        this.dbgSymName = hit;
        this.dbgSymShadow = false;
        this.dbgHex = undefined;
        this.dbgRawVal = '';
        this.dbgTypedVal = '';
        this.dbgTypedDirty = false;
        this.dbgCodec = this.dbgSym ? codecForSym(this.dbgSym).label : '';
        this.ctlErr = '';
        this.flash(`resolved as ${hit} — multi-program packages qualify PROGRAM.var`);
      } else {
        this.dbgSym = undefined;
        this.dbgSymShadow = false;
        this.ctlErr = `symbol lookup: ${e instanceof CtlError ? e.message : e}`;
      }
    }
    this.requestUpdate();
  }

  private async onDbgRead(): Promise<void> {
    const s = this.dbgSym;
    if (!s) return;
    try {
      const b = await this.ctl.dbgRead(s.offset, Math.min(s.size, 256), this.dbgSymShadow ? 1 : 0);
      this.dbgHex = [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');
      const c = codecForSym(s, this.dbgCodec);
      this.dbgRawVal = `${c.label}: ${safeDecode(c, b.slice(0, c.size))}`;
      this.dbgTypedVal = safeDecode(c, b.slice(0, c.size));
      this.dbgTypedDirty = false;
      this.ctlErr = '';
    } catch (e) {
      this.ctlErr = `read failed: ${e instanceof CtlError ? e.message : e}`;
    }
    this.requestUpdate();
  }

  /** codec picker for the resolved symbol — switches interpretation of
      the typed value field; size-constrained by the symbol. */
  private codecPicker(): TemplateResult | typeof nothing {
    const s = this.dbgSym;
    if (!s) return nothing;
    const opts = codecsForSize(s.size);
    if (opts.length <= 1) return nothing;
    return html`<select
      class="fbd-in"
      title="value interpretation"
      .value=${this.dbgCodec}
      @change=${(e: Event) => {
        this.dbgCodec = (e.target as HTMLSelectElement).value;
        if (this.dbgRawVal) {
          /* re-decode last read under the new codec */
          const bytes = this.dbgHexBytesFromDisplay();
          if (bytes) {
            const c = codecForSym(s, this.dbgCodec);
            this.dbgRawVal = `${c.label}: ${safeDecode(c, bytes.slice(0, c.size))}`;
            this.dbgTypedVal = safeDecode(c, bytes.slice(0, c.size));
          }
        }
        this.requestUpdate();
      }}
    >
      ${opts.map((o) => html`<option value=${o.label}>${o.label}</option>`)}
    </select>`;
  }

  /** re-parse the displayed hex blob (used when switching codecs). */
  private dbgHexBytesFromDisplay(): Uint8Array | undefined {
    const clean = (this.dbgHex ?? '').replace(/\s+/g, '');
    if (!/^[0-9a-f]+$/i.test(clean) || clean.length % 2) return undefined;
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)!;
    return out;
  }

  /** value bytes for write/force: typed field wins when non-empty and
      decodable, else fall back to the raw hex field. */
  private dbgWriteBytes(s: DbgSym): Uint8Array | undefined {
    const t = this.dbgTypedDirty ? this.dbgTypedVal.trim() : '';
    if (t) {
      const c = codecForSym(s, this.dbgCodec);
      try {
        const b = c.encode(t);
        if (b.length === s.size) return b;
        this.ctlErr = `the ${c.label} format writes ${b.length} B but the symbol is ${s.size} B — pick a matching format`;
        this.requestUpdate();
        return undefined;
      } catch (e) {
        this.ctlErr = e instanceof Error ? e.message : String(e);
        this.requestUpdate();
        return undefined;
      }
    }
    return this.dbgHexBytes();
  }

  private dbgHexBytes(): Uint8Array | undefined {
    const hex = this.dbgWriteHex.replace(/\s+/g, '');
    if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2) {
      this.ctlErr = 'enter the value as hexadecimal bytes (e.g. 01 FF 2A)';
      this.requestUpdate();
      return undefined;
    }
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return bytes;
  }

  private async onDbgWrite(): Promise<void> {
    const s = this.dbgSym;
    const bytes = s && this.dbgWriteBytes(s);
    if (!s || !bytes) return;
    await this.ctlOp('dbg write', async () => {
      await this.ctl.dbgWrite(s.offset, bytes);
      await this.onDbgRead();
    });
  }

  private async onDbgForce(): Promise<void> {
    const s = this.dbgSym;
    const bytes = s && this.dbgWriteBytes(s);
    if (!s || !bytes) return;
    const mh = this.dbgMaskHex.trim();
    let mask: Uint8Array | undefined;
    if (mh) {
      if (mh.length !== bytes.length * 2 || !/^[0-9a-fA-F]+$/.test(mh)) {
        this.ctlErr = 'the force mask must be hexadecimal with the same byte count as the value';
        this.requestUpdate();
        return;
      }
      mask = Uint8Array.from(mh.match(/../g)!.map((x) => parseInt(x, 16)));
    }
    await this.ctlOp('dbg force', async () => {
      const handle = await this.ctl.dbgForce(s.offset, bytes, mask);
      const mins = Number(this.dbgForceTtl);
      if (mins > 0) this.forceExpiry.set(handle, Date.now() + mins * 60_000);
      else this.forceExpiry.delete(handle);
      await this.onDbgRead();
    });
  }

  private async onDbgBreak(): Promise<void> {
    const s = this.dbgSym;
    if (!s) return;
    const taskIdx = parseInt(this.brkTask, 10);
    let value: bigint;
    try {
      value = BigInt(this.brkVal.trim());
    } catch {
      /* not a plain integer — try the typed codec against the resolved
         symbol (encode → LE bytes → bigint compare value) */
      try {
        const b = codecForSym(s, this.dbgCodec).encode(this.brkVal.trim());
        if (b.length > 8) throw new Error('compare value exceeds 8 B');
        let v = 0n;
        for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]!);
        value = v;
      } catch (e2) {
        this.ctlErr = `trigger: ${e2 instanceof Error ? e2.message : e2}`;
        this.requestUpdate();
        return;
      }
    }
    if (isNaN(taskIdx)) {
      this.ctlErr = 'pick the task this trigger applies to (0 = the first task)';
      this.requestUpdate();
      return;
    }
    const kind = Number(this.brkKind);
    await this.ctlOp(kind ? 'dbg capture' : 'dbg break', () =>
      (kind ? this.ctl.dbgCapture : this.ctl.dbgBreak).call(
        this.ctl,
        taskIdx,
        s.offset,
        s.size,
        Number(this.brkCmp),
        value,
      ),
    );
  }

  private async onDbgBreakExpr(): Promise<void> {
    const taskIdx = parseInt(this.brkTask, 10);
    const expr = this.brkExpr.trim();
    if (isNaN(taskIdx)) {
      this.ctlErr = 'pick the task this trigger applies to (0 = the first task)';
      this.requestUpdate();
      return;
    }
    if (!expr) return;
    const kind = Number(this.brkKind);
    await this.ctlOp(kind ? 'dbg capture expr' : 'dbg break expr', () =>
      this.ctl.dbgBreakExpr(taskIdx, expr, kind === 1),
    );
  }

  private onTraceChAdd(): void {
    const s = this.dbgSym;
    if (!s) return;
    if (s.size > 8) {
      this.ctlErr = 'a recorded channel can be at most 8 bytes';
      this.requestUpdate();
      return;
    }
    if (this.traceChs.length >= 8) {
      this.ctlErr = 'at most 8 channels can be recorded at once';
      this.requestUpdate();
      return;
    }
    this.traceChs.push({
      name: this.dbgSymName.trim() || `off${s.offset}`,
      off: s.offset,
      len: s.size,
    });
    this.requestUpdate();
  }

  private onWatchChAdd(): void {
    const s = this.dbgSym;
    if (!s) return;
    if (s.size > 64) {
      this.ctlErr = 'a watched item can be at most 64 bytes';
      this.requestUpdate();
      return;
    }
    if (this.watchChs.length >= 16) {
      this.ctlErr = 'at most 16 items can be watched at once';
      this.requestUpdate();
      return;
    }
    this.watchChs.push({
      name: this.dbgSymName.trim() || `off${s.offset}`,
      off: s.offset,
      len: s.size,
    });
    this.requestUpdate();
  }

  private async onWatchAdd(): Promise<void> {
    const items = this.watchChs;
    await this.ctlOp('watch add', async () => {
      await this.ctl.dbgWatchAdd(items.map((c) => ({ offset: c.off, len: c.len, name: c.name })));
      this.watchChs = [];
    });
  }

  private async onWatchGet(handle: number): Promise<void> {
    await this.ctlOp('watch get', async () => {
      const items = await this.ctl.dbgWatchGet(handle);
      this.watchVals.set(
        handle,
        items.map((b) =>
          b.length ? [...b].map((x) => x.toString(16).padStart(2, '0')).join('') : 'stale',
        ),
      );
      this.requestUpdate();
    });
  }

  private async onTraceArm(): Promise<void> {
    await this.ctlOp('trace arm', () =>
      this.ctl.dbgTraceConf(
        this.traceChs.map((c) => ({ offset: c.off, len: c.len })),
        this.traceNoFreeze,
      ),
    );
  }

  private async onTraceRead(): Promise<void> {
    await this.ctlOp('trace read', async () => {
      const r = await this.ctl.dbgTraceRead(0n, 64);
      this.traceFrames = r.frames;
      this.traceFrameLen = r.frameLen;
      this.traceLines = r.frames.length
        ? r.frames
            .slice(0, 8)
            .map(
              (f) =>
                `#${f.seq} ${[...f.data].map((b) => b.toString(16).padStart(2, '0')).join(' ')}`,
            )
        : ['(ring empty)'];
      this.requestUpdate();
    });
  }

  /** decode one channel's bytes out of a frame (channels are packed
      consecutively, each `len` bytes, in traceChs order). */
  private traceChannelValue(frame: DbgTraceFrame, chIdx: number): number | undefined {
    const ch = this.traceChs[chIdx];
    if (!ch) return undefined;
    /* channels are laid out in traceChs order within frame.data */
    let off = 0;
    for (let i = 0; i < chIdx; i++) off += this.traceChs[i]!.len;
    const bytes = frame.data.slice(off, off + ch.len);
    if (bytes.length < ch.len) return undefined;
    const c = defaultCodec(ch.len);
    const s = safeDecode(c, bytes);
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;
  }

  /** waveform chart: one polyline per recorded channel. */
  private traceChart(): TemplateResult | typeof nothing {
    const frames = this.traceFrames;
    if (!frames?.length || !this.traceChs.length) return nothing;
    const w = 560,
      h = 120,
      pad = 4;
    const nCh = Math.min(this.traceChs.length, 8);
    const laneH = (h - pad * 2) / nCh;
    return html`<svg class="plc-trace" width=${w} height=${h}>
      ${Array.from({ length: nCh }, (_, ch) => {
        const vals = frames
          .map((f) => this.traceChannelValue(f, ch))
          .filter((v): v is number => v !== undefined);
        if (vals.length < 2) return nothing;
        let lo = Infinity,
          hi = -Infinity;
        for (const v of vals) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        if (lo === hi) {
          lo -= 1;
          hi += 1;
        }
        const y0 = pad + ch * laneH;
        const pts = vals
          .map((v, i) => {
            const x = pad + (i / (vals.length - 1)) * (w - pad * 2);
            const y = y0 + laneH - 2 - ((v - lo) / (hi - lo)) * (laneH - 4);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(' ');
        const hue = (ch * 67) % 360;
        return html`<g>
          <text x=${pad + 2} y=${y0 + 10} class="plc-trace-lbl" fill="hsl(${hue},70%,65%)"
            >${this.traceChs[ch]!.name}</text
          >
          <polyline points=${pts} fill="none" stroke="hsl(${hue},70%,60%)" stroke-width="1" />
        </g>`;
      })}
    </svg>`;
  }

  private retainCard(r: RetainStatus): TemplateResult {
    return html`
      <h4>
        retain store
        <span class="plc-dim">
          ${r.attached ? (r.dirty ? 'dirty' : 'clean') : 'detached'} · ${r.len}B · gen
          ${r.generation}
        </span>
      </h4>
      <div class="plc-ops">
        <button
          class="chip-btn"
          title="flush dirty retain bytes to the retain store now"
          @click=${() => this.ctlOp('retain flush', () => this.ctl.retainFlush())}
        >
          flush
        </button>
        <button
          class="chip-btn"
          title="clear the retain store"
          @click=${() => this.ctlOp('retain clear', () => this.ctl.retainClear())}
        >
          clear
        </button>
        <button
          class="chip-btn"
          title="download the raw retain region as a .bin file"
          @click=${() => void this.onRetainDump()}
        >
          dump…
        </button>
        <span class="plc-dim">
          ${r.flushes} flushes · ${r.restores} restores · ${r.losses} losses
        </span>
      </div>
    `;
  }

  /** download the raw retain region as a .bin file. */
  private async onRetainDump(): Promise<void> {
    try {
      const bytes = await this.ctl.retainDump();
      const url = URL.createObjectURL(
        new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = `${this.prog?.name ?? 'retain'}-dump.bin`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      this.ctlErr = e instanceof Error ? e.message : String(e);
    }
  }

  // ---- object dictionary ----------------------------------------------

  private odCard(): TemplateResult {
    const entries = this.odEntries ?? [];
    const vals = this.odVals ?? {};
    return html`
      <h4>
        object dictionary
        <span class="plc-dim">${entries.length ? `${entries.length} objects` : ''}</span>
      </h4>
      <div class="plc-ops">
        <button
          class="chip-btn"
          title="load the object dictionary entries from the target"
          @click=${() => void this.onOdList()}
        >
          list
        </button>
        <button
          class="chip-btn"
          title="read every object dictionary entry"
          ?disabled=${!entries.length}
          @click=${() => void this.onOdRefreshAll()}
        >
          read all
        </button>
      </div>
      ${
        entries.length
          ? html`<table class="plc-table">
              <thead>
                <tr>
                  <th>index</th>
                  <th>sub</th>
                  <th>name</th>
                  <th>access</th>
                  <th>value</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${entries.map((e) => {
                  const key = `${e.index}.${e.sub}`;
                  const acc = ['ro', 'rw', 'wo'][e.access] ?? '?';
                  const odTy = this.odTypes?.[key];
                  return html`<tr>
                    <td class="plc-dim">0x${e.index.toString(16).padStart(4, '0')}</td>
                    <td>${e.sub}</td>
                    <td>${e.name}</td>
                    <td>${acc}</td>
                    <td>
                      ${vals[key] !== undefined ? html`<code>${vals[key]}</code>` : '—'}
                      ${odTy !== undefined ? html`<span class="plc-dim"> ${odTypeName(odTy)}</span>` : nothing}
                      ${
                        e.access !== 0
                          ? html`<input
                              class="fbd-in plc-force-in"
                              placeholder=${odTy !== undefined ? odTypeName(odTy) : 'hex'}
                              title=${odTy !== undefined ? `write as ${odTypeName(odTy)}` : 'write as hex'}
                              .value=${this.odWriteHex[key] ?? ''}
                              @input=${(ev: Event) =>
                                (this.odWriteHex[key] = (ev.target as HTMLInputElement).value)}
                            />`
                          : nothing
                      }
                    </td>
                    <td>
                      <button
                        class="chip-btn"
                        title="read this object dictionary entry"
                        @click=${() => void this.onOdRead(e)}
                      >
                        read
                      </button>
                      ${
                        e.access !== 0
                          ? html`<button
                              class="chip-btn"
                              title="write the entered value to this object dictionary entry"
                              @click=${() => void this.onOdWrite(e)}
                            >
                              write
                            </button>`
                          : nothing
                      }
                    </td>
                  </tr>`;
                })}
              </tbody>
            </table>`
          : html`<p class="plc-dim">No objects loaded — press list.</p>`
      }
    `;
  }

  private async onOdList(): Promise<void> {
    try {
      this.odEntries = await this.ctl.odList();
      this.odVals = {};
      this.ctlErr = '';
    } catch (e) {
      this.ctlErr = `object dictionary: ${e instanceof Error ? e.message : e}`;
    }
    this.requestUpdate();
  }

  private async onOdRead(e: OdEntry): Promise<void> {
    try {
      const v = await this.ctl.odRead(e.index, e.sub);
      this.odVals = { ...(this.odVals ?? {}), [`${e.index}.${e.sub}`]: odDecode(v) };
      this.odRaw = { ...(this.odRaw ?? {}), [`${e.index}.${e.sub}`]: v.data };
      this.odTypes = { ...(this.odTypes ?? {}), [`${e.index}.${e.sub}`]: v.type };
      this.ctlErr = '';
    } catch (err) {
      this.ctlErr = `object dictionary read: ${err instanceof Error ? err.message : err}`;
    }
    this.requestUpdate();
  }

  private async onOdRefreshAll(): Promise<void> {
    const entries = this.odEntries ?? [];
    const vals: Record<string, string> = {};
    const raws: Record<string, Uint8Array> = {};
    const types: Record<string, number> = {};
    for (const e of entries) {
      if (e.access === 2) continue; // write-only has nothing to read
      try {
        const v = await this.ctl.odRead(e.index, e.sub);
        vals[`${e.index}.${e.sub}`] = odDecode(v);
        raws[`${e.index}.${e.sub}`] = v.data;
        types[`${e.index}.${e.sub}`] = v.type;
      } catch {
        /* per-row read failure leaves the cell blank */
      }
    }
    this.odVals = vals;
    this.odRaw = raws;
    this.odTypes = types;
    this.requestUpdate();
  }

  private async onOdWrite(e: OdEntry): Promise<void> {
    const key = `${e.index}.${e.sub}`;
    const text = (this.odWriteHex[key] ?? '').trim();
    if (!text) {
      this.ctlErr = 'object dictionary: enter a value first';
      return;
    }
    /* declared OD_T_* type wins (learned on read); write-only objects
       fall back to the length-codec/hex path */
    let bytes: Uint8Array;
    const raw = this.odRaw?.[key];
    const declaredLen = e.len || raw?.length || 0;
    const odType = this.odTypes?.[key];
    const codec = declaredLen > 0 ? defaultCodec(declaredLen) : undefined;
    try {
      if (odType !== undefined) bytes = odEncode(odType, text);
      else {
        const looksNumeric =
          /^-?[\d.]+\s*(ms|s|m|us|ns)?$/i.test(text) || /^(true|false|on|off)$/i.test(text);
        if (codec && looksNumeric) bytes = codec.encode(text);
        else bytes = parseHex(text);
      }
    } catch (err) {
      this.ctlErr = `object dictionary write: ${err instanceof Error ? err.message : err}`;
      return;
    }
    /* length check applies to fixed-width types only — for STR/BYTES
       the listed len is the *current* value size, not a capacity */
    const fixedWidth = odType === undefined || odType <= 4;
    if (fixedWidth && declaredLen && bytes.length !== declaredLen) {
      this.ctlErr = `object dictionary: value is ${bytes.length} B but the object declares ${declaredLen} B`;
      return;
    }
    try {
      const ok = await this.ctl.odWrite(e.index, e.sub, bytes);
      this.ctlErr = ok
        ? ''
        : `object dictionary write refused (0x${e.index.toString(16)}/sub${e.sub})`;
      delete this.odWriteHex[key];
      await this.onOdRead(e);
    } catch (err) {
      this.ctlErr = `object dictionary write: ${err instanceof Error ? err.message : err}`;
    }
    this.requestUpdate();
  }

  // ---- io map ---------------------------------------------------------

  /** process-image layout — the package's DEPLOY_MAP section in
      bridge format: `image in=N out=M`, `in|out off= size= key=
      [pdo=] [type=] [safe=]`, `bind <at> <key>`, `safety <key>`,
      `hash <sha>`. */
  /** parse the current draft into editable channel/binding rows. */
  private openMapRows(): void {
    const draft = this.mapEdit ?? this.genMap?.text ?? this.project.deployMap ?? '';
    const m = parseDeployMap(draft);
    this.mapRows = {
      inSize: m.inSize,
      outSize: m.outSize,
      channels: m.channels.map((c) => ({ ...c })),
      bindings: m.bindings.map((b) => ({ ...b })),
    };
    this.requestUpdate();
  }

  private mapRow(k: string, v: string): void {
    const r = this.mapRows;
    if (!r) return;
    if (k === 'inSize' || k === 'outSize') {
      const n = Number(v);
      r[k] = Number.isFinite(n) && n >= 0 ? n : undefined;
      return;
    }
    /* channel field: idx:key */
    const m = /^(\d+):([\w]+)$/.exec(k);
    if (!m) return;
    const c = r.channels[Number(m[1])];
    if (!c) return;
    const f = m[2]!;
    if (f === 'dir') {
      if (v === 'in' || v === 'out') c.dir = v;
      return;
    }
    if (f === 'off' || f === 'size') {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) (c as unknown as Record<string, number>)[f] = Math.floor(n);
      return;
    }
    if (f === 'pdo' || f === 'type' || f === 'safe' || f === 'key') {
      if (v) (c as unknown as Record<string, string>)[f] = v;
      else delete (c as unknown as Record<string, string>)[f];
      if (f === 'key' && !c.pdo) c.key = v;
      if (f === 'pdo' && v) {
        delete (c as unknown as Record<string, string>).key;
        c.key = v;
      }
    }
    this.requestUpdate();
  }

  private mapBindRow(i: number, k: 'at' | 'key', v: string): void {
    const b = this.mapRows?.bindings[i];
    if (b) {
      b[k] = v;
      this.requestUpdate();
    }
  }

  private addMapChannel(): void {
    this.mapRows?.channels.push({ dir: 'in', off: 0, size: 1, key: 'ch0' });
    this.requestUpdate();
  }

  private addMapBind(): void {
    this.mapRows?.bindings.push({ at: '%IX0.0', key: 'ch0' });
    this.requestUpdate();
  }

  private delMapRow(kind: 'chan' | 'bind', i: number): void {
    if (kind === 'chan') this.mapRows?.channels.splice(i, 1);
    else this.mapRows?.bindings.splice(i, 1);
    this.requestUpdate();
  }

  /** serialize rows back into the editable map text. */
  private applyMapRows(): void {
    const r = this.mapRows;
    if (!r) return;
    this.mapEdit = serializeDeployMap({
      inSize: r.inSize,
      outSize: r.outSize,
      channels: r.channels,
      bindings: r.bindings,
      safety: [],
    });
    this.mapRows = undefined;
    this.mapViolations = validateDeployMapText(this.mapEdit, this.busEndpoints());
    this.requestUpdate();
  }

  /** editable channel/binding grid — the graphical deploy-map editor. */
  private mapRowsEditor(): TemplateResult {
    const r = this.mapRows!;
    const epKeys = [...new Set((this.busEndpoints() ?? []).map((e) => e.key))];
    const cell = (i: number, k: string, v: string | number | undefined, w = 6) =>
      html` <input
        class="plc-mapcell"
        style="width:${w}ch"
        .value=${v ?? ''}
        @change=${(e: Event) => this.mapRow(`${i}:${k}`, (e.target as HTMLInputElement).value)}
      />`;
    return html` <div class="plc-mapgrid">
      <div class="plc-mapgrid-row">
        <label
          >image in
          <input
            class="plc-mapcell"
            type="number"
            .value=${r.inSize ?? ''}
            @change=${(e: Event) => this.mapRow('inSize', (e.target as HTMLInputElement).value)}
        /></label>
        <label
          >out
          <input
            class="plc-mapcell"
            type="number"
            .value=${r.outSize ?? ''}
            @change=${(e: Event) => this.mapRow('outSize', (e.target as HTMLInputElement).value)}
        /></label>
        <button
          class="chip-btn"
          title="add an image channel row"
          @click=${() => this.addMapChannel()}
        >
          + channel
        </button>
        <button
          class="chip-btn"
          title="add an at→key binding row"
          @click=${() => this.addMapBind()}
        >
          + bind
        </button>
        <button
          class="chip-btn primary"
          title="serialize the grid back into the map text and re-validate"
          @click=${() => this.applyMapRows()}
        >
          apply to text
        </button>
        <button
          class="chip-btn"
          title="discard grid edits"
          @click=${() => {
            this.mapRows = undefined;
            this.requestUpdate();
          }}
        >
          cancel
        </button>
      </div>
      <table class="plc-table plc-mapgrid-tbl">
        <thead>
          <tr>
            <th>dir</th>
            <th>off</th>
            <th>size</th>
            <th>key/pdo</th>
            <th>type</th>
            <th>safe</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${r.channels.map(
            (c, i) =>
              html` <tr>
                <td>
                  <select
                    class="plc-mapcell"
                    .value=${c.dir}
                    @change=${(e: Event) => this.mapRow(`${i}:dir`, (e.target as HTMLSelectElement).value)}
                  >
                    <option value="in">in</option>
                    <option value="out">out</option>
                  </select>
                </td>
                <td>${cell(i, 'off', c.off)}</td>
                <td>${cell(i, 'size', c.size)}</td>
                <td>
                  <input
                    class="plc-mapcell"
                    style="width:14ch"
                    list="plc-pdo-ep"
                    placeholder=${c.pdo ? 'pdo endpoint' : 'file key'}
                    .value=${c.pdo ?? c.key}
                    @change=${(e: Event) => this.mapRow(`${i}:${c.pdo ? 'pdo' : 'key'}`, (e.target as HTMLInputElement).value)}
                  />
                </td>
                <td>${cell(i, 'type', c.type, 8)}</td>
                <td>${cell(i, 'safe', c.safe, 8)}</td>
                <td>
                  <button
                    class="chip-btn"
                    title="delete this channel row"
                    @click=${() => this.delMapRow('chan', i)}
                  >
                    ✕
                  </button>
                </td>
              </tr>`,
          )}
        </tbody>
      </table>
      ${
        r.bindings.length
          ? html` <table class="plc-table plc-mapgrid-tbl">
              <thead>
                <tr>
                  <th>bind at</th>
                  <th>→ key</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${r.bindings.map(
                  (b, i) =>
                    html` <tr>
                      <td>
                        <input
                          class="plc-mapcell"
                          style="width:12ch"
                          .value=${b.at}
                          @change=${(e: Event) => this.mapBindRow(i, 'at', (e.target as HTMLInputElement).value)}
                        />
                      </td>
                      <td>
                        <input
                          class="plc-mapcell"
                          style="width:16ch"
                          .value=${b.key}
                          @change=${(e: Event) => this.mapBindRow(i, 'key', (e.target as HTMLInputElement).value)}
                        />
                      </td>
                      <td>
                        <button
                          class="chip-btn"
                          title="delete this binding row"
                          @click=${() => this.delMapRow('bind', i)}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>`,
                )}
              </tbody>
            </table>`
          : nothing
      }
      ${
        epKeys.length
          ? html`<datalist id="plc-pdo-ep">
              ${epKeys.map((k) => html`<option value=${k}></option>`)}
            </datalist>`
          : nothing
      }
    </div>`;
  }

  /** parsed .bus PDO catalog — undefined until a scan/pump publishes
      artifacts (or the backend is unreachable). */
  private busEndpoints() {
    const t = this.busData?.bus;
    return t ? parseBusCatalog(t) : undefined;
  }

  /** true when the channel's pdo endpoint exists in the discovered
      catalog (unknown until /bus answers — then only real misses warn). */
  private pdoOnBus(c: DeployMapChannel, bus?: ReturnType<typeof parseBusCatalog>): boolean {
    if (!c.pdo || !bus?.length) return true;
    return bus.some((e) => e.key === c.pdo && e.tx === (c.dir === 'in'));
  }

  private ioMapCard(): TemplateResult {
    const m = this.ioMap ?? parseDeployMap('');
    const chans = m.channels;
    const overlaps = deployMapOverlaps(chans);
    const overlapIdx = new Set(overlaps);
    const bus = this.busEndpoints();
    const pdoMiss = (i: number) => !this.pdoOnBus(chans[i]!, bus);
    const dirRows = (dir: 'in' | 'out') =>
      chans
        .map((c, i) => ({ c, i }))
        .filter(({ c }) => c.dir === dir)
        .sort((a, b) => a.c.off - b.c.off || a.c.size - b.c.size);
    const chanRow = (dir: 'in' | 'out') => (e: { c: DeployMapChannel; i: number }) => {
      const c = e.c;
      const warn = overlapIdx.has(e.i) || pdoMiss(e.i);
      return html`<tr class=${warn ? 'plc-row-warn' : nothing}>
        <td>%${dir === 'in' ? 'I' : 'Q'}</td>
        <td>${c.off}</td>
        <td>${c.size}</td>
        <td>${c.key}</td>
        <td>${c.pdo ?? ''}${c.pdo && pdoMiss(e.i) ? ' ⚠' : nothing}</td>
        <td>${c.type ?? ''}</td>
        <td>${c.safe ?? ''}${m.safety.includes(c.key) ? ' 🔒' : ''}</td>
      </tr>`;
    };
    /* authoring state: saved override, generated draft, live edit */
    const saved = this.project.deployMap;
    const draft = this.mapEdit ?? this.genMap?.text ?? saved ?? '';
    const bindingsEx = projectIoBindingsEx(this.project);
    const atColl = atCollisions(this.project.fbd);
    const epColl = endpointCollisions(this.project.fbd);
    const stBinds = stIoBindings(this.project.stSources);
    return html`
      <h4>
        i/o map
        <span class="plc-dim">which process-image bytes go to which transport channel</span>
        <span class="plc-dim">${chans.length ? ` · ${chans.length} channels` : ''}</span>
        ${overlaps.length ? html`<span class="plc-warn"> ⚠ ${overlaps.length} overlap${overlaps.length > 1 ? 's' : ''}</span>` : nothing}
        ${chans.some((_, i) => pdoMiss(i)) ? html`<span class="plc-warn"> ⚠ pdo not on bus</span>` : nothing}
        ${saved ? html`<span class="plc-dim"> · saved for deploy</span>` : nothing}
        ${bus?.length ? html`<span class="plc-dim"> · bus ${bus.length} endpoints</span>` : nothing}
      </h4>
      <div class="plc-ops">
        <button
          class="chip-btn"
          title="load the running package's deploy map"
          @click=${() => void this.onIoMap()}
        >
          load
        </button>
        <button
          class="chip-btn"
          title="draft a deploy map from the project's AT bindings and device endpoints"
          @click=${() => void this.onGenMap()}
        >
          generate
        </button>
        <button
          class="chip-btn"
          title="check the map text against project bindings and the discovered bus"
          ?disabled=${!draft.trim()}
          @click=${() => this.onValidateMap()}
        >
          validate
        </button>
        <button
          class="chip-btn primary"
          title="persist the map — injected as DEPLOY_MAP on build & deploy"
          ?disabled=${!draft.trim()}
          @click=${() => this.onSaveMap()}
        >
          save for deploy
        </button>
        ${
          saved
            ? html`<button
                class="chip-btn"
                title="remove the saved deploy map"
                @click=${() => {
                  this.project.deployMap = undefined;
                  this.mapEdit = undefined;
                  this.genMap = undefined;
                  this.save();
                }}
              >
                clear
              </button>`
            : nothing
        }
      </div>
      ${
        this.genMap?.warnings.length
          ? html`<ul class="plc-od-warn">
              ${this.genMap.warnings.map((w) => html`<li>${w}</li>`)}
            </ul>`
          : nothing
      }
      ${
        this.mapViolations?.length
          ? html`<ul class="plc-od-warn">
              ${this.mapViolations.map((x) => html`<li>[${x.rule}] ${x.detail}</li>`)}
            </ul>`
          : nothing
      }
      ${
        atColl.length || epColl.length
          ? html`<ul class="plc-od-warn">
              ${atColl.map((c) => html`<li>AT ${c.at} claimed by ${c.claimants.join(', ')}</li>`)}
              ${epColl.map((c) => html`<li>PDO ${c.endpoint} claimed by ${c.claimants.join(', ')}</li>`)}
            </ul>`
          : nothing
      }
      <textarea
        class="plc-mapedit"
        rows="10"
        spellcheck="false"
        placeholder="deploy map (bridge format) — generate drafts channels + binds from project AT bindings; pdo= endpoints come from device blocks"
        .value=${draft}
        @input=${(e: Event) => {
          this.mapEdit = (e.target as HTMLTextAreaElement).value;
          this.mapViolations = undefined;
        }}
      ></textarea>
      ${
        this.mapRows
          ? this.mapRowsEditor()
          : html` <button
              class="chip-btn"
              title="open the channel/binding grid editor"
              ?disabled=${!draft.trim()}
              @click=${() => this.openMapRows()}
            >
              edit channels…
            </button>`
      }
      ${
        chans.length
          ? html` <p class="plc-dim">
                image in=${m.inSize ?? '?'}B
                out=${m.outSize ?? '?'}B${m.hash ? html` · hash ${m.hash.slice(0, 12)}…` : nothing}
                ${m.bindings.length ? html` · ${m.bindings.length} binds` : nothing}
              </p>
              <table class="plc-table">
                <thead>
                  <tr>
                    <th>dir</th>
                    <th>off</th>
                    <th>size</th>
                    <th>key</th>
                    <th>pdo</th>
                    <th>type</th>
                    <th>safe</th>
                  </tr>
                </thead>
                <tbody>
                  ${dirRows('in').map(chanRow('in'))} ${dirRows('out').map(chanRow('out'))}
                </tbody>
              </table>
              ${
                m.bindings.length
                  ? html`<details class="plc-raw">
                      <summary>binds (${m.bindings.length})</summary>
                      <table class="plc-table">
                        <tbody>
                          ${m.bindings.map(
                            (b) =>
                              html`<tr>
                                <td>${b.at}</td>
                                <td>→</td>
                                <td>${b.key}</td>
                              </tr>`,
                          )}
                        </tbody>
                      </table>
                    </details>`
                  : nothing
              }
              ${
                overlaps.length
                  ? html`<ul class="plc-od-warn">
                      ${overlaps.map((i) => {
                        const c = chans[i]!;
                        return html`<li>
                          %${c.dir === 'in' ? 'I' : 'Q'}[${c.off}..${c.off + c.size}) shared by
                          ${c.key} and
                          ${overlaps
                            .filter((j) => j !== i && rangesOverlap(chans[j]!, c))
                            .map((j) => chans[j]!.key)
                            .join(', ')}
                        </li>`;
                      })}
                    </ul>`
                  : nothing
              }`
          : html`<p class="plc-dim">
              Deploy map (bridge format) of the running package — channel image ranges, PDO
              endpoints, safe-state policy, safety keys.
            </p>`
      }
      ${(() => {
        return bindingsEx.length
          ? html`<details class="plc-raw">
              <summary>
                project bindings
                (${bindingsEx.length}${stBinds.length ? `, incl. ${stBinds.length} ST AT` : ''})
              </summary>
              <table class="plc-table">
                <tbody>
                  ${bindingsEx.map(
                    (b) =>
                      html`<tr>
                        <td>${b.name}</td>
                        <td class="plc-dim">${b.at}</td>
                        <td class="plc-dim">${b.type ?? ''}</td>
                      </tr>`,
                  )}
                </tbody>
              </table>
            </details>`
          : nothing;
      })()}
    `;
  }

  /** draft a deploy map from the project's AT bindings + device
      endpoints; lands in the editable textarea. */
  private async onGenMap(): Promise<void> {
    this.ctlErr = '';
    try {
      const r = await generateDeployMap(this.project);
      this.genMap = { text: r.text, warnings: r.warnings };
      this.mapEdit = r.text;
      this.mapViolations = validateDeployMapText(r.text, this.busEndpoints());
    } catch (e) {
      this.ctlErr = `map generation: ${e instanceof Error ? e.message : e}`;
    }
    this.requestUpdate();
  }

  private onValidateMap(): void {
    this.mapViolations = validateDeployMapText(this.mapEdit ?? '', this.busEndpoints());
    this.requestUpdate();
  }

  /** persist the edited map — injected as DEPLOY_MAP at build+deploy. */
  private onSaveMap(): void {
    const text = (this.mapEdit ?? '').trim();
    if (!text) return;
    this.project.deployMap = text.endsWith('\n') ? text : text + '\n';
    this.save();
    this.flash('deploy map saved — injected on build+deploy');
  }

  private async onIoMap(): Promise<void> {
    try {
      const raw = await this.ctl.mapGet();
      this.ioMap = parseDeployMap(new TextDecoder().decode(raw));
      this.ctlErr = '';
    } catch (e) {
      this.ioMap = undefined;
      this.ctlErr = `i/o map: ${e instanceof Error ? e.message : e}`;
    }
    this.requestUpdate();
  }

  // ---- audit journal ----------------------------------------------------

  private journalCard(): TemplateResult {
    const lines = this.journal ?? [];
    return html`
      <h4>
        audit journal
        <span class="plc-dim">${lines.length ? `${lines.length} lines` : ''}</span>
      </h4>
      <div class="plc-ops">
        <button
          class="chip-btn"
          title="fetch the last 50 audit journal lines"
          @click=${() => void this.onJournal()}
        >
          tail
        </button>
        <button
          class="chip-btn"
          title="fetch the last 200 audit journal lines"
          ?disabled=${!lines.length}
          @click=${() => void this.onJournal(200)}
        >
          tail 200
        </button>
        <button
          class="chip-btn"
          title="clear the journal view"
          ?disabled=${!lines.length}
          @click=${() => {
            this.journal = undefined;
            this.requestUpdate();
          }}
        >
          clear
        </button>
      </div>
      ${
        lines.length
          ? html`<pre class="plc-journal">${lines.join('\n')}</pre>`
          : html`<p class="plc-dim">
              Durable audit tail — every management and debug op with client, uid and result.
            </p>`
      }
    `;
  }

  private async onJournal(n = 50): Promise<void> {
    try {
      this.journal = await this.ctl.journalTail(n);
      this.ctlErr = '';
    } catch (e) {
      this.ctlErr = `audit journal: ${e instanceof Error ? e.message : e}`;
    }
    this.requestUpdate();
  }

  /** compile on the plc host and deploy the returned package directly. */
  private async onBuildDeploy(): Promise<void> {
    if (this.compiling) return;
    this.compiling = true;
    this.ctlErr = '';
    this.flushStEditors();
    try {
      await this.ensureLibSources();
      const r = await compileProject(this.ctl, this.project, true);
      this.diags = r.diags;
      this.compileStatus = { ok: r.ok, errors: r.errors, at: Date.now() };
      if (!r.ok || !r.package) {
        this.flash(r.ok ? 'build ok (no package)' : `build failed: ${r.errors} error(s)`);
        return;
      }
      /* device blocks with no saved deploy map = silently unbound I/O
         — auto-generate it rather than deploy a program that can never
         reach its endpoints. The user can review/edit in I/O Map. */
      if (!this.project.deployMap?.trim()) {
        const hasIo = this.project.fbd.pous.some((p) =>
          p.networks.some((n) =>
            n.blocks.some(
              (b) => b.kind === 'device' && (b.endpoint || (b.pins ?? []).some((pin) => pin.at)),
            ),
          ),
        );
        if (hasIo) {
          try {
            const g = await generateDeployMap(this.project);
            if (g.text.trim()) {
              this.project.deployMap = g.text.endsWith('\n') ? g.text : `${g.text}\n`;
              this.save();
              this.flash(
                'auto-generated deploy map from device blocks — review in Configure → I/O Map',
              );
            }
          } catch {
            /* map generation is best-effort — the compile already succeeded */
          }
        }
      }
      /* saved deploy map → DEPLOY_MAP section (0x31) via the pkgmap meta-op */
      let pkg = r.package;
      if (this.project.deployMap?.trim()) {
        this.flash('injecting deploy map…');
        pkg = await injectDeployMap(this.ctl, pkg, this.project.deployMap);
      }
      if (!(await this.confirmDeployRestart())) {
        this.flash('deploy cancelled — shadow run is the state-preserving path');
        return;
      }
      this.inputSimSyms.clear();
      this.flash('deploying…');
      this.deployFrac = 0;
      const uuid = await this.ctl.deploy(pkg, 0, (f) => {
        this.deployFrac = f;
      });
      this.deployFrac = undefined;
      await this.activateDeployed(uuid);
      this.flash(
        `deployed ${uuid.slice(0, 8)} — watch values in Debug → Watch, ` +
          `toggle inputs in Debug → I/O Image → simulate inputs`,
      );
      await this.refreshCtl();
    } catch (e) {
      this.ctlErr = e instanceof Error ? e.message : String(e);
    } finally {
      this.compiling = false;
      this.deployFrac = undefined;
    }
  }

  /**
   * DEPLOY_COMMIT only stores the package under packages_dir — make it
   * the running program: stop the current one (PROG_PREPARE rejects
   * while RUNNING), prepare the stored uuid, start.
   */
  private async activateDeployed(uuid: string): Promise<void> {
    const st = await this.ctl.progStatus().catch(() => undefined);
    if (st && st.state === 1) await this.ctl.progStop();
    await this.ctl.progPrepare(uuid);
    await this.ctl.progStart();
  }

  /** Deploy replaces the RUNNING program and restarts it from initial
      state — confirm first, and point at the state-preserving shadow
      path (a package built with --change-against, uploaded via the
      shadow card). Returns false to abort. */
  private async confirmDeployRestart(): Promise<boolean> {
    const st = await this.ctl.progStatus().catch(() => undefined);
    if (!st || st.state !== 1) return true;
    return this.confirmModal(
      `Deploy replaces the running program`,
      `"${st.name}" is stopped and restarted from initial state — all cyclic ` +
        `state is lost (retain bytes persist). For a state-preserving online ` +
        `change, build the package with --change-against and upload it ` +
        `via shadow run (Debug → Run) instead.`,
      'deploy anyway — reset state',
      'deploy-restart',
    );
  }

  private setCtlUrl(url: string): void {
    this.evOff?.();
    this.evOff = undefined;
    this.wsOff?.();
    this.wsOff = undefined;
    this.ctl = new PlcCtl(url);
    localStorage.setItem('tether.plc.ctlUrl', url);
    this.refreshCtl();
  }

  /** /ws event subscription; coalesces refresh storms. */
  private openEvents(): void {
    if (this.evOff) return;
    this.evOff = this.ctl.events((e) => {
      if (e.type === EV.FAULT && e.payload.length >= 4) {
        const rc = new DataView(e.payload.buffer, e.payload.byteOffset).getInt32(0, true);
        this.flash(`PLC fault (rc=${rc}) — see Debug → Run for details`);
      }
      if (e.type === EV.DBG_BREAK && e.payload.length >= 8) {
        const d = new DataView(e.payload.buffer, e.payload.byteOffset);
        const handle = d.getUint32(0, true);
        const task = d.getUint32(4, true);
        /* correlate with a source breakpoint when the handle is one of
           ours — the flash then names the line instead of the handle */
        const src = [...this.bpHandles.entries()].find(([, h]) => h === handle);
        if (src) {
          const [key] = src;
          const bp = (this.project.srcBreaks ?? []).find((b) => `${b.pou}:${b.line}` === key);
          this.flash(
            bp
              ? `breakpoint hit: ${bp.pou} line ${bp.line} — ${bp.expr}; task ${task} suspended`
              : `breakpoint hit: ${key} — task ${task} suspended`,
          );
        } else {
          this.flash(`trigger ${handle} hit on task ${task}`);
        }
      }
      if (e.type === EV.DBG_WATCH && e.payload.length >= 16) {
        /* {u32 handle, u64 seq, u32 n, {u32 len, u8 data[]}*} */
        const d = new DataView(e.payload.buffer, e.payload.byteOffset);
        const h = d.getUint32(0, true);
        const n = d.getUint32(12, true);
        const vals: string[] = [];
        let o = 16;
        for (let i = 0; i < n && o + 4 <= e.payload.length; i++) {
          const l = d.getUint32(o, true);
          vals.push(
            [...e.payload.slice(o + 4, o + 4 + l)]
              .map((b) => b.toString(16).padStart(2, '0'))
              .join(''),
          );
          o += 4 + l;
        }
        this.watchVals.set(h, vals);
        this.requestUpdate();
      }
      if (e.type === EV.USER && e.payload.length >= 20) {
        const d = new DataView(e.payload.buffer, e.payload.byteOffset);
        this.flash(
          `event #${d.getUint32(0, true)}: ${this.evStateName(d.getUint32(4, true))} ` +
            `(${this.sevName(d.getUint32(16, true))} severity)`,
        );
      }
      if (
        e.type === EV.PROG_TRANSITION ||
        e.type === EV.FAULT ||
        e.type === EV.DBG_BREAK ||
        e.type === EV.USER
      ) {
        if (this.evTimer === undefined)
          this.evTimer = window.setTimeout(() => {
            this.evTimer = undefined;
            void this.refreshCtl();
          }, 150);
      }
    });
  }

  private refreshCtl = async (): Promise<void> => {
    this.ctlOk = await this.ctl.health();
    this.ctlErr = '';
    if (!this.ctlOk) {
      this.evOff?.();
      this.evOff = undefined;
      this.wsOff?.();
      this.wsOff = undefined;
    }
    if (this.ctlOk) {
      this.openEvents();
      /* a dropped /ws must flip the banner immediately — without this
         ctlOk stays stale-true until the next manual refresh */
      this.wsOff?.();
      this.wsOff = this.ctl.ws.onClose(() => {
        this.ctlOk = false;
        this.evOff?.();
        this.evOff = undefined;
        this.requestUpdate();
      });
      /* one-shot remote hydrate: the project dir's manifest.ui is the
         persisted document — adopt it unless the user already edited
         locally this session */
      if (!this.remoteLoaded) {
        this.remoteLoaded = true;
        if (!this.localDirty) {
          void loadRemoteProject(this.ctl).then((rp) => {
            if (rp && !this.localDirty) {
              this.project = rp;
              this.selPou = rp.fbd.pous[0]?.id ?? '';
              this.selNet = 0;
              saveProject(rp);
              this.requestUpdate();
            }
          });
        }
      }
      /* workspace label truth: projInfo used to load only when the
         Project pane opened, so the explorer kept claiming
         "browser-local — no workspace" on a bound backend. Probe it
         once per session alongside the doc hydrate. */
      if (!this.projInfoProbed) {
        this.projInfoProbed = true;
        void remoteProjectInfo(this.ctl).then((i) => {
          this.projInfo = i;
          this.requestUpdate();
        });
      }
      try {
        [
          this.prog,
          this.rt,
          this.retain,
          this.dbg,
          this.forces,
          this.breaks,
          this.trace,
          this.watches,
          this.shadow,
          this.alarms,
          this.alarmStats,
          this.alarmHist,
          this.histChans,
          this.mqttConns,
        ] = await Promise.all([
          this.ctl.progStatus().catch(() => undefined),
          this.ctl.rtStatus().catch(() => undefined),
          this.ctl.retainStatus().catch(() => undefined),
          this.ctl.dbgState().catch(() => undefined),
          this.ctl.dbgForceList().catch(() => undefined),
          this.ctl.dbgBreakList().catch(() => undefined),
          this.ctl.dbgTraceStatus().catch(() => undefined),
          this.ctl.dbgWatchList().catch(() => undefined),
          this.ctl.shadowStatus().catch(() => undefined),
          this.ctl.evlogList().catch(() => undefined),
          this.ctl.evlogStats().catch(() => undefined),
          this.ctl.evlogHistory(24).catch(() => undefined),
          this.ctl.histList().catch(() => undefined),
          this.ctl.mqttStatus().catch(() => undefined),
        ]);
        this.shadowDiffs = this.shadow?.loaded
          ? await this.ctl.shadowCompare().catch(() => undefined)
          : undefined;
        /* client-side force expiry (the ctl ABI has no TTL): clear
           forces this page armed once their deadline passes, and
           forget handles the runtime no longer lists */
        if (this.forces && this.forceExpiry.size) {
          const live = new Set(this.forces.map((f) => f.handle));
          const now = Date.now();
          const expired = [...this.forceExpiry.entries()].filter(
            ([h, exp]) => live.has(h) && exp <= now,
          );
          for (const h of [...this.forceExpiry.keys()])
            if (!live.has(h)) this.forceExpiry.delete(h);
          for (const [h] of expired) {
            this.forceExpiry.delete(h);
            await this.ctl.dbgForceClear(h).catch(() => undefined);
          }
          if (expired.length) this.forces = await this.ctl.dbgForceList().catch(() => this.forces);
        }
        this.reconcileSrcBreaks();
        /* journal fetch only pays off while the Events pane is
           open — keep the map warm otherwise cheaply            */
        if (this.pane === 'events' && this.mqttConns?.length) {
          const conns = this.mqttConns.slice(0, 8);
          const jr = await Promise.all(
            conns.map((c) => this.ctl.mqttJournal(c.handle, 0, 64).catch(() => undefined)),
          );
          jr.forEach((j, i) => {
            const c = conns[i];
            if (j && c) this.mqttJournals.set(c.handle, j);
          });
        }
      } catch (e) {
        this.ctlErr = e instanceof Error ? e.message : String(e);
      }
    }
    this.requestUpdate();
  };

  private ctlOp = async (name: string, op: () => Promise<unknown>): Promise<void> => {
    try {
      await op();
      this.ctlErr = '';
      await this.refreshCtl();
    } catch (e) {
      this.ctlErr = `${name}: ${e instanceof CtlError ? e.message : e}`;
      this.requestUpdate();
    }
  };

  private onPkgFile = async (e: Event): Promise<void> => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.deployFrac = 0;
    this.requestUpdate();
    try {
      if (!(await this.confirmDeployRestart())) {
        this.flash('deploy cancelled — shadow run is the state-preserving path');
        return;
      }
      const uuid = await this.ctl.deploy(bytes, 0, (f) => {
        this.deployFrac = f;
        this.requestUpdate();
      });
      await this.activateDeployed(uuid);
      this.ctlErr = '';
      this.flash(`deployed ${file.name} → ${uuid.slice(0, 8)}`);
      await this.refreshCtl();
    } catch (e2) {
      this.ctlErr = `deploy: ${e2 instanceof Error ? e2.message : e2}`;
    } finally {
      this.deployFrac = undefined;
      this.requestUpdate();
    }
  };
}

customElements.define('tether-plc-ide', TetherPlcIde);
