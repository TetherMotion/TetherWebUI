import type { IfaceKind } from '../model';
import type { Activity, Pane } from './types';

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
    { id: 'screens', label: 'Screens', icon: 'layout-dashboard' },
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

export { DBG_DIFF_KIND, IFACE_KINDS, TEMPLATE_ICONS, SECTION_TILES, CTL_REFRESH_PANES };
