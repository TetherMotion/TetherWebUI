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
  | 'screens'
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
/** A workbench tab. `key` is the document id: pou.id for POU tabs,
    '__globals' for globals, the source stem for library tabs. */
export interface EditorTab {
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
  /** wire-health assessment from the pump's .state heartbeat:
      live = frames flow, stale/dead = outputs are NOT reaching
      hardware no matter what the image shows. */
  wire?: 'live' | 'stale' | 'dead' | 'absent';
  /** parsed .state artifact: cycles/errors/hz/link + exchange-health
      counters + age_ms.  The stall_* fields come from the in-process
      pump (absent on the standalone tplc-ec-pump). */
  state?: {
    cycles?: number;
    errors?: number;
    hz?: number;
    link?: boolean;
    age_ms?: number;
    stall_events?: number;
    stall_gap_ns_last?: number;
    stall_gap_ns_max?: number;
    drained_frames?: number;
    consecutive_timeouts?: number;
    timeout_errors?: number;
    wkc_errors?: number;
    rtt_ns_max?: number;
  };
}

/** Editable link/scan state for one bus ('' = default root bus,
    '*' = the add-bus form). */
export interface BusDraft {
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
type HaSubtab = 'inputs' | 'outputs' | 'connection';

/** live MQTT broker probe state (mqtt_probe meta-op). */
type HaProbeState =
  | { state: 'idle' }
  | { state: 'testing' }
  | { state: 'ok'; detail: string; transport: string; ms: number }
  | { state: 'fail'; detail: string; transport?: string };

/** live REST API probe state (ha_probe meta-op). */
type HaApiProbeState =
  | { state: 'idle' }
  | { state: 'testing' }
  | { state: 'ok'; detail: string; ms: number }
  | { state: 'fail'; detail: string };

export type { HaSubtab, HaProbeState, HaApiProbeState };
