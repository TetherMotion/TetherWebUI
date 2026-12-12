/**
 * <fbd-canvas> — SVG canvas for one FBD network.
 *
 * Grid-snapped integer positions (fbd.v1 Pos), block/group drag,
 * port-snap wiring (click an out-pin then an in-pin), shift-click pin
 * negation, marquee + shift multi-select, copy/paste/duplicate,
 * align, delete, undo/redo snapshots, middle/ctrl-drag pan and wheel
 * zoom. Mutations edit the network in place and emit `change` for the
 * host to persist.
 *
 * Undo/redo snapshots are per-network: switching networks or POUs
 * resets the stacks (they hold one net's JSON) while the clipboard
 * survives so copy in one network pastes into another.
 */
import { html, LitElement, nothing, svg, TemplateResult } from 'lit';
import { Assoc, Block, IfaceVar, Network, PortSel, Pou, Wire, nextNodeId, portLabel } from './model';
import { probeKeys, resolveKey, varKeys } from './mon';
import { blockSig, builtinFbSig, inIndex, opRequiredIns, outIndex } from './sigs';
import {
  CAST_TYPES,
  ENTITY_LIB_RE,
  filterGroup,
  castGroup,
  libraryFbItems,
  livePin,
  PALETTE,
  projectFbItems,
  type DeviceTemplate,
  type PaletteGroup,
  type PaletteItem,
} from './palette';
import {
  coerce,
  declaredPins,
  inferNetwork,
  tyClass,
  tyName,
  type Inference,
  type Ty,
  type TypeIssue,
} from './types';
import { isValidTimeLiteral, TIME_LITERAL_HINT, TIME_LITERAL_TITLE } from './duration';
import './duration-help';
import {
  deviceChannelPins,
  deviceStDecls,
  mkTerminalDeviceEx,
  nextFreeBaseFor,
  parseAt,
  suggestEndpoint,
  terminalSpec,
  TERMINALS,
  typeSize,
  type DiscoveredDeviceSpec,
  type ProjectBinding,
} from './deploymap';
import { showContextMenu, type CtxItem } from '../ctxmenu';
import { profileGroupAt } from './curve';
import { TUNER_FB_TYPES, tuneGroupAt } from './tune';
import {
  blockDocForBlock,
  blockDocForItem,
  hideBlockDoc,
  pinDescription,
  showBlockDoc,
} from './block-doc';
import {
  HA_BIDIR_KINDS,
  HA_KINDS,
  identFrom,
  kindLabel,
  objIdFromVar,
  inputDirection,
  signalBinding,
  tyForKind,
  validHvacModes,
  type HaBinding,
  type HaEntity,
  type HaProjectSignal,
} from './ha';

/** Request the host IDE inserts a Home Assistant signal into the open
    FBD network — exactly one of binding (create-new), catalogEntry
    (pick a project-cataloged signal) or entity (pick a scanned live
    entity) is set.  The IDE owns broker params, var declaration,
    catalog bookkeeping and library attachment. */
export interface HaInsertRequest {
  instance: string;
  role: 'input' | 'output';
  binding?: HaBinding;
  catalogEntry?: HaProjectSignal;
  entity?: HaEntity;
  /** grid position the user right-clicked — the block lands there
      instead of at the network bottom when set. */
  pos?: { x: number; y: number };
}

/** Scan state the IDE mirrors into the canvas per instance. */
export interface HaScanState {
  entities?: HaEntity[];
  scanning: boolean;
  err: string;
}

/** Dialog form state for the HA signal picker. */
interface HaForm {
  instance: string;
  role: 'input' | 'output';
  mode: 'existing' | 'new';
  /** selection key in existing mode: `c<ix>` catalog entry, `e<id>` entity. */
  sel?: string;
  name: string;
  kind: number;
  unit: string;
  devCls: string;
  minV: string;
  maxV: string;
  stepV: string;
  /** input role, setpoint kinds only: wire the control side too —
      one variable mirrors the entity two-way. Default off = read-only. */
  bidir: boolean;
  /** kind 8 select options / kind 11 hvac modes, comma-separated. */
  opts: string;
  /** kind 11 climate: HA temperature_unit — 'C', 'F', or '' (system default). */
  tempUnit: string;
  /** grid position from the context-menu click. */
  pos?: { x: number; y: number };
  /** instance ids auto-scan was already kicked for in this dialog —
      one automatic shot per dialog lifetime, manual rescan after. */
  autoScanned: Set<string>;
}

/** Compact live-value formatting for pin labels. */
function fmtLive(v: unknown): string {
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(3);
  if (typeof v === 'boolean') return v ? 'T' : 'F';
  return String(v);
}

const GX = 14; // px per grid unit
const ROW = 24; // px per pin row
const PIN_R = 4;
const COMMENT_H = 14; // px reserved for the in-block comment line

const CSS_COLOR_RE = /^(?:#[0-9a-f]{3,8}|(?:rgb|hsl)a?\([^()]*\)|[a-z]+)$/i;

/** Sanitize a stored CSS color for inline SVG styling. */
function cssColor(v: string | undefined): string | undefined {
  const s = v?.trim();
  return s && CSS_COLOR_RE.test(s) ? s : undefined;
}

/** `<input type=color>` only accepts #rrggbb — normalize what we can. */
function colorInputValue(v: string | undefined): string {
  const c = cssColor(v);
  const m = c && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
  if (!m) return '#888888';
  let h = m[1]!;
  if (h.length === 3) h = [...h].map((ch) => ch + ch).join('');
  return `#${h.toLowerCase()}`;
}

function blockComment(b: Block): string {
  return b.comment.replace(/\s+/g, ' ').trim();
}

function hasBlockComment(b: Block): boolean {
  return blockComment(b).length > 0;
}

/** Single-line comment fitted to the block width (full text stays in <title>). */
function fitComment(text: string, w: number): string {
  if (!text) return '';
  const max = Math.max(4, Math.floor((w - 16) / 4.5));
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

interface Drag {
  anchor: number;
  starts: Map<number, { x: number; y: number }>;
  dx: number;
  dy: number;
  moved: boolean;
}

/** Display title for a block — HA entity blocks show the entity's
    own name (stored as the ST-quoted `Name` param) instead of the
    generic FB_HaEntity type name. */
function blockDisplayTitle(b: Block): string {
  if (b.type_ref.startsWith('FB_Ha')) {
    const raw = b.params?.Name;
    if (raw) {
      const q = raw.trim();
      if (q.length >= 2 && (q[0] === "'" || q[0] === '"') && q[q.length - 1] === q[0]) {
        const name = q.slice(1, -1).replace(/''/g, "'").replace(/""/g, '"');
        if (name) return `${name}${b.instance ? ` (${b.instance})` : ''}`;
      }
    }
  }
  return `${b.type_ref}${b.instance ? ` (${b.instance})` : ''}`;
}

/** Visual pin rows for one direction of a block — compact rendering
    maps full signature indexes onto the rows actually drawn. */
interface PinRows {
  /** visible pins in signature order: full index + pin name. */
  pins: { full: number; name: string }[];
  /** full index → row within `pins` (absent when hidden). */
  rowOf: Map<number, number>;
}

interface ResizeDrag {
  id: number;
  sx: number;
  sy: number;
  startW: number;
  startH: number;
  moved: boolean;
}

interface PendingWire {
  block: number;
  port: number; // out index
  x: number;
  y: number;
}

interface Pan {
  sx: number;
  sy: number;
  vx: number;
  vy: number;
}

interface Marquee {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  additive: boolean;
}

interface Clipboard {
  blocks: Block[];
  wires: Wire[];
  assocs: Assoc[];
}

/** Wire-end reconnect drag: which wire, which end, dst index, cursor. */
interface PendingRec {
  wire: number;
  end: 'src' | 'dst';
  di: number;
  x: number;
  y: number;
}

/** Selected annotation node (comment/label/jump/return marker). */
interface SelNote {
  kind: 'comment' | 'label' | 'jump' | 'return';
  id: number;
}

/** Pseudo-item opening the FROM→TO conversion picker inside the
    block library (real casts surface via search instead). */
const CONVERT_ITEM: PaletteItem = {
  kind: 'operator',
  type: 'CAST',
  label: 'Convert value…',
  hint: 'type conversion — pick FROM → TO',
  description:
    'Explicit IEC type conversion. Pick a source and target scalar type, then place the resulting X_TO_Y block and wire its IN/OUT pins.',
};

/** Short kind badge shown on library items. */
const KIND_TAG: Record<string, string> = {
  operator: 'op',
  fb: 'FB',
  function: 'fn',
  device: 'dev',
};

/** "add device" wizard form state. */
interface DeviceForm {
  name: string;
  channel: 'DI' | 'DO' | 'AI' | 'AO';
  count: number;
  ty: string;
  /** bytes per analog channel (EL int16 PDOs = 2, virtual REAL = 4). */
  pitch: number;
  base: number;
  /** EtherCAT PDO endpoint key (e.g. `el1014.c1`); '' = file transport. */
  endpoint: string;
  /** catalog part the form was seeded from (drives PDO validation). */
  part?: string;
  discovered?: string;
}

export class FbdCanvas extends LitElement {
  declare pou?: Pou;
  declare netIndex: number;
  declare pous: Pou[];

  static properties = {
    pou: { attribute: false },
    netIndex: { type: Number },
    pous: { attribute: false },
    values: { attribute: false },
    diags: { attribute: false },
    libSources: { attribute: false },
    devDlg: { state: true },
    devForm: { state: true },
    editBlockId: { state: true },
    ioBindings: { attribute: false },
    catalog: { attribute: false },
    discoveredDevices: { attribute: false },
    haInstances: { attribute: false },
    haCatalog: { attribute: false },
    haScan: { attribute: false },
    haDlg: { state: true },
    paletteQ: { state: true },
    libOpen: { state: true },
    libCast: { state: true },
    castFrom: { state: true },
    castTo: { state: true },
    selIds: { state: true },
    selWire: { state: true },
    selNote: { state: true },
    editingNote: { state: true },
    pending: { state: true },
    pendingRec: { state: true },
    placing: { state: true },
    wirePick: { state: true },
    marquee: { state: true },
    vb: { state: true },
    compactPins: { state: true },
  };

  /** polled catalog values for live overlays (key = catalog name). */
  declare values?: Map<string, unknown>;
  /** compile diags; blocks flagged via fbd{sheet,node} get an error outline. */
  declare diags?: { fbd?: { sheet: number; node: number; pin: number } }[];
  /** attached ST sources — scanned for library FUNCTION_BLOCKs. */
  declare libSources?: string[];
  /** "add device" wizard state (template preselected by the palette). */
  declare devDlg?: { tpl?: DeviceTemplate };
  /** wizard form fields. */
  declare devForm?: DeviceForm;
  /** block whose full settings dialog is open. */
  declare editBlockId?: number;
  /** every `at` binding in the project — address allocation + collision
      checks in the device wizard (image space is project-wide). */
  declare ioBindings?: ProjectBinding[];
  /** installed-library palette groups (from the /ws blocks catalog). */
  declare catalog?: PaletteGroup[];
  declare discoveredDevices?: DiscoveredDeviceSpec[];
  /** preconfigured Home Assistant instances (id+name) — the HA signal
      menu entry only appears when at least one exists. */
  declare haInstances?: { id: string; name: string }[];
  /** project-cataloged HA signal definitions (instance-scoped). */
  declare haCatalog?: HaProjectSignal[];
  /** scan state per instance id — entities once scanned, plus
      scanning/error progress so the dialog can scan in place instead
      of sending the user to the HA tab. */
  declare haScan?: Record<string, HaScanState>;
  /** HA signal picker dialog state. */
  declare haDlg?: HaForm;
  /** block-library dialog open. */
  declare libOpen?: boolean;
  /** library dialog showing the conversion picker instead of groups. */
  declare libCast?: boolean;
  /** conversion picker selections. */
  declare castFrom?: string;
  declare castTo?: string;
  /** palette search filter. */
  declare paletteQ: string;

  /** last inference (pin types + type issues) for rendering. */
  private inf?: Inference;

  declare selIds: Set<number>;
  declare selWire?: number;
  declare selNote?: SelNote;
  /** inline text edit in progress — a foreignObject input sits on the
      note instead of the old window.prompt roundtrip. */
  declare editingNote?: { kind: SelNote['kind']; id: number; isNew: boolean };
  declare pending?: PendingWire;
  declare pendingRec?: PendingRec;
  /** annotation placement mode: next canvas click drops a node of this kind. */
  declare placing?: SelNote['kind'];
  /** wire dropped on empty canvas → pick a block to receive it */
  declare wirePick?: {
    srcBlock: number;
    srcPort: PortSel;
    gx: number;
    gy: number;
    ty: Ty;
  };
  declare marquee?: Marquee;
  declare vb: { x: number; y: number; s: number };
  /** canvas-wide compact pin rendering: unwired, non-enabled pins of
      fb/function blocks are hidden (their params still apply — this is
      purely visual).  Per-block `fullpins` opts out. */
  declare compactPins: boolean;

  private drag?: Drag;
  private resize?: ResizeDrag;
  private pan?: Pan;
  private clipboard?: Clipboard;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private stackNet?: Network;

  constructor() {
    super();
    this.netIndex = 0;
    this.pous = [];
    this.selIds = new Set();
    this.vb = { x: -20, y: -20, s: 1 };
    this.paletteQ = '';
    this.compactPins = localStorage.getItem('plc.fbd.compactpins') !== '0';
  }

  createRenderRoot(): this {
    return this;
  }

  private get net(): Network | undefined {
    return this.pou?.networks[this.netIndex];
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.tabIndex = 0;
    this.addEventListener('keydown', this.onKey);
  }

  disconnectedCallback(): void {
    this.removeEventListener('keydown', this.onKey);
    hideBlockDoc();
    super.disconnectedCallback();
  }

  // ---- mutation + undo -----------------------------------------------

  private emitChange(): void {
    this.dispatchEvent(new CustomEvent('change', { bubbles: true, composed: true }));
  }

  /** net/pou switches invalidate undo stacks (they hold one net's JSON)
      and transient gesture state; the clipboard deliberately survives
      so copy in one network pastes into another. */
  private syncNet(): void {
    const net = this.net;
    if (net === this.stackNet) return;
    /* only a real switch (known net → different net) clears transient
       state — first adoption must not wipe a selection the user just
       made before the first mutation */
    const switching = this.stackNet !== undefined;
    this.stackNet = net;
    this.undoStack = [];
    this.redoStack = [];
    if (!switching) return;
    this.selIds = new Set();
    this.selWire = undefined;
    this.selNote = undefined;
    this.pending = undefined;
    this.pendingRec = undefined;
    this.placing = undefined;
    this.editBlockId = undefined;
    this.drag = undefined;
    this.resize = undefined;
    this.pan = undefined;
    this.marquee = undefined;
  }

  private snapshot(): void {
    this.syncNet();
    const net = this.net;
    if (!net) return;
    this.undoStack.push(JSON.stringify(net));
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  }

  private restore(json: string): void {
    const net = this.net;
    const pou = this.pou;
    if (!net || !pou) return;
    pou.networks[this.netIndex] = JSON.parse(json) as Network;
    /* restored object is a new identity — keep stackNet on it or the
       next syncNet() would treat this as a network switch */
    this.stackNet = pou.networks[this.netIndex];
    this.selIds = new Set();
    this.selWire = undefined;
    this.selNote = undefined;
    this.emitChange();
    this.requestUpdate();
  }

  private undo(): void {
    this.syncNet();
    const prev = this.undoStack.pop();
    const net = this.net;
    if (prev === undefined || !net) return;
    this.redoStack.push(JSON.stringify(net));
    this.restore(prev);
  }

  private redo(): void {
    this.syncNet();
    const next = this.redoStack.pop();
    const net = this.net;
    if (next === undefined || !net) return;
    this.undoStack.push(JSON.stringify(net));
    this.restore(next);
  }

  private mutate(fn: (net: Network) => void): void {
    this.syncNet();
    const net = this.net;
    if (!net) return;
    this.snapshot();
    fn(net);
    this.emitChange();
    this.requestUpdate();
  }

  // ---- palette --------------------------------------------------------

  /** Grid x for a new block — right of the rightmost existing block so
      pins never hide under a later block's rect. */
  private nextBlockX(net: Network, kind: Block['kind']): number {
    const uw = (k: Block['kind']) => (k === 'variable' ? 7 : 8);
    const right = net.blocks.reduce((m, b) => Math.max(m, b.pos.x + uw(b.kind)), 0);
    return right + 2;
  }

  private addBlock(
    kind: Block['kind'],
    typeRef: string,
    role?: Block['role'],
    pos?: { x: number; y: number },
  ): void {
    this.mutate((net) => {
      net.blocks.push({
        id: nextNodeId(this.pou!),
        kind,
        type_ref: typeRef,
        pos: pos ?? { x: this.nextBlockX(net, kind), y: 2 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: '',
        ...(role ? { role } : {}),
        ...(kind === 'variable' ? { name: `v${net.blocks.length}` } : {}),
      });
    });
  }

  /** P on a selected wire toggles its live probe — the lowerer emits a
      `__probe_<id>` field whose value renders beside the wire. */
  private toggleProbe(): void {
    const id = this.selWire;
    if (id === undefined) return;
    this.mutate((net) => {
      const w = net.wires.find((x) => x.id === id);
      if (!w) return;
      if (w.probe) delete w.probe;
      else w.probe = true;
    });
  }

  private deleteSel(): void {
    const ids = this.selIds;
    const wire = this.selWire;
    const note = this.selNote;
    if (!ids.size && wire === undefined && !note) return;
    this.mutate((net) => {
      if (ids.size) {
        net.blocks = net.blocks.filter((b) => !ids.has(b.id));
        for (const w of net.wires) {
          w.dsts = w.dsts.filter((d) => !ids.has(d.block));
        }
        net.wires = net.wires.filter((w) => !ids.has(w.src.block) && w.dsts.length > 0);
        net.assocs = net.assocs.filter((a) => !ids.has(a.dst.block));
      }
      if (wire !== undefined) net.wires = net.wires.filter((w) => w.id !== wire);
      if (note) {
        const arr =
          note.kind === 'comment'
            ? net.comments
            : note.kind === 'label'
              ? net.labels
              : note.kind === 'jump'
                ? net.jumps
                : net.returns;
        const i = arr.findIndex((n) => n.id === note.id);
        if (i >= 0) arr.splice(i, 1);
      }
      this.selIds = new Set();
      this.selWire = undefined;
      this.selNote = undefined;
    });
  }

  // ---- annotations (comments / labels / jumps / returns) -----------------

  /** Arm annotation placement — the next canvas click drops the node. */
  private armPlacing(kind: SelNote['kind']): void {
    this.placing = this.placing === kind ? undefined : kind;
    this.selIds = new Set();
    this.selWire = undefined;
    this.selNote = undefined;
    this.requestUpdate();
  }

  /** Drop the armed annotation at grid pos (pos is in grid units). Text
      notes open the inline editor immediately — empty text on commit
      removes the note again, so Escape/click-away cancels cleanly. */
  private placeNote(p: { x: number; y: number }): void {
    const kind = this.placing;
    const net = this.net;
    if (!kind || !net) return;
    this.placing = undefined;
    this.mutate((n) => {
      const id = nextNodeId(this.pou!);
      const pos = { x: Math.round(p.x / GX), y: Math.round(p.y / GX) };
      if (kind === 'comment') n.comments.push({ id, pos, text: '' });
      else if (kind === 'label') n.labels.push({ id, pos, name: '' });
      else if (kind === 'jump') n.jumps.push({ id, pos, target: '' });
      else n.returns.push({ id, pos });
      this.selNote = { kind, id };
      if (kind !== 'return') this.editingNote = { kind, id, isNew: true };
    });
  }

  /** Double-click an annotation: edit its text/name in place. */
  private editNote(kind: SelNote['kind'], id: number): void {
    if (!this.net || kind === 'return') return;
    this.editingNote = { kind, id, isNew: false };
  }

  private static noteField(kind: SelNote['kind']): string {
    return kind === 'comment' ? 'text' : kind === 'label' ? 'name' : 'target';
  }

  private noteArr(
    n: Network,
    kind: SelNote['kind'],
  ): { id: number }[] {
    return kind === 'comment' ? n.comments : kind === 'label' ? n.labels : n.jumps;
  }

  /** Commit the inline note edit. Empty text on a freshly-placed note
      drops it again — matches the old prompt-cancel flow. */
  private commitNoteEdit(value: string): void {
    const ed = this.editingNote;
    if (!ed) return;
    this.editingNote = undefined;
    const v = value.trim();
    this.mutate((n) => {
      const arr = this.noteArr(n, ed.kind) as unknown as Record<string, unknown>[];
      const idx = arr.findIndex((x) => x['id'] === ed.id);
      if (idx < 0) return;
      if (!v && ed.isNew) {
        arr.splice(idx, 1);
        this.selNote = undefined;
        return;
      }
      arr[idx]![FbdCanvas.noteField(ed.kind)] = v;
    });
  }

  /** Escape in the inline editor: discard; a fresh note vanishes. */
  private cancelNoteEdit(): void {
    const ed = this.editingNote;
    if (!ed) return;
    this.editingNote = undefined;
    if (ed.isNew) {
      this.mutate((n) => {
        const arr = this.noteArr(n, ed.kind);
        const idx = arr.findIndex((x) => x.id === ed.id);
        if (idx >= 0) arr.splice(idx, 1);
      });
      this.selNote = undefined;
    }
    this.requestUpdate();
  }

  /** Inline editor input rendered inside a foreignObject at the note. */
  private noteEditSvg(cur: string, w: number, h: number): TemplateResult {
    return svg`<foreignObject x="0" y="0" width="${w}" height="${h}">
      <input class="fbd-noteedit-in" .value=${cur}
        placeholder=${this.editingNote?.kind === 'comment' ? 'comment…' : this.editingNote?.kind === 'label' ? 'label…' : 'jump target…'}
        @keydown=${(e: KeyboardEvent) => {
          e.stopPropagation();
          if (e.key === 'Enter') this.commitNoteEdit((e.target as HTMLInputElement).value);
          else if (e.key === 'Escape') this.cancelNoteEdit();
        }}
        @blur=${(e: FocusEvent) => this.commitNoteEdit((e.target as HTMLInputElement).value)}
        @pointerdown=${(e: PointerEvent) => e.stopPropagation()}
        @dblclick=${(e: MouseEvent) => e.stopPropagation()} />
    </foreignObject>`;
  }

  /** click handler shared by all annotation renderers. */
  private onNoteDown(e: PointerEvent, kind: SelNote['kind'], id: number): void {
    e.stopPropagation();
    this.selNote = { kind, id };
    this.selIds = new Set();
    this.selWire = undefined;
  }

  // ---- context menus ------------------------------------------------------

  /** Right-click on empty canvas — clipboard, annotations, device wizard,
      history. */
  private onCanvasMenu(e: MouseEvent): void {
    e.preventDefault();
    const cb = this.clipboard;
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Paste',
        hint: 'Ctrl+V',
        title: 'paste the copied blocks/wires offset by one grid cell',
        disabled: !cb?.blocks.length,
        action: () => this.paste(),
      },
      {
        label: 'Select all blocks',
        hint: 'Ctrl+A',
        title: 'select every block in this network',
        action: () => {
          this.selIds = new Set(this.net?.blocks.map((b) => b.id));
          this.selWire = undefined;
          this.selNote = undefined;
          this.requestUpdate();
        },
      },
      { sep: true },
      {
        label: 'Block library…',
        hint: 'B',
        title: 'open the block library — operators, FBs, functions, devices, conversions',
        action: () => this.toggleLib(),
      },
      {
        label: 'Add device / terminal…',
        title: 'wizard for an I/O terminal — generates channel pins bound to %I/%Q addresses',
        action: () => this.openDeviceWizard(),
      },
      ...((this.haInstances ?? []).length
        ? [
            {
              label: 'Add Home Assistant signal…',
              title:
                'picker for a Home Assistant input/output signal — create a new entity definition or insert an existing one',
              action: () => {
                const p = this.svgPt(e);
                this.openHaWizard({
                  x: Math.max(0, Math.round(p.x / GX)),
                  y: Math.max(0, Math.round(p.y / GX)),
                });
              },
            } as CtxItem,
          ]
        : []),
      { sep: true },
      { label: 'Add comment', title: 'arm comment placement — next canvas click drops it', action: () => this.armPlacing('comment') },
      { label: 'Add label', title: 'arm label placement — next canvas click drops it', action: () => this.armPlacing('label') },
      { label: 'Add jump', title: 'arm jump placement — next canvas click drops it', action: () => this.armPlacing('jump') },
      { label: 'Add return', title: 'arm return-marker placement — next canvas click drops it', action: () => this.armPlacing('return') },
      { sep: true },
      { label: 'Undo', hint: 'Ctrl+Z', title: 'undo the last canvas change in this network', action: () => this.undo() },
      { label: 'Redo', hint: 'Ctrl+Y', title: 'redo the last undone change', action: () => this.redo() },
    ]);
  }

  /** Does this block belong to a temperature-profile or autotune
      group? Profile/tuner-specific blocks win; shared controllers
      resolve to whichever group actually references them. */
  private editKindFor(b: Block): 'curve' | 'tune' | undefined {
    const pou = this.pou;
    if (!pou) return undefined;
    const ni = this.netIndex;
    const g = profileGroupAt(pou, ni, b.id);
    const t = tuneGroupAt(pou, ni, b.id);
    const isProfileBlock =
      b.kind === 'fb' &&
      (b.type_ref === 'FB_AtcProfile' || b.type_ref === 'FB_AtcPwm');
    const isProfileCfg = b.kind === 'st' && (b.params.CODE ?? '').includes('PROF.SEG[');
    const isTuner =
      (b.kind === 'fb' && TUNER_FB_TYPES.has(b.type_ref)) ||
      (b.kind === 'st' && (b.params.CODE ?? '').includes('applied :='));
    if (isTuner) return t ? 'tune' : undefined;
    if (isProfileBlock || isProfileCfg) return g && (g.profFb || g.cfg) ? 'curve' : undefined;
    if (t?.ctl?.id === b.id) return 'tune';
    if (g && (g.profFb || g.cfg)) return 'curve';
    return t ? 'tune' : undefined;
  }

  /** Ask the host to open the curve/tune editor dialog for this block. */
  private emitBlockEdit(kind: 'curve' | 'tune', b: Block): void {
    this.dispatchEvent(
      new CustomEvent(kind === 'curve' ? 'edit-curve' : 'edit-tune', {
        detail: { pou: this.pou, netIndex: this.netIndex, blockId: b.id },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private openBlockEditor(b: Block): void {
    this.selIds = new Set([b.id]);
    this.selWire = undefined;
    this.selNote = undefined;
    this.editBlockId = b.id;
    this.requestUpdate();
  }

  private onBlockDblClick(e: MouseEvent, b: Block): void {
    e.stopPropagation();
    this.openBlockEditor(b);
  }

  private onSvgDblClick(e: MouseEvent): void {
    const el = e.target as Element;
    if (el.closest?.('.fbd-block, .fbd-note-g, .fbd-label, .fbd-wire, .fbd-pin')) return;
    const stack =
      typeof document.elementsFromPoint === 'function'
        ? document.elementsFromPoint(e.clientX, e.clientY)
        : [];
    const blockEl = stack
      .map((x) => x.closest?.('.fbd-block'))
      .find((x): x is Element => !!x);
    if (blockEl) {
      const id = Number(blockEl.getAttribute('data-block'));
      const b = this.net?.blocks.find((x) => x.id === id);
      if (b) {
        this.openBlockEditor(b);
        return;
      }
    }
    if (e.target === e.currentTarget && !this.libOpen) this.libOpen = true;
  }

  /** Right-click on a block — selects it first if it wasn't selected. */
  private onBlockMenu(e: MouseEvent, b: Block): void {
    e.preventDefault();
    e.stopPropagation();
    if (!this.selIds.has(b.id)) {
      this.selIds = new Set([b.id]);
      this.selWire = undefined;
      this.selNote = undefined;
    }
    const items: CtxItem[] = [
      {
        label: 'Edit settings…',
        hint: 'dbl-click',
        title: 'open the full block editor — type, instance, parameters, pins and advanced settings',
        action: () => this.openBlockEditor(b),
      },
    ];
    if ((b.kind === 'fb' || b.kind === 'function') && this.compactPins) {
      items.push(
        b.fullpins
          ? {
              label: 'Use compact pins',
              title:
                'hide this block\'s unwired pins again — hidden inputs still read their params; enable individual pins in the block editor',
              action: () =>
                this.mutate((net) => {
                  const blk = net.blocks.find((x) => x.id === b.id);
                  if (blk) blk.fullpins = undefined;
                }),
            }
          : {
              label: 'Show all pins',
              title:
                'draw every interface pin of this block, wired or not — compact rendering hides unwired pins by default',
              action: () =>
                this.mutate((net) => {
                  const blk = net.blocks.find((x) => x.id === b.id);
                  if (blk) blk.fullpins = true;
                }),
            },
        {
          label: 'Enable pins…',
          title:
            'pick which unwired pins stay visible in compact mode — checkbox list in the block editor',
          action: () => this.openBlockEditor(b),
        },
      );
    }
    const ek = this.editKindFor(b);
    if (ek === 'curve')
      items.push(
        { sep: true },
        {
          label: 'Edit curve…',
          title: 'open the temperature-profile editor for this block',
          action: () => this.emitBlockEdit('curve', b),
        },
      );
    if (ek === 'tune')
      items.push(
        { sep: true },
        {
          label: 'Edit tune…',
          title: 'open the autotune configurator for this block',
          action: () => this.emitBlockEdit('tune', b),
        },
      );
    items.push({ sep: true });
    items.push(
      {
        label: this.selIds.size > 1 ? `Copy ${this.selIds.size} blocks` : 'Copy',
        hint: 'Ctrl+C',
        title: 'copy the selected blocks and their internal wires to the clipboard',
        action: () => this.copySel(),
      },
      {
        label: 'Duplicate',
        hint: 'Ctrl+D',
        title: 'copy and immediately paste an offset clone of the selection',
        action: () => {
          this.copySel();
          this.paste();
        },
      },
    );
    if (this.selIds.size > 1)
      items.push(
        { sep: true },
        {
          label: 'Align left edges',
          title: 'move all selected blocks to the leftmost x position',
          action: () => this.alignSel('x'),
        },
        {
          label: 'Align top edges',
          title: 'move all selected blocks to the topmost y position',
          action: () => this.alignSel('y'),
        },
      );
    items.push(
      { sep: true },
      {
        label: 'Delete',
        hint: 'Del',
        danger: true,
        title: 'delete the selected blocks and their wires — Ctrl+Z undoes',
        action: () => this.deleteSel(),
      },
    );
    showContextMenu(e.clientX, e.clientY, items);
  }

  /** Right-click on a wire — probe toggle, reconnect hint, delete. */
  private onWireMenu(e: MouseEvent, w: Wire): void {
    e.preventDefault();
    e.stopPropagation();
    this.selWire = w.id;
    this.selIds = new Set();
    this.selNote = undefined;
    this.pendingRec = undefined; // a right-press may have started a reconnect drag
    showContextMenu(e.clientX, e.clientY, [
      {
        label: w.probe ? 'Remove live probe' : 'Toggle live probe',
        hint: 'P',
        title:
          'show this wire\'s value live while running — the compiler emits a __probe field for it',
        action: () => this.toggleProbe(),
      },
      {
        label: 'Reconnect an end…',
        title: 'select the wire and drag an end dot onto another pin to re-source or re-destination it',
        disabled: true,
      },
      { sep: true },
      {
        label: 'Delete wire',
        danger: true,
        title: 'remove this wire — Ctrl+Z undoes',
        action: () => this.deleteSel(),
      },
    ]);
  }

  /** Right-click on an annotation node (comment/label/jump/return). */
  private onNoteMenu(e: MouseEvent, kind: SelNote['kind'], id: number): void {
    e.preventDefault();
    e.stopPropagation();
    this.selNote = { kind, id };
    this.selIds = new Set();
    this.selWire = undefined;
    const items: CtxItem[] = [];
    if (kind !== 'return')
      items.push({
        label: 'Edit…',
        title:
          kind === 'comment'
            ? 'change the comment text'
            : kind === 'label'
              ? 'change the label name'
              : 'change the jump target label',
        action: () => this.editNote(kind, id),
      });
    items.push(
      { sep: true },
      {
        label: 'Delete',
        hint: 'Del',
        danger: true,
        title: 'remove this annotation — Ctrl+Z undoes',
        action: () => this.deleteSel(),
      },
    );
    showContextMenu(e.clientX, e.clientY, items);
  }

  /** Right-click on a pin — in-pins offer negation, out-pins offer to
      start a wire drag from that output. */
  private onPinMenu(e: MouseEvent, b: Block, i: number, dir: 'in' | 'out'): void {
    e.preventDefault();
    e.stopPropagation();
    if (dir === 'in') {
      const neg = new Set(b.negated).has(i);
      showContextMenu(e.clientX, e.clientY, [
        {
          label: neg ? 'Remove negation' : 'Negate pin',
          title:
            'invert the signal on this input — drawn as a negation bubble; same as shift-click',
          action: () => this.toggleNegation(b, i),
        },
      ]);
      return;
    }
    /* a right-press on an out-pin already started a pending wire via
       onOutPinDown — cancel it, then offer to arm it deliberately */
    this.pending = undefined;
    const p = this.svgPt(e);
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Start wire from this pin',
        title: 'begin a wire drag from this output — release on an input pin or empty canvas',
        action: () => {
          this.pending = { block: b.id, port: i, x: p.x, y: p.y };
          this.requestUpdate();
        },
      },
    ]);
  }

  // ---- clipboard + align ----------------------------------------------

  private copySel(): void {
    const net = this.net;
    const ids = this.selIds;
    if (!net || !ids.size) return;
    const blocks = net.blocks.filter((b) => ids.has(b.id)).map((b) => structuredClone(b));
    const wires = net.wires
      .filter((w) => ids.has(w.src.block) && w.dsts.every((d) => ids.has(d.block)))
      .map((w) => structuredClone(w));
    const assocs = net.assocs.filter((a) => ids.has(a.dst.block)).map((a) => structuredClone(a));
    this.clipboard = { blocks, wires, assocs };
  }

  private paste(): void {
    const cb = this.clipboard;
    if (!cb?.blocks.length) return;
    this.mutate((net) => {
      const idMap = new Map<number, number>();
      for (const b of cb.blocks) {
        const nb = structuredClone(b);
        nb.id = nextNodeId(this.pou!);
        nb.pos = { x: nb.pos.x + 1, y: nb.pos.y + 1 };
        idMap.set(b.id, nb.id);
        net.blocks.push(nb);
      }
      for (const w of cb.wires) {
        const srcB = idMap.get(w.src.block);
        if (srcB === undefined) continue;
        const dsts = w.dsts
          .filter((d) => idMap.has(d.block))
          .map((d) => ({ block: idMap.get(d.block)!, port: d.port }));
        if (!dsts.length) continue;
        net.wires.push({
          id: nextNodeId(this.pou!),
          src: { block: srcB, port: w.src.port },
          dsts,
          ...(w.probe ? { probe: true } : {}),
        });
      }
      for (const a of cb.assocs) {
        const d = idMap.get(a.dst.block);
        if (d !== undefined) {
          net.assocs.push({ src_name: a.src_name, dst: { block: d, port: a.dst.port } });
        }
      }
      this.selIds = new Set(idMap.values());
      this.selWire = undefined;
    });
  }

  private alignSel(axis: 'x' | 'y'): void {
    if (this.selIds.size < 2) return;
    this.mutate((net) => {
      const bs = net.blocks.filter((b) => this.selIds.has(b.id));
      if (bs.length < 2) return;
      const m = Math.min(...bs.map((b) => (axis === 'x' ? b.pos.x : b.pos.y)));
      for (const b of bs) {
        b.pos = axis === 'x' ? { x: m, y: b.pos.y } : { x: b.pos.x, y: m };
      }
    });
  }

  // ---- geometry --------------------------------------------------------

  private blockSize(b: Block): { w: number; h: number } {
    const net = this.net;
    const lay = net ? this.pinLayout(b, net) : undefined;
    const sig = blockSig(b, this.pous);
    const pins = lay
      ? Math.max(lay.ins.pins.length, lay.outs.pins.length)
      : Math.max(sig.ins.length, sig.outs.length);
    const uw = b.kind === 'variable' ? 7 : 8;
    const minW = 4 * GX;
    const minH = Math.max(2 * ROW, (pins + 1) * ROW) + (hasBlockComment(b) ? COMMENT_H : 0);
    return {
      w: Math.max(minW, b.w ?? uw * GX),
      h: Math.max(minH, b.h ?? minH),
    };
  }

  /* ---- compact pin rendering ------------------------------------------
   * fb/function blocks draw only the pins that matter: wired pins,
   * pins the user explicitly enabled (`pins_show`), and — as long as
   * nothing is wired yet, or the block is small anyway — everything.
   * Hidden pins lose no meaning: unwired inputs still read `params`
   * at compile time, the block editor exposes every pin, and the
   * per-block `fullpins` flag plus the canvas-wide toggle bring them
   * back.  Pin *indexes* everywhere else in the model stay signature
   * positions — only the visual rows compact. */

  /** Blocks at or below this pin count never compact — hiding one or
      two rows saves nothing and costs discoverability. */
  private static COMPACT_MIN_PINS = 5;

  /** Is compact filtering active for this block right now? */
  private compactActive(b: Block): boolean {
    if (!this.compactPins) return false;
    if (b.kind !== 'fb' && b.kind !== 'function') return false;
    return !b.fullpins;
  }

  /** Input/output pins a block renders, in visual row order. */
  private pinLayout(b: Block, net: Network): { ins: PinRows; outs: PinRows } {
    const sig = blockSig(b, this.pous);
    const identity = (names: string[]): PinRows => {
      const pins = names.map((name, full) => ({ name, full }));
      return { pins, rowOf: new Map(pins.map((p) => [p.full, p.full])) };
    };
    /* operators: variadic growth decides visibility — never compact */
    const insNames = b.kind === 'operator' ? this.visibleIns(b, net) : sig.ins;
    if (!this.compactActive(b)) return { ins: identity(insNames), outs: identity(sig.outs) };
    const longer = Math.max(sig.ins.length, sig.outs.length);
    if (longer <= FbdCanvas.COMPACT_MIN_PINS)
      return { ins: identity(insNames), outs: identity(sig.outs) };
    const wiredIn = new Set<number>();
    const wiredOut = new Set<number>();
    for (const w of net.wires) {
      if (w.src.block === b.id) {
        const oi = outIndex(b, w.src.port, this.pous);
        if (oi >= 0) wiredOut.add(oi);
      }
      for (const d of w.dsts)
        if (d.block === b.id) {
          const di = inIndex(b, d.port, this.pous);
          if (di >= 0) wiredIn.add(di);
        }
    }
    for (const a of net.assocs)
      if (a.dst.block === b.id) {
        const di = inIndex(b, a.dst.port, this.pous);
        if (di >= 0) wiredIn.add(di);
      }
    /* fresh block exception: nothing wired yet — draw everything so
       the first wire has a pin to land on. Yields to an explicit
       pins_show: inserted blocks (HA entities) arrive pre-configured
       with exactly their primary pin(s) visible, so the fresh block
       already presents its wiring target instead of a pin wall. */
    if (!wiredIn.size && !wiredOut.size && !b.pins_show?.length)
      return { ins: identity(insNames), outs: identity(sig.outs) };
    const shown = new Set((b.pins_show ?? []).map((n) => n.toUpperCase()));
    const filter = (names: string[], wired: Set<number>): PinRows => {
      const pins: { full: number; name: string }[] = [];
      names.forEach((name, full) => {
        if (wired.has(full) || shown.has(name.toUpperCase())) pins.push({ full, name });
      });
      return { pins, rowOf: new Map(pins.map((p, row) => [p.full, row])) };
    };
    return { ins: filter(insNames, wiredIn), outs: filter(sig.outs, wiredOut) };
  }

  /** Visual row of pin `full` on block `b` — falls back to the raw
      index when the pin is hidden (cannot happen for a wired pin:
      wired pins are always visible). */
  private pinRow(
    lay: { pins: { full: number; name: string }[]; rowOf: Map<number, number> },
    full: number,
  ): number {
    return lay.rowOf.get(full) ?? full;
  }

  /** pins compact rendering hides on this block right now (in + out). */
  private hiddenPinCount(b: Block, net: Network): number {
    if (!this.compactActive(b)) return 0;
    const sig = blockSig(b, this.pous);
    const lay = this.pinLayout(b, net);
    return sig.ins.length - lay.ins.pins.length + (sig.outs.length - lay.outs.pins.length);
  }

  /** Non-empty param literal occupying input pin `i`, if any — such a
      pin is driven by a constant, so wires must not land on it (the
      lowerer ignores params on wired pins anyway). */
  private pinParam(b: Block, i: number): string | undefined {
    for (const [k, v] of Object.entries(b.params)) {
      if (v.trim() && inIndex(b, k, this.pous ?? []) === i) {
        /* a live wire on the pin wins over the stale literal */
        const wired = this.net?.wires.some((w) =>
          w.dsts.some(
            (d) => d.block === b.id && inIndex(b, d.port, this.pous ?? []) === i,
          ),
        );
        return wired ? undefined : v;
      }
    }
    return undefined;
  }

  private inPinPos(b: Block, i: number): { x: number; y: number } {
    const net = this.net;
    const row = net ? this.pinRow(this.pinLayout(b, net).ins, i) : i;
    return { x: b.pos.x * GX, y: b.pos.y * GX + ROW + row * ROW + ROW / 2 };
  }

  private outPinPos(b: Block, i: number): { x: number; y: number } {
    const net = this.net;
    const row = net ? this.pinRow(this.pinLayout(b, net).outs, i) : i;
    const { w } = this.blockSize(b);
    return { x: b.pos.x * GX + w, y: b.pos.y * GX + ROW + row * ROW + ROW / 2 };
  }

  /** Visible input pin count — variadic ops grow past their base arity. */
  private visibleIns(b: Block, net: Network): string[] {
    const sig = blockSig(b, this.pous);
    if (b.kind !== 'operator') return sig.ins;
    let maxIdx = opRequiredIns(b.type_ref) - 1;
    for (const w of net.wires)
      for (const d of w.dsts)
        if (d.block === b.id) maxIdx = Math.max(maxIdx, inIndex(b, d.port, this.pous));
    for (const a of net.assocs)
      if (a.dst.block === b.id) maxIdx = Math.max(maxIdx, inIndex(b, a.dst.port, this.pous));
    const ins = [...sig.ins];
    while (ins.length <= maxIdx + 1) ins.push(`IN${ins.length}`);
    return ins;
  }

  // ---- validation (client-side subset) ---------------------------------

  validate(): string[] {
    const net = this.net;
    if (!net) return [];
    const out: string[] = [];
    const byId = new Map(net.blocks.map((b) => [b.id, b]));
    const dstTaken = new Set<string>();
    const paramTaken = new Set<string>();
    for (const w of net.wires) {
      if (!byId.has(w.src.block)) out.push(`wire ${w.id}: missing src block ${w.src.block}`);
      for (const d of w.dsts) {
        const b = byId.get(d.block);
        if (!b) {
          out.push(`wire ${w.id}: missing dst block ${d.block}`);
          continue;
        }
        const idx = inIndex(b, d.port, this.pous);
        if (idx < 0) out.push(`wire ${w.id}: bad dst pin ${portLabel(d.port)} on b${d.block}`);
        const key = `${d.block}:${idx}`;
        if (dstTaken.has(key)) out.push(`b${d.block}: in-pin ${idx} driven twice`);
        dstTaken.add(key);
      }
    }
    for (const a of net.assocs) {
      const b = byId.get(a.dst.block);
      if (!b) continue;
      dstTaken.add(`${a.dst.block}:${inIndex(b, a.dst.port, this.pous)}`);
    }
    for (const b of net.blocks) {
      for (const k of Object.keys(b.params)) paramTaken.add(`${b.id}:${inIndex(b, k, this.pous)}`);
      if (b.kind === 'variable' && !b.name && !b.at)
        out.push(`b${b.id}: variable has no name or %location`);
      if (b.kind === 'operator' || b.kind === 'fb' || b.kind === 'function' || b.kind === 'st') {
        const ins = b.kind === 'operator' ? this.visibleIns(b, net) : blockSig(b, this.pous).ins;
        ins.forEach((_, i) => {
          if (b.kind === 'operator' && i >= opRequiredIns(b.type_ref)) return;
          // User/library FB inputs are optional by contract: an unbound
          // pin holds its blob value (fbd-lower), so only builtin FBs
          // and inline `st` pins are required to be driven.
          if ((b.kind === 'fb' || b.kind === 'function') && !builtinFbSig(b.type_ref)) return;
          if (!dstTaken.has(`${b.id}:${i}`) && !paramTaken.has(`${b.id}:${i}`)) {
            out.push(`b${b.id} ${b.type_ref || b.kind}: input ${ins[i] ?? i} unconnected`);
          }
        });
      }
    }
    // algebraic cycle check (edges into FB blocks may be legal feedback)
    const adj = new Map<number, number[]>();
    const indeg = new Map<number, number>();
    const addEdge = (u: number, v: number) => {
      const t = byId.get(v);
      if (t?.kind === 'fb' || !byId.has(u) || !byId.has(v)) return;
      // a device block may wire its own pins (AI→AO on one terminal) —
      // each pin aliases a distinct located var, no ordering cycle
      if (u === v && t?.kind === 'device') return;
      adj.set(u, [...(adj.get(u) ?? []), v]);
      indeg.set(v, (indeg.get(v) ?? 0) + 1);
    };
    for (const w of net.wires) for (const d of w.dsts) addEdge(w.src.block, d.block);
    for (const a of net.assocs) {
      const src = net.blocks.find((b) => b.name === a.src_name || b.instance === a.src_name);
      if (src) addEdge(src.id, a.dst.block);
    }
    const q = net.blocks.filter((b) => !indeg.get(b.id)).map((b) => b.id);
    let seen = 0;
    while (q.length) {
      const u = q.pop()!;
      seen++;
      for (const v of adj.get(u) ?? []) {
        indeg.set(v, indeg.get(v)! - 1);
        if (indeg.get(v) === 0) q.push(v);
      }
    }
    if (seen < net.blocks.length) out.push('algebraic cycle detected');
    return out;
  }

  // ---- events ----------------------------------------------------------

  private svgPt(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const el = this.querySelector('svg') as SVGSVGElement | null;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    if (r.width && r.height) {
      try {
        const m = el.getScreenCTM?.();
        if (m) {
          const inv = m.inverse();
          return {
            x: inv.a * e.clientX + inv.c * e.clientY + inv.e,
            y: inv.b * e.clientX + inv.d * e.clientY + inv.f,
          };
        }
      } catch {
        /* fall through */
      }
    }
    if (!r.width || !r.height) {
      return {
        x: (e.clientX - r.left) / this.vb.s + this.vb.x,
        y: (e.clientY - r.top) / this.vb.s + this.vb.y,
      };
    }
    const vw = 1200 / this.vb.s;
    const vh = 700 / this.vb.s;
    return {
      x: this.vb.x + ((e.clientX - r.left) / r.width) * vw,
      y: this.vb.y + ((e.clientY - r.top) / r.height) * vh,
    };
  }

  private svgScale(): { x: number; y: number } {
    const el = this.querySelector('svg') as SVGSVGElement | null;
    if (!el) return { x: 1, y: 1 };
    try {
      const m = el.getScreenCTM?.();
      if (m && m.a && m.d) return { x: 1 / m.a, y: 1 / m.d };
    } catch {
      /* fall through */
    }
    const r = el.getBoundingClientRect();
    return { x: 1200 / this.vb.s / r.width, y: 700 / this.vb.s / r.height };
  }

  private onKey = (e: KeyboardEvent): void => {
    // shortcuts must not eat keystrokes typed into palette/pin/param fields
    const t = e.target as HTMLElement | null;
    if (
      t &&
      (t.tagName === 'INPUT' ||
        t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' ||
        t.isContentEditable)
    )
      return;
    const mod = e.ctrlKey || e.metaKey;
    if (
      (e.key === 'Delete' || e.key === 'Backspace') &&
      (this.selIds.size || this.selWire !== undefined || this.selNote !== undefined)
    ) {
      this.deleteSel();
      e.preventDefault();
    } else if (e.key === 'Escape') {
      this.pending = undefined;
      this.pendingRec = undefined;
      this.placing = undefined;
      this.wirePick = undefined;
      this.editBlockId = undefined;
      this.haDlg = undefined;
      this.libOpen = false;
      this.libCast = false;
      this.selIds = new Set();
      this.selWire = undefined;
      this.selNote = undefined;
    } else if ((e.key === 'b' || e.key === 'B') && !this.devDlg) {
      this.toggleLib();
      e.preventDefault();
    } else if ((e.key === 'p' || e.key === 'P') && this.selWire !== undefined) {
      this.toggleProbe();
      e.preventDefault();
    } else if (mod && e.key === 'z' && !e.shiftKey) {
      this.undo();
      e.preventDefault();
    } else if (mod && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) {
      this.redo();
      e.preventDefault();
    } else if (mod && e.key === 'c') {
      this.copySel();
      e.preventDefault();
    } else if (mod && e.key === 'v') {
      this.paste();
      e.preventDefault();
    } else if (mod && e.key === 'd') {
      this.copySel();
      this.paste();
      e.preventDefault();
    } else if (mod && e.key === 'a') {
      this.selIds = new Set(this.net?.blocks.map((b) => b.id));
      e.preventDefault();
    }
  };

  private onBlockDown(e: PointerEvent, b: Block): void {
    hideBlockDoc();
    if (this.pending || e.button !== 0) return;
    if (e.shiftKey) {
      const s = new Set(this.selIds);
      if (s.has(b.id)) s.delete(b.id);
      else s.add(b.id);
      this.selIds = s;
      e.stopPropagation();
      return;
    }
    if (!this.selIds.has(b.id)) this.selIds = new Set([b.id]);
    this.selWire = undefined;
    const p = this.svgPt(e);
    const starts = new Map<number, { x: number; y: number }>();
    for (const id of this.selIds) {
      const bb = this.net?.blocks.find((x) => x.id === id);
      if (bb) starts.set(id, { x: bb.pos.x, y: bb.pos.y });
    }
    this.drag = {
      anchor: b.id,
      starts,
      dx: p.x - b.pos.x * GX,
      dy: p.y - b.pos.y * GX,
      moved: false,
    };
    try {
      (e.target as Element).setPointerCapture?.(e.pointerId);
    } catch {
      /* synthetic events */
    }
    e.stopPropagation();
  }

  private onResizeDown(e: PointerEvent, b: Block): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    this.selIds = new Set([b.id]);
    this.selWire = undefined;
    this.selNote = undefined;
    const { w, h } = this.blockSize(b);
    const p = this.svgPt(e);
    this.resize = {
      id: b.id,
      sx: p.x,
      sy: p.y,
      startW: w,
      startH: h,
      moved: false,
    };
    try {
      (e.target as Element).setPointerCapture?.(e.pointerId);
    } catch {
      /* synthetic events */
    }
  }

  private onOutPinDown(e: PointerEvent, b: Block, i: number): void {
    /* the drag captures the pointer, so the block's pointerleave never
       fires — without this the doc card of the source block stays open
       for the whole drag, covering exactly the pins the user aims at */
    hideBlockDoc();
    const p = this.svgPt(e);
    this.pending = { block: b.id, port: i, x: p.x, y: p.y };
    try {
      (e.target as Element).setPointerCapture?.(e.pointerId);
    } catch {
      /* synthetic events */
    }
    e.stopPropagation();
  }

  private onInPinUp(e: PointerEvent, b: Block, i: number): void {
    if (!this.pending) return;
    e.stopPropagation();
    this.completeWire(b, i);
  }

  /** Connect the pending out-pin to input pin `i` of block `b`. */
  private completeWire(b: Block, i: number): void {
    const pend = this.pending;
    if (!pend) return;
    if (pend.block === b.id && pend.port === i) return;
    /* pin already holds a param literal — refuse the drop but keep the
       pending wire armed so the user can land it on another pin */
    if (this.pinParam(b, i) !== undefined) return;
    this.mutate((net) => {
      const dst = { block: b.id, port: i as PortSel };
      const src = net.blocks.find((x) => x.id === pend.block);
      const sel: PortSel =
        src &&
        (src.kind === 'fb' ||
          src.kind === 'function' ||
          src.kind === 'device' ||
          src.kind === 'st')
          ? (blockSig(src, this.pous).outs[pend.port] ?? pend.port)
          : pend.port;
      const existing = net.wires.find(
        (w) => w.src.block === pend.block && samePort(w.src.port, sel),
      );
      if (existing) existing.dsts.push(dst);
      else
        net.wires.push({
          id: nextNodeId(this.pou!),
          src: { block: pend.block, port: sel },
          dsts: [dst],
        });
    });
    this.pending = undefined;
  }

  // ---- wire-end reconnect ----------------------------------------------

  /** Begin dragging a wire endpoint (src out-pin or one dst in-pin). */
  private onWireEndDown(e: PointerEvent, w: Wire, end: 'src' | 'dst', di: number): void {
    e.stopPropagation();
    hideBlockDoc();
    const p = this.svgPt(e);
    this.pendingRec = { wire: w.id, end, di, x: p.x, y: p.y };
    try {
      (e.target as Element).setPointerCapture?.(e.pointerId);
    } catch {
      /* synthetic events */
    }
  }

  /** Resolve a pending reconnect drop onto an in-pin (dst end) or
      out-pin (src end) via hit-testing, like pending-wire drops. */
  private completeRec(e: PointerEvent): void {
    const rec = this.pendingRec;
    if (!rec) return;
    this.pendingRec = undefined;
    const stack =
      typeof document.elementsFromPoint === 'function'
        ? document.elementsFromPoint(e.clientX, e.clientY)
        : [];
    const want = rec.end === 'dst' ? '.fbd-pin.in' : '.fbd-pin.out';
    const pinEl = stack
      .map((el) => el.closest?.(want))
      .find((el): el is Element => !!el);
    if (!pinEl) return;
    const net = this.net;
    const b = net?.blocks.find((x) => x.id === Number(pinEl.getAttribute('data-node')));
    const i = Number(pinEl.getAttribute('data-pin'));
    if (!net || !b || !Number.isInteger(i)) return;
    const w = net.wires.find((x) => x.id === rec.wire);
    if (!w) return;
    if (rec.end === 'dst') {
      const d = w.dsts[rec.di];
      if (!d || (d.block === b.id && d.port === i)) return;
      if (this.pinParam(b, i) !== undefined) return; // occupied by a param literal
      this.mutate((n) => {
        const nw = n.wires.find((x) => x.id === rec.wire);
        if (!nw || rec.di >= nw.dsts.length) return;
        nw.dsts.splice(rec.di, 1);
        if (!nw.dsts.length) n.wires = n.wires.filter((x) => x.id !== rec.wire);
        /* push onto a same-src wire or create one — same rule as
           completeWire so fan-out stays merged */
        const srcBlk = n.blocks.find((x) => x.id === w.src.block);
        const sel: PortSel =
          srcBlk &&
          (srcBlk.kind === 'fb' || srcBlk.kind === 'function' || srcBlk.kind === 'device' || srcBlk.kind === 'st')
            ? (blockSig(srcBlk, this.pous).outs[outIndex(srcBlk, w.src.port, this.pous)] ?? w.src.port)
            : w.src.port;
        const existing = n.wires.find(
          (x) => x.src.block === w.src.block && samePort(x.src.port, sel),
        );
        if (existing) existing.dsts.push({ block: b.id, port: i });
        else
          n.wires.push({
            id: nextNodeId(this.pou!),
            src: { block: w.src.block, port: sel },
            dsts: [{ block: b.id, port: i }],
          });
      });
    } else {
      /* src end: new src block's out-pin i */
      if (w.src.block === b.id) return;
      this.mutate((n) => {
        const nw = n.wires.find((x) => x.id === rec.wire);
        if (!nw) return;
        const dsts = nw.dsts;
        n.wires = n.wires.filter((x) => x.id !== rec.wire);
        const nb = n.blocks.find((x) => x.id === b.id);
        const sel: PortSel =
          nb &&
          (nb.kind === 'fb' || nb.kind === 'function' || nb.kind === 'device' || nb.kind === 'st')
            ? (blockSig(nb, this.pous).outs[i] ?? i)
            : i;
        const existing = n.wires.find(
          (x) => x.src.block === b.id && samePort(x.src.port, sel),
        );
        if (existing) {
          for (const d of dsts) {
            if (!existing.dsts.some((e2) => e2.block === d.block && samePort(e2.port, d.port)))
              existing.dsts.push(d);
          }
        } else {
          n.wires.push({
            id: nextNodeId(this.pou!),
            src: { block: b.id, port: sel },
            dsts,
          });
        }
      });
    }
  }

  private onPinClick(e: MouseEvent, b: Block, i: number): void {
    if (!e.shiftKey) return;
    e.stopPropagation();
    this.toggleNegation(b, i);
  }

  private toggleNegation(b: Block, i: number): void {
    this.mutate((net) => {
      const blk = net.blocks.find((x) => x.id === b.id);
      if (!blk) return;
      const s = new Set(blk.negated);
      if (s.has(i)) s.delete(i);
      else s.add(i);
      blk.negated = [...s].sort((a, b2) => a - b2);
    });
  }

  private onSvgMove(e: PointerEvent): void {
    if (this.pan) {
      const k = this.svgScale();
      this.vb = {
        ...this.vb,
        x: this.pan.vx - (e.clientX - this.pan.sx) * k.x,
        y: this.pan.vy - (e.clientY - this.pan.sy) * k.y,
      };
      return;
    }
    const p = this.svgPt(e);
    if (this.resize) {
      const r = this.resize;
      const b = this.net?.blocks.find((x) => x.id === r.id);
      if (!b) return;
      const w = Math.max(4 * GX, Math.round((r.startW + (p.x - r.sx)) / GX) * GX);
      const h = Math.max(2 * ROW, Math.round((r.startH + (p.y - r.sy)) / GX) * GX);
      if (w !== r.startW || h !== r.startH) {
        if (!r.moved) this.snapshot();
        r.moved = true;
        b.w = w;
        b.h = h;
        this.requestUpdate();
      }
      return;
    }
    if (this.marquee) {
      this.marquee = { ...this.marquee, x1: p.x, y1: p.y };
      return;
    }
    if (this.pending) {
      this.pending = { ...this.pending, x: p.x, y: p.y };
      return;
    }
    if (this.pendingRec) {
      this.pendingRec = { ...this.pendingRec, x: p.x, y: p.y };
      return;
    }
    const d = this.drag;
    if (!d) return;
    const net = this.net;
    const a = d.starts.get(d.anchor);
    if (!net || !a) return;
    const ddx = Math.round((p.x - d.dx) / GX) - a.x;
    const ddy = Math.round((p.y - d.dy) / GX) - a.y;
    if (!ddx && !ddy) return;
    if (!d.moved) this.snapshot();
    d.moved = true;
    for (const [id, s] of d.starts) {
      const bb = net.blocks.find((x) => x.id === id);
      if (bb) bb.pos = { x: s.x + ddx, y: s.y + ddy };
    }
    this.requestUpdate();
  }

  private onSvgUp(e: PointerEvent): void {
    if (this.pan) {
      this.pan = undefined;
      return;
    }
    if (this.resize) {
      const r = this.resize;
      this.resize = undefined;
      if (r.moved) {
        this.emitChange();
        this.requestUpdate();
      }
      return;
    }
    if (this.pendingRec) {
      this.completeRec(e);
      return;
    }
    const m = this.marquee;
    if (m) {
      this.marquee = undefined;
      const net = this.net;
      /* tiny box = plain click: annotation placement mode drops a
         node here; otherwise a click clears transient selections */
      const tiny = Math.abs(m.x1 - m.x0) + Math.abs(m.y1 - m.y0) < 6;
      if (net && tiny && this.placing) {
        this.placeNote(this.svgPt(e));
        return;
      }
      if (net && tiny) {
        /* plain click on empty canvas — deselect like a zero-area
           marquee did before */
        this.selIds = new Set();
        this.selWire = undefined;
        this.selNote = undefined;
        return;
      }
      if (net) {
        const x0 = Math.min(m.x0, m.x1);
        const x1 = Math.max(m.x0, m.x1);
        const y0 = Math.min(m.y0, m.y1);
        const y1 = Math.max(m.y0, m.y1);
        const hit = net.blocks
          .filter((b) => {
            const { w, h } = this.blockSize(b);
            const bx = b.pos.x * GX;
            const by = b.pos.y * GX;
            return bx < x1 && bx + w > x0 && by < y1 && by + h > y0;
          })
          .map((b) => b.id);
        this.selIds = m.additive ? new Set([...this.selIds, ...hit]) : new Set(hit);
        this.selWire = undefined;
        this.selNote = undefined;
      }
      return;
    }
    if (this.pending) {
      /* pointer capture retargets pointerup to the out-pin, so the in-pin's
         own handler never sees drag releases — resolve the drop target here
         by hit-testing the release point instead */
      const pend = this.pending;
      /* elementsFromPoint is missing in some DOM impls (jsdom) — fall back
         to the legacy direct pin handler, which still fires there */
      const stack =
        typeof document.elementsFromPoint === 'function'
          ? document.elementsFromPoint(e.clientX, e.clientY)
          : [];
      const pinEl = stack
        .map((el) => el.closest?.('.fbd-pin.in'))
        .find((el): el is Element => !!el);
      if (pinEl) {
        const net = this.net;
        const b = net?.blocks.find((x) => x.id === Number(pinEl.getAttribute('data-node')));
        const i = Number(pinEl.getAttribute('data-pin'));
        if (b && Number.isInteger(i)) {
          this.completeWire(b, i);
        } else {
          this.pending = undefined;
        }
        return;
      }
      /* released over the same out-pin: keep pending so a following click
         on an input completes the wire (click-click wiring) */
      const sameOut = stack
        .map((el) => el.closest?.('.fbd-pin.out'))
        .find((el): el is Element => !!el);
      if (
        sameOut &&
        Number(sameOut.getAttribute('data-node')) === pend.block &&
        Number(sameOut.getAttribute('data-pin')) === pend.port
      ) {
        return;
      }
      /* released over empty canvas: arm the block picker so the
         wire can land on a freshly placed block (event triggers,
         coils, any consumer) — the standard FBD drop-to-function
         gesture */
      const srcBlk = this.net?.blocks.find((x) => x.id === pend.block);
      if (srcBlk) {
        const p = this.svgPt(e);
        const net = this.net!;
        const sig = blockSig(srcBlk, this.pous);
        const oi = outIndex(srcBlk, pend.port, this.pous);
        const sel: PortSel =
          srcBlk.kind === 'fb' || srcBlk.kind === 'function' ||
          srcBlk.kind === 'device' || srcBlk.kind === 'st'
            ? (sig.outs[oi] ?? pend.port)
            : pend.port;
        const ty =
          (this.inf ?? inferNetwork(net, this.pou!, this.pous)).pin.get(
            `${srcBlk.id}:out:${oi}`,
          ) ?? { k: 'unknown' } as Ty;
        this.wirePick = {
          srcBlock: srcBlk.id,
          srcPort: sel,
          gx: Math.round(p.x / GX),
          gy: Math.round(p.y / GX),
          ty,
        };
        this.libOpen = true; // pop the library for the pick
      }
      this.pending = undefined;
      return;
    }
    const d = this.drag;
    if (!d) return;
    this.drag = undefined;
    if (d.moved) {
      this.emitChange();
      this.requestUpdate();
    }
    void e;
  }

  private onSvgDown(e: PointerEvent): void {
    const onBg = e.target === e.currentTarget || (e.target as Element).tagName === 'rect';
    if (!onBg) return;
    if (e.button === 1 || (e.button === 0 && (e.ctrlKey || e.metaKey))) {
      this.pan = { sx: e.clientX, sy: e.clientY, vx: this.vb.x, vy: this.vb.y };
      this.selIds = new Set();
      this.selWire = undefined;
    } else if (e.button === 0) {
      const p = this.svgPt(e);
      this.marquee = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, additive: e.shiftKey };
      try {
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      } catch {
        /* synthetic events */
      }
    }
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const p = this.svgPt(e);
    const ns = Math.min(3, Math.max(0.3, this.vb.s * (e.deltaY < 0 ? 1.1 : 0.9)));
    this.vb = {
      s: ns,
      x: p.x - (p.x - this.vb.x) * (this.vb.s / ns),
      y: p.y - (p.y - this.vb.y) * (this.vb.s / ns),
    };
  }

  /** Zoom about the viewport center (toolbar −/+ buttons). */
  private zoomBy(f: number): void {
    const ns = Math.min(3, Math.max(0.3, this.vb.s * f));
    const cx = this.vb.x + 1200 / this.vb.s / 2;
    const cy = this.vb.y + 700 / this.vb.s / 2;
    this.vb = {
      s: ns,
      x: cx - (cx - this.vb.x) * (this.vb.s / ns),
      y: cy - (cy - this.vb.y) * (this.vb.s / ns),
    };
  }

  /** Fit the network's content bbox in the viewport. */
  private zoomFit(): void {
    const net = this.net;
    if (!net || !net.blocks.length) {
      this.vb = { x: -20, y: -20, s: 1 };
      return;
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const grow = (x: number, y: number): void => {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y);
      x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    };
    for (const b of net.blocks) {
      grow(b.pos.x * GX, b.pos.y * GX);
      grow(b.pos.x * GX + 180, b.pos.y * GX + 120);
    }
    for (const c of net.comments) grow(c.pos.x * GX, c.pos.y * GX + 40);
    for (const l of net.labels) grow(l.pos.x * GX, l.pos.y * GX);
    const w = Math.max(1, x1 - x0) + 80;
    const h = Math.max(1, y1 - y0) + 80;
    const s = Math.min(3, Math.max(0.3, Math.min(1200 / w, 700 / h)));
    const cx = x0 - 40 + w / 2;
    const cy = y0 - 40 + h / 2;
    this.vb = { s, x: cx - 1200 / s / 2, y: cy - 700 / s / 2 };
  }

  // ---- render ----------------------------------------------------------

  render(): TemplateResult {
    this.syncNet();
    const net = this.net;
    if (!this.pou || !net) return html`<div class="fbd-canvas-empty">no network</div>`;
    const vb = this.vb;
    this.inf = inferNetwork(net, this.pou, this.pous);
    return html`
      <div class="fbd-canvas">
        ${this.paletteSvg()}
        <svg
          tabindex="0"
          viewBox="${vb.x} ${vb.y} ${1200 / vb.s} ${700 / vb.s}"
          preserveAspectRatio="xMinYMin meet"
          @pointerdown=${this.onSvgDown}
          @pointermove=${this.onSvgMove}
          @pointerup=${this.onSvgUp}
          @wheel=${this.onWheel}
          @dblclick=${this.onSvgDblClick}
          @contextmenu=${(e: MouseEvent) => this.onCanvasMenu(e)}
        >
          ${net.comments.map((c) => {
            const ed =
              this.editingNote?.kind === 'comment' && this.editingNote.id === c.id;
            return svg`<g class="fbd-note-g ${this.selNote?.kind === 'comment' && this.selNote.id === c.id ? 'sel' : ''}"
                transform="translate(${c.pos.x * GX} ${c.pos.y * GX})"
                @pointerdown=${(e: PointerEvent) => this.onNoteDown(e, 'comment', c.id)}
                @dblclick=${() => this.editNote('comment', c.id)}
                @contextmenu=${(e: MouseEvent) => this.onNoteMenu(e, 'comment', c.id)}>
              <rect class="fbd-note" width="180" height="40"></rect>
              ${ed
                ? this.noteEditSvg(c.text, 176, 30)
                : svg`<text class="fbd-note-text" x="4" y="14">${c.text}</text>`}
            </g>`;
          })}
          ${net.labels.map((l) => {
            const ed = this.editingNote?.kind === 'label' && this.editingNote.id === l.id;
            return ed
              ? svg`<g transform="translate(${l.pos.x * GX} ${l.pos.y * GX - 15})">${this.noteEditSvg(l.name, 150, 20)}</g>`
              : svg`<text class="fbd-label ${this.selNote?.kind === 'label' && this.selNote.id === l.id ? 'sel' : ''}"
                x="${l.pos.x * GX}" y="${l.pos.y * GX}"
                @pointerdown=${(e: PointerEvent) => this.onNoteDown(e, 'label', l.id)}
                @dblclick=${() => this.editNote('label', l.id)}
                @contextmenu=${(e: MouseEvent) => this.onNoteMenu(e, 'label', l.id)}>${l.name}:</text>`;
          })}
          ${net.jumps.map((j) => {
            const ed = this.editingNote?.kind === 'jump' && this.editingNote.id === j.id;
            return ed
              ? svg`<g transform="translate(${j.pos.x * GX} ${j.pos.y * GX - 15})">${this.noteEditSvg(j.target, 150, 20)}</g>`
              : svg`<text class="fbd-label ${this.selNote?.kind === 'jump' && this.selNote.id === j.id ? 'sel' : ''}"
                x="${j.pos.x * GX}" y="${j.pos.y * GX}"
                @pointerdown=${(e: PointerEvent) => this.onNoteDown(e, 'jump', j.id)}
                @dblclick=${() => this.editNote('jump', j.id)}
                @contextmenu=${(e: MouseEvent) => this.onNoteMenu(e, 'jump', j.id)}>→ ${j.target}</text>`;
          })}
          ${net.returns.map(
            (r) =>
              svg`<text class="fbd-label ${this.selNote?.kind === 'return' && this.selNote.id === r.id ? 'sel' : ''}"
                x="${r.pos.x * GX}" y="${r.pos.y * GX}"
                @pointerdown=${(e: PointerEvent) => this.onNoteDown(e, 'return', r.id)}
                @contextmenu=${(e: MouseEvent) => this.onNoteMenu(e, 'return', r.id)}>RET</text>`,
          )}
          ${net.blocks.length === 0 && !net.wires.length
            ? svg`<g class="fbd-emptyhint" transform="translate(60 60)">
                <text class="fbd-emptyhint-t" x="0" y="0">empty network — double-click or press B to add a block</text>
                <text class="fbd-emptyhint-t" x="0" y="22">wire by dragging from a round pin to another pin</text>
                <text class="fbd-emptyhint-t" x="0" y="44">inputs/outputs: Devices &amp; I/O in the library — one click, addresses auto-allocated</text>
                ${(this.haInstances ?? []).length
                  ? svg`<text class="fbd-emptyhint-t" x="0" y="66">right-click → Home Assistant signal… for lights, switches, sensors</text>`
                  : nothing}
              </g>`
            : nothing}
          ${net.wires.map((w) => this.wireSvg(w, net))}
          ${net.blocks.map((b) => this.blockSvg(b, net))}
          ${this.wireHandlesSvg(net)}
          ${this.resizeHandleSvg(net)}
          ${this.pending ? this.pendingSvg(net) : nothing}
          ${this.pendingRec ? this.pendingRecSvg(net) : nothing}
          ${this.marquee ? this.marqueeSvg() : nothing}
        </svg>
        <div class="fbd-status">
          ${this.placing
            ? html`<span class="fbd-note-warn"
                >placing ${this.placing} — click the canvas (Esc cancels)</span
              >`
            : nothing}
          ${this.selNote
            ? html`<span class="plc-dim"
                >${this.selNote.kind} #${this.selNote.id} — dbl-click edits, Del removes</span
              >`
            : nothing}
          ${this.selWire !== undefined
            ? html`<span class="plc-dim"
                >wire #${this.selWire} — Del removes · P probe · drag end dots to reconnect</span
              >`
            : nothing}
          ${(() => {
            const issues = this.validateIssues();
            const errs = issues.filter((i) => i.severity === 'error').length;
            const warns = issues.length - errs;
            if (!issues.length)
              return html`<span class="plc-dim"
                >ok · drag pin→pin = wire · drag bg = box select · ctrl/middle-drag = pan
                · ? = shortcuts</span
              >`;
            return html`<span class=${errs ? 'fbd-warn' : 'fbd-note-warn'}
              >${errs} error${errs === 1 ? '' : 's'}${warns
                ? `, ${warns} warning${warns === 1 ? '' : 's'}`
                : ''}: ${issues[0]!.message}${issues.length > 1 ? ' …' : ''}</span
            >`;
          })()}
        </div>
        ${this.selProps()}
        ${this.editBlockId !== undefined ? this.blockEditDialog() : nothing}
        ${this.devDlg ? this.deviceWizard() : nothing}
        ${this.haDlg ? this.haWizard() : nothing}
      </div>
    `;
  }

  /** "Add device" wizard — terminal catalog, channel kind/count/type,
      base address, PDO endpoint. */
  private deviceWizard(): TemplateResult {
    const f = this.devForm ?? {
      name: 'EK1108',
      channel: 'DI' as const,
      count: 8,
      ty: 'BOOL',
      pitch: 0,
      base: 0,
      endpoint: '',
    };
    const setF = (patch: Partial<DeviceForm>) => {
      this.devForm = { ...f, ...patch };
      this.requestUpdate();
    };
    const editF = (patch: Partial<DeviceForm>) => setF({ ...patch, discovered: undefined });
    const discovered = (this.discoveredDevices ?? []).filter((spec) => spec.endpoint);
    const digital = f.channel === 'DI' || f.channel === 'DO';
    const region = f.channel === 'DO' || f.channel === 'AO' ? '%Q' : '%I';
    const width = digital ? 'X' : 'D';
    const preview = this.devicePins(f).slice(0, 4);
    /* bytes the channel group occupies in the image */
    const need = digital ? Math.ceil(f.count / 8) : f.count * Math.max(1, f.pitch || 4);
    const bindings = this.ioBindings ?? [];
    const autoBase = nextFreeBaseFor(bindings, region === '%I' ? 'I' : 'Q', need);
    const spec = terminalSpec(f.part ?? f.name);
    const usedEndpoints = new Set(
      (this.pous ?? []).flatMap((p) =>
        p.networks.flatMap((n) => n.blocks.filter((b) => b.kind === 'device' && b.endpoint).map((b) => b.endpoint!)),
      ),
    );
    const collision =
      bindings.some((b) => {
        const m = /^%([IQM])([XBWDL])(\d+)/.exec(b.at);
        if (!m || m[1] !== (region === '%I' ? 'I' : 'Q')) return false;
        const byte = parseInt(m[3]!, 10);
        const sz = Math.max(1, typeSize(b.type));
        return byte < f.base + need && f.base < byte + sz;
      });
    return html`
      <div class="fbd-devdlg" @pointerdown=${(e: Event) => e.stopPropagation()}>
        <div class="fbd-devdlg-box">
          <b>Add device / terminal</b>
          <label>terminal
            <select class="fbd-in" .value=${f.discovered ? `~${f.discovered}` : (f.part ?? '')}
              @change=${(e: Event) => {
                const sel = (e.target as HTMLSelectElement).value;
                if (sel.startsWith('~')) {
                  const endpoint = sel.slice(1);
                  const spec = discovered.find((s) => s.endpoint === endpoint);
                  if (!spec) return;
                  setF({
                    ...this.seedDiscoveredForm(spec),
                    discovered: spec.endpoint,
                    part: undefined,
                  });
                  return;
                }
                const t = sel ? terminalSpec(sel) : undefined;
                if (!t) { setF({ part: undefined, discovered: undefined }); return; }
                const g = t.groups[0]!;
                setF({
                  part: t.part,
                  discovered: undefined,
                  name: t.part,
                  channel: g.channel,
                  count: g.count,
                  ty: g.ty,
                  pitch: g.pitch || (g.channel === 'AI' || g.channel === 'AO' ? 4 : 0),
                  endpoint: t.pdoKey ? suggestEndpoint(t.pdoKey, usedEndpoints) : '',
                });
              }}>
              ${discovered.length
                ? html`<optgroup label="auto-discovered">
                    ${discovered.map(
                      (spec) => html`<option value=${`~${spec.endpoint}`} ?disabled=${this.endpointUsed(spec.endpoint)}>
                        ${spec.type_ref} · ${spec.endpoint}
                      </option>`,
                    )}
                  </optgroup>`
                : nothing}
              <option value="">custom…</option>
              <optgroup label="terminal catalog">
                ${TERMINALS.map((t) => html`<option value=${t.part}>${t.label}</option>`)}
              </optgroup>
            </select></label>
          <label>name <input class="fbd-in" .value=${f.name}
            @change=${(e: Event) => editF({ name: (e.target as HTMLInputElement).value })} /></label>
          <label>channels
            <select class="fbd-in" .value=${f.channel}
              @change=${(e: Event) => {
                const c = (e.target as HTMLSelectElement).value as DeviceForm['channel'];
                const digital2 = c === 'DI' || c === 'DO';
                editF({
                  channel: c,
                  ty: digital2 ? 'BOOL' : (spec && (c === 'AI' || c === 'AO') ? 'INT' : 'REAL'),
                  pitch: digital2 ? 0 : (spec && (c === 'AI' || c === 'AO') ? 2 : 4),
                });
              }}>
              <option value="DI">digital in (device → logic, %I)</option>
              <option value="DO">digital out (logic → device, %Q)</option>
              <option value="AI">analog in (device → logic, %I)</option>
              <option value="AO">analog out (logic → device, %Q)</option>
            </select></label>
          <label>count <input class="fbd-in num" type="number" min="1" max="64" .value=${f.count}
            @change=${(e: Event) => editF({ count: Math.max(1, Math.min(64, Number((e.target as HTMLInputElement).value) || 1)) })} /></label>
          <label>type
            <select class="fbd-in" .value=${f.ty}
              @change=${(e: Event) => editF({ ty: (e.target as HTMLSelectElement).value })}>
              ${['BOOL', 'SINT', 'INT', 'DINT', 'USINT', 'UINT', 'UDINT', 'REAL', 'LREAL'].map(
                (t) => html`<option value=${t}>${t}</option>`,
              )}
            </select></label>
          ${digital
            ? nothing
            : html`<label>pitch (B/ch) <input class="fbd-in num" type="number" min="1" max="8" .value=${f.pitch || 4}
                @change=${(e: Event) => editF({ pitch: Math.max(1, Number((e.target as HTMLInputElement).value) || 4) })} /></label>`}
          <label>base byte
            <span class="fbd-devbase">
              <input class="fbd-in num" type="number" min="0" .value=${f.base}
                @change=${(e: Event) => editF({ base: Math.max(0, Number((e.target as HTMLInputElement).value) || 0) })} />
              <button class="chip-btn" title="allocate lowest free base"
                @click=${() => editF({ base: autoBase })}>auto</button>
            </span></label>
          <label>PDO endpoint
            <input class="fbd-in" .value=${f.endpoint} placeholder="el1014.c1 — empty = file channel"
              @change=${(e: Event) => editF({ endpoint: (e.target as HTMLInputElement).value.trim() })} /></label>
          <div class="plc-dim">
            e.g. ${preview.map((p) => p.at ?? '?').join(', ')}${f.count > 4 ? ' …' : ''}
            <br />${region}${width}${f.base}.0 … — channels become block pins
            ${this.devDlg?.tpl?.channel2
              ? html`<br />+ ${this.devDlg.tpl.count2 ?? 8}× ${this.devDlg.tpl.channel2} (${this.devDlg.tpl.ty2 ?? 'BOOL'})`
              : ''}
            ${f.discovered
              ? html`<br />auto-discovered — Add inserts the exact scanned channel layout; editing a field makes it custom`
              : nothing}
            ${collision
              ? html`<br /><b class="plc-warn">⚠ base ${f.base} overlaps an existing ${region} binding</b>`
              : html`<br />next free base: ${autoBase}`}
            ${f.endpoint && spec
              ? (() => {
                  const want = f.channel === 'DO' || f.channel === 'AO' ? spec.rxSize : spec.txSize;
                  const span = this.deviceSpan(f);
                  return want > 0 && span !== want
                    ? html`<br /><b class="plc-warn">⚠ ${spec.part} PDO is ${want}B but pins span ${span}B</b>`
                    : nothing;
                })()
              : nothing}
          </div>
          <div class="fbd-devdlg-btns">
            <button class="chip-btn primary" title="add the configured device to the network" @click=${() => this.addDevice()}>Add</button>
            <button class="chip-btn" title="close the device dialog without adding" @click=${() => { this.devDlg = undefined; this.devForm = undefined; }}>Cancel</button>
          </div>
        </div>
      </div>
    `;
  }

  private blockEditDialog(): TemplateResult | typeof nothing {
    const net = this.net;
    const b = net?.blocks.find((x) => x.id === this.editBlockId);
    if (!net || !b) return nothing;
    const set = (f: (blk: Block) => void) =>
      this.mutate((n) => {
        const blk = n.blocks.find((x) => x.id === b.id);
        if (blk) f(blk);
      });
    const close = () => {
      this.editBlockId = undefined;
      this.requestUpdate();
    };
    return html`
      <div
        class="fbd-devdlg fbd-settingsdlg"
        @pointerdown=${(e: Event) => e.stopPropagation()}
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div class="fbd-devdlg-box fbd-settingsbox">
          <div class="fbd-settings-h">
            <b>Edit ${b.type_ref || b.kind}</b>
            <span class="plc-kind">b${b.id}</span>
            <span class="plc-dim">${b.kind}</span>
            <span class="spacer"></span>
            <button class="chip-btn" title="close (Esc)" @click=${close}>✕</button>
          </div>
          <div class="fbd-settings-scroll">${this.blockSettings(b, net, set, 'dialog')}</div>
          <div class="fbd-devdlg-btns">
            <button class="chip-btn primary" @click=${close}>Close</button>
          </div>
        </div>
      </div>
    `;
  }

  /** Slim toolbar: quick actions + the block-library dialog trigger. */
  private paletteSvg(): TemplateResult {
    const total = this.libGroups().reduce((n, g) => n + g.items.length, 0);
    return html`
      <div class="fbd-palette">
        ${
          this.wirePick
            ? html`<div class="fbd-wirepick">
                wire ${tyName(this.wirePick.ty)} → pick a block to catch it
                <button
                  class="chip-btn"
                  title="cancel"
                  @click=${() => {
                    this.wirePick = undefined;
                    this.requestUpdate();
                  }}
                >✕</button>
              </div>`
            : nothing
        }
        <button
          class="chip-btn fbd-libbtn"
          title="block library (B)"
          @click=${() => this.toggleLib()}
        >blocks <span class="fbd-libcount">${total}</span></button>
        <button class="chip-btn" title="add an interface variable input" @click=${() => this.addBlock('variable', '', 'in')}>
          var-in
        </button>
        <button class="chip-btn" title="add an interface variable output" @click=${() => this.addBlock('variable', '', 'out')}>
          var-out
        </button>
        <button
          class="chip-btn"
          title="inline ST block (expands to a FUNCTION_BLOCK)"
          @click=${() => this.addFromPalette('ST')}
        >ST</button>
        <button
          class="chip-btn ${this.placing === 'comment' ? 'active' : ''}"
          title="place a comment note — click canvas, then type text"
          @click=${() => this.armPlacing('comment')}
        >note</button>
        <button
          class="chip-btn ${this.placing === 'label' ? 'active' : ''}"
          title="place a label — click canvas, then type the name"
          @click=${() => this.armPlacing('label')}
        >label</button>
        <button
          class="chip-btn ${this.placing === 'jump' ? 'active' : ''}"
          title="place a jump — click canvas, then type the target label"
          @click=${() => this.armPlacing('jump')}
        >jump</button>
        <button
          class="chip-btn ${this.placing === 'return' ? 'active' : ''}"
          title="place a return marker"
          @click=${() => this.armPlacing('return')}
        >ret</button>
        <span class="spacer"></span>
        <button
          class="chip-btn ${this.compactPins ? 'active' : ''}"
          title="compact pin rendering — large FB blocks hide unwired pins (params still apply); right-click a block for per-pin control"
          @click=${() => this.toggleCompactPins()}
        >pins</button>
        <button
          class="chip-btn ${this.selWire !== undefined && this.net?.wires.find((w) => w.id === this.selWire)?.probe ? 'active' : ''}"
          title="toggle live probe on the selected wire (P)"
          @click=${() => this.toggleProbe()}
        >⌁</button>
        <button class="chip-btn" title="Undo (ctrl-z)" @click=${this.undo}>↶</button>
        <button class="chip-btn" title="Redo (ctrl-y)" @click=${this.redo}>↷</button>
        <button class="chip-btn" title="zoom out" @click=${() => this.zoomBy(1 / 1.25)}>−</button>
        <button class="chip-btn" title="fit the whole network in view" @click=${() => this.zoomFit()}>fit</button>
        <button class="chip-btn" title="zoom in" @click=${() => this.zoomBy(1.25)}>+</button>
      </div>
      ${this.libOpen ? this.blockLibrary() : nothing}
    `;
  }

  /** Palette groups for the library dialog — conversions collapse to a
      single picker tile until the user searches (then real X_TO_Y
      items match the query). I/O comes first: one-click terminal
      device blocks, then entity libraries (Home Assistant, MQTT, …)
      hoisted out of the alphabetical catalog dump. */
  private libGroups(): PaletteGroup[] {
    const q = this.paletteQ;
    const conv: PaletteGroup = q.trim()
      ? castGroup()
      : { name: 'Conversions', items: [CONVERT_ITEM] };
    const allPous = this.pous ?? [];
    const projPous = allPous.filter((p) => !p.id.startsWith('lib:'));
    const entities: PaletteGroup[] = [];
    const rest: PaletteGroup[] = [];
    for (const g of this.catalog ?? [])
      (g.items.some((i) => i.lib && ENTITY_LIB_RE.test(i.lib)) ? entities : rest).push(g);
    const discovered = this.discoveredDeviceGroup();
    return [
      ...(discovered ? [discovered] : []),
      this.deviceGroup(),
      ...entities,
      ...PALETTE.filter((g) => g.name !== 'Devices'),
      conv,
      ...rest,
      { name: 'Project', items: projectFbItems(projPous, this.pou) },
      { name: 'Libraries', items: libraryFbItems(this.libSources ?? [], projPous) },
    ]
      .map((g) => filterGroup(g, q))
      .filter((g): g is PaletteGroup => !!g && g.items.length > 0);
  }

  private discoveredDeviceGroup(): PaletteGroup | undefined {
    const items = (this.discoveredDevices ?? [])
      .filter((spec) => spec.endpoint)
      .map((spec) => {
        const used = this.endpointUsed(spec.endpoint);
        return {
          kind: 'device' as const,
          type: spec.type_ref,
          label: `${spec.type_ref} · ${spec.endpoint}`,
          hint: `auto-discovered — ${spec.comment} · exact channel pins, auto %I/%Q base, endpoint ${spec.endpoint}${
            used ? ' · already mapped in the project' : ''
          }`,
          discovered: spec,
          disabled: used,
        };
      });
    if (!items.length) return undefined;
    return { name: 'Discovered devices', items };
  }

  /** One-click I/O: every catalog terminal places a device block with
      auto %I/%Q bases and a suggested PDO endpoint; 'custom…' still
      opens the wizard for arbitrary channel layouts. */
  private deviceGroup(): PaletteGroup {
    const items: PaletteItem[] = TERMINALS.map((t) => ({
      kind: 'device',
      type: t.part,
      label: t.part,
      hint: `${t.label} — one click: channel pins + auto %I/%Q base${
        t.pdoKey ? ` · pdo ${t.pdoKey}.cN` : ' · file channel'
      }`,
      description: `${t.label}. One click creates a device block with ${
        t.pdoKey ? `PDO endpoint ${t.pdoKey}.cN` : 'file-transport channels'
      }, auto-allocated %I/%Q bases, and one pin per channel.`,
      terminal: t.part,
    }));
    items.push({
      kind: 'device',
      type: '',
      label: 'custom terminal…',
      hint: 'open the device wizard — arbitrary channel count, type and PDO endpoint',
      description:
        'Open the device wizard to create a terminal block with an arbitrary channel count, IEC type, process-image base, and optional PDO endpoint.',
    });
    return { name: 'Devices & I/O', items };
  }

  /** Palette metadata for a block type — used as documentation fallback. */
  private itemForType(type: string): PaletteItem | undefined {
    const up = type.toUpperCase();
    return [
      ...PALETTE.flatMap((g) => g.items),
      ...(this.catalog ?? []).flatMap((g) => g.items),
    ].find((i) => i.type.toUpperCase() === up);
  }

  private itemDoc(i: PaletteItem): ReturnType<typeof blockDocForItem> {
    return blockDocForItem(i, this.pous ?? []);
  }

  /** Documentation card for a block on the canvas, including inferred pin types. */
  private blockDoc(b: Block): ReturnType<typeof blockDocForBlock> {
    const types = new Map<string, string>();
    if (this.inf) {
      const sig = blockSig(b, this.pous);
      sig.ins.forEach((p, i) => {
        const t = this.inf?.pin.get(`${b.id}:in:${i}`);
        if (t) types.set(`in:${p}`, tyName(t));
      });
      sig.outs.forEach((p, i) => {
        const t = this.inf?.pin.get(`${b.id}:out:${i}`);
        if (t) types.set(`out:${p}`, tyName(t));
      });
    }
    return blockDocForBlock(b, this.pous ?? [], types, this.itemForType(b.type_ref));
  }

  private onItemDocEnter(e: Event, i: PaletteItem): void {
    if (this.pending || this.pendingRec || this.drag) return;
    const el = e.currentTarget as Element | null;
    if (el) showBlockDoc(el, this.itemDoc(i));
  }

  private onBlockDocEnter(e: Event, b: Block): void {
    /* no doc cards while dragging — a wire drag must never pop a card
       over the drop target it is headed for */
    if (this.pending || this.pendingRec || this.drag) return;
    const el = e.currentTarget as Element | null;
    if (el) showBlockDoc(el, this.blockDoc(b));
  }

  private toggleLib(): void {
    this.libOpen = !this.libOpen;
    if (!this.libOpen) {
      this.libCast = false;
      hideBlockDoc();
    }
  }

  /** Canvas-wide compact pin rendering on/off — persisted, since it
      is a working-style preference rather than project data. */
  private toggleCompactPins(): void {
    this.compactPins = !this.compactPins;
    localStorage.setItem('plc.fbd.compactpins', this.compactPins ? '1' : '0');
  }

  /** Pick a library item — the single dispatch point for toolbar,
      dialog and wire-pick flows. `keepOpen` (shift-click) multi-places:
      the dialog stays up so the next block is one click away. */
  private pickItem(i: PaletteItem, keepOpen = false): void {
    if (i.disabled) return;
    const close = (): void => {
      hideBlockDoc();
      if (!keepOpen) {
        this.libOpen = false;
        this.libCast = false;
      }
    };
    // catalog blocks need their library source attached to compile —
    // the host fetches the libsrc meta-op and stores it in stSources
    if (i.lib && i.srcFile) {
      this.dispatchEvent(
        new CustomEvent('need-libsrc', {
          bubbles: true,
          composed: true,
          detail: { lib: i.lib, file: i.srcFile },
        }),
      );
    }
    if (i.type === 'CAST') {
      this.libCast = true;
      return;
    }
    /* wire-drop armed: any pickable block lands at the drop point
       with the pending wire auto-connected to a compatible input */
    if (
      this.wirePick &&
      (i.kind === 'fb' || i.kind === 'function' || i.kind === 'operator')
    ) {
      this.libOpen = false;
      this.libCast = false;
      this.addFromPalette(
        i.type,
        i.kind === 'function' ? 'function' : undefined,
      );
      return;
    }
    if (i.kind === 'fb' || i.kind === 'function') this.addFb(i.type, i.kind);
    else if (i.kind === 'device') {
      if (i.discovered) {
        this.libOpen = false;
        this.libCast = false;
        this.addDiscoveredQuick(i.discovered);
        return;
      }
      close();
      if (i.terminal) this.addTerminalQuick(i.terminal);
      else this.openDeviceWizard(i.template);
      return;
    } else this.addOperator(i.type);
    close();
  }

  /** Block-library dialog: search + categorized item grid, or the
      FROM→TO conversion picker. */
  private blockLibrary(): TemplateResult {
    const close = () => {
      hideBlockDoc();
      this.libOpen = false;
      this.libCast = false;
    };
    const backdrop = (e: Event) => {
      if (e.target === e.currentTarget) close();
    };
    if (this.libCast) {
      const from = this.castFrom || 'INT';
      const to = this.castTo || 'REAL';
      const sel = (val: string, set: (v: string) => void) => html`
        <select
          class="fbd-in fbd-lib-sel"
          .value=${val}
          @change=${(e: Event) => set((e.target as HTMLSelectElement).value)}
        >
          ${CAST_TYPES.map((t) => html`<option value=${t}>${t}</option>`)}
        </select>`;
      return html`
        <div
          class="fbd-devdlg fbd-libwrap"
          @pointerdown=${(e: Event) => e.stopPropagation()}
          @click=${backdrop}
        >
          <div class="fbd-lib fbd-lib-castdlg" @keydown=${this.onLibKey}>
            <div class="fbd-lib-head">
              <b>Type conversion</b>
              <button class="chip-btn" title="back to the block library" @click=${() => { this.libCast = false; }}>← blocks</button>
              <span class="spacer"></span>
              <button class="chip-btn" title="close (Esc)" @click=${close}>✕</button>
            </div>
            <div class="fbd-lib-cast">
              <label>from ${sel(from, (v) => { this.castFrom = v; })}</label>
              <span class="fbd-lib-arrow">→</span>
              <label>to ${sel(to, (v) => { this.castTo = v; })}</label>
              <button
                class="chip-btn primary"
                title="place a ${from}_TO_${to} conversion block on the canvas"
                ?disabled=${from === to}
                @click=${() => this.addCast()}
              >Add ${from}_TO_${to}</button>
            </div>
            <div class="fbd-lib-hint">
              inserts a conversion block — wire IN/OUT like any operator
            </div>
          </div>
        </div>
      `;
    }
    const groups = this.libGroups();
    const total = groups.reduce((n, g) => n + g.items.length, 0);
    return html`
      <div
        class="fbd-devdlg fbd-libwrap"
        @pointerdown=${(e: Event) => e.stopPropagation()}
        @click=${backdrop}
      >
        <div class="fbd-lib" @keydown=${this.onLibKey}>
          <div class="fbd-lib-head">
            <b>Block library</b>
            <input
              class="fbd-in fbd-lib-q"
              placeholder="find block…  (Enter = first match)"
              .value=${this.paletteQ}
              @input=${(e: Event) => {
                hideBlockDoc();
                this.paletteQ = (e.target as HTMLInputElement).value;
              }}
            />
            <span class="fbd-lib-count" title="shift-click an item to place several without closing">${total} blocks · shift-click = multi-place</span>
            <button class="chip-btn" title="close (Esc)" @click=${close}>✕</button>
          </div>
          <div class="fbd-lib-body">
            ${(this.haInstances ?? []).length &&
            (!this.paletteQ.trim() ||
              'home assistant signal'.includes(this.paletteQ.trim().toLowerCase()))
              ? html`<section class="fbd-lib-group">
                  <header class="fbd-lib-gname">Home Assistant<span>1</span></header>
                  <div class="fbd-lib-grid">
                    <button
                      class="fbd-lib-item"
                      title="add a Home Assistant input/output signal — pick an existing entity or create a new one, inserted as a wired FB_HaEntity"
                      @click=${() => {
                        this.libOpen = false;
                        this.libCast = false;
                        this.openHaWizard();
                      }}
                    >
                      <span class="fbd-lib-label">HA signal…</span>
                      <span class="fbd-lib-kind k-lib">ha</span>
                    </button>
                  </div>
                </section>`
              : nothing}
            ${
              groups.length
                ? groups.map(
                    (g) => html`
                      <section class="fbd-lib-group">
                        <header class="fbd-lib-gname">
                          ${g.name}<span>${g.items.length}</span>
                        </header>
                        <div class="fbd-lib-grid">
                          ${g.items.map(
                            (i) => html`
                              <button
                                class="fbd-lib-item"
                                title=${i.hint}
                                ?disabled=${!!i.disabled}
                                @pointerenter=${(e: Event) => this.onItemDocEnter(e, i)}
                                @pointerleave=${hideBlockDoc}
                                @focus=${(e: Event) => this.onItemDocEnter(e, i)}
                                @blur=${hideBlockDoc}
                                @click=${(e: MouseEvent) => this.pickItem(i, e.shiftKey)}
                              >
                                <span class="fbd-lib-label">${i.label}</span>
                                <span class="fbd-lib-kind ${i.lib ? 'k-lib' : `k-${i.kind}`}">${
                                  i.lib ? 'lib' : (KIND_TAG[i.kind] ?? i.kind)
                                }</span>
                              </button>`,
                          )}
                        </div>
                      </section>`,
                  )
                : html`<div class="fbd-lib-empty">no blocks match “${this.paletteQ}”</div>`
            }
          </div>
        </div>
      </div>
    `;
  }

  /** Esc closes the library; Enter in the search picks the first
      visible item (the Convert tile opens the cast picker). */
  private onLibKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      this.libOpen = false;
      this.libCast = false;
      e.stopPropagation();
      return;
    }
    if (e.key === 'Enter') {
      const t = e.target as HTMLElement;
      if (t?.classList?.contains('fbd-lib-q')) {
        const first = this.libGroups().flatMap((g) => g.items).find((i) => !i.disabled);
        if (first) {
          e.preventDefault();
          this.pickItem(first);
        }
      }
    }
  };

  private _libWasOpen = false;
  override updated(): void {
    if (this.libOpen && !this._libWasOpen) {
      void this.updateComplete.then(() =>
        this.renderRoot.querySelector<HTMLInputElement>('.fbd-lib-q')?.focus(),
      );
    }
    this._libWasOpen = !!this.libOpen;
    /* focus the inline note editor once per edit session — checking
       activeElement across the shadow boundary is unreliable, and
       re-focusing on every update would fight the user's clicks */
    if (this.editingNote && this.editingNote !== this._edFocused) {
      this._edFocused = this.editingNote;
      void this.updateComplete.then(() => {
        const inp = this.renderRoot.querySelector<HTMLInputElement>('.fbd-noteedit-in');
        inp?.focus();
        inp?.select();
      });
    }
    if (!this.editingNote) this._edFocused = undefined;
  }

  private _edFocused?: { kind: SelNote['kind']; id: number; isNew: boolean };

  private addCast(): void {
    const from = this.castFrom || 'INT';
    const to = this.castTo || 'REAL';
    if (from === to) return;
    this.libOpen = false;
    this.libCast = false;
    this.addOperator(`${from}_TO_${to}`);
  }

  /** Add an operator block of `type` (AND/ADD/…/X_TO_Y). */
  private addOperator(type: string): void {
    const net = this.net;
    if (!net) return;
    this.mutate((n) => {
      n.blocks.push({
        id: nextNodeId(this.pou!),
        kind: 'operator',
        type_ref: type,
        pos: { x: this.nextBlockX(n, 'operator'), y: 2 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: '',
      });
    });
  }

  /** Add an FB/function block instance with an auto instance name. */
  private addFb(type: string, kind: 'fb' | 'function' = 'fb'): void {
    const net = this.net;
    if (!net) return;
    this.mutate((n) => {
      const used = new Set(n.blocks.map((b) => b.instance ?? ''));
      let i = 1;
      while (used.has(`i${i}`)) i++;
      n.blocks.push({
        id: nextNodeId(this.pou!),
        kind,
        type_ref: type,
        instance: `i${i}`,
        pos: { x: this.nextBlockX(n, kind), y: 2 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: '',
      });
    });
  }

  private endpointUsed(endpoint: string): boolean {
    return (this.pous ?? []).some((p) =>
      p.networks.some((n) =>
        n.blocks.some((b) => b.kind === 'device' && b.endpoint === endpoint),
      ),
    );
  }

  private insertDeviceSpec(spec: DiscoveredDeviceSpec): void {
    const pou = this.pou;
    if (!this.net || !pou) return;
    this.mutate((n) => {
      n.blocks.push({
        id: nextNodeId(pou),
        kind: 'device',
        type_ref: spec.type_ref,
        pos: { x: this.nextBlockX(n, 'device'), y: 2 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: spec.comment,
        endpoint: spec.endpoint || undefined,
        pins: spec.pins.map((p) => ({ ...p })),
      });
      this.selIds = new Set([n.blocks[n.blocks.length - 1]!.id]);
    });
  }

  private addDiscoveredQuick(spec: DiscoveredDeviceSpec): void {
    if (spec.endpoint && this.endpointUsed(spec.endpoint)) return;
    this.insertDeviceSpec(spec);
  }

  private seedDiscoveredForm(spec: DiscoveredDeviceSpec): Partial<DeviceForm> {
    const first = spec.pins[0];
    const m = /^(DI|DO|AI|AO)/.exec(first?.name ?? '');
    const channel = (m?.[1] ?? 'DI') as DeviceForm['channel'];
    const pins = spec.pins.filter((p) => p.name.startsWith(channel));
    const addrs = pins.map((p) => (p.at ? parseAt(p.at) : undefined));
    const analog = channel === 'AI' || channel === 'AO';
    const pitch =
      analog && addrs.length > 1 && addrs[0] && addrs[1]
        ? Math.max(1, addrs[1].byte - addrs[0].byte)
        : analog
          ? Math.max(1, typeSize(pins[0]?.type))
          : 0;
    return {
      name: spec.type_ref,
      channel,
      count: Math.max(1, pins.length),
      ty: pins[0]?.type ?? (analog ? 'INT' : 'BOOL'),
      pitch,
      base: addrs[0]?.byte ?? 0,
      endpoint: spec.endpoint,
    };
  }

  /** image bytes the form's pins cover (for allocation + PDO check). */
  private deviceSpan(f: { channel: 'DI' | 'DO' | 'AI' | 'AO'; count: number; ty: string; pitch: number }): number {
    const digital = f.channel === 'DI' || f.channel === 'DO';
    if (digital) return Math.ceil(f.count / 8);
    const pitch = Math.max(1, f.pitch || 4);
    return (f.count - 1) * pitch + Math.max(1, typeSize(f.ty));
  }

  /** Open the "add device" wizard (optionally prefilled by a template). */
  // ---- Home Assistant signal picker --------------------------------

  /** Open the HA signal dialog.  Only reachable when the host passed
      at least one preconfigured instance — the menu entry is gated on
      it, and the guard here keeps stray invocations out too.  `pos` is
      the grid position of the context-menu click: the inserted block
      lands where the user pointed, not at the network bottom. */
  private openHaWizard(pos?: { x: number; y: number }): void {
    const insts = this.haInstances ?? [];
    if (!insts.length) return;
    const instance = insts[0]!.id;
    this.haDlg = {
      instance,
      role: 'input',
      mode: this.haExistingCandidates(instance, 'input').length ? 'existing' : 'new',
      sel: undefined,
      name: '',
      kind: 2,
      unit: '',
      devCls: '',
      minV: '',
      maxV: '',
      stepV: '',
      bidir: false,
      opts: '',
      tempUnit: '',
      pos,
      autoScanned: new Set(),
    };
    this.haAutoScan(instance);
  }

  /** One automatic scan shot per dialog lifetime when the instance has
      no entities yet — the user should never have to leave the canvas
      for the HA tab just to see what exists.  Errors surface inline;
      the manual rescan button is always there. */
  private haAutoScan(instance: string): void {
    const f = this.haDlg;
    if (!f || f.autoScanned.has(instance)) return;
    const st = this.haScan?.[instance];
    if (st?.entities || st?.scanning) return;
    f.autoScanned.add(instance);
    this.dispatchEvent(
      new CustomEvent('ha-scan', { bubbles: true, composed: true, detail: { instance } }),
    );
  }

  /** Existing-signal candidates for an instance+role: project-catalog
      entries first, then scanned live entities.  Scanned entities are
      only offered for the input role — importing one is always a
      kind-7 state mirror INTO the PLC, it can never be a PLC output. */
  private haExistingCandidates(
    instance: string,
    role: 'input' | 'output',
  ): { key: string; label: string; detail: string; entry?: HaProjectSignal; entity?: HaEntity }[] {
    const out: {
      key: string;
      label: string;
      detail: string;
      entry?: HaProjectSignal;
      entity?: HaEntity;
    }[] = [];
    (this.haCatalog ?? []).forEach((entry, ix) => {
      if (entry.instance !== instance || entry.role !== role) return;
      out.push({
        key: `c${ix}`,
        label: entry.binding.name,
        detail: `${kindLabel(entry.binding.kind)} · ${entry.binding.var} · catalog`,
        entry,
      });
    });
    if (role === 'input') {
      for (const e of this.haScan?.[instance]?.entities ?? []) {
        if (!e.supported) continue;
        out.push({
          key: `e${e.entity_id}`,
          label: e.name || e.entity_id,
          detail: `${e.entity_id} · in Home Assistant`,
          entity: e,
        });
      }
    }
    return out;
  }

  /** Is there already an FB_HaEntity for this objId anywhere in the
      project?  Inserting a second one would put two blocks in charge
      of the same HA entity.  Params store the ST-quoted literal. */
  private haObjIdPlaced(objId: string): boolean {
    const lit = `'${objId}'`;
    return (this.pous ?? []).some((p) =>
      p.networks.some((n) =>
        n.blocks.some((b) => b.type_ref === 'FB_HaEntity' && b.params.ObjId === lit),
      ),
    );
  }

  /** objId the current form would insert — for the duplicate guard. */
  private haFormObjId(f: HaForm): string | undefined {
    if (f.mode === 'new') {
      const label = f.name.trim();
      if (!label) return undefined;
      return objIdFromVar(identFrom(label)).slice(0, 31);
    }
    const cand = this.haExistingCandidates(f.instance, f.role).find((c) => c.key === f.sel);
    if (!cand) return undefined;
    if (cand.entry) return cand.entry.binding.objId;
    return cand.entity?.object_id.slice(0, 31);
  }

  private confirmHaWizard(): void {
    const f = this.haDlg;
    if (!f) return;
    const objId = this.haFormObjId(f);
    if (objId && this.haObjIdPlaced(objId)) return; // guarded in the UI too
    const detail: HaInsertRequest = { instance: f.instance, role: f.role, pos: f.pos };
    if (f.mode === 'existing') {
      const cand = this.haExistingCandidates(f.instance, f.role).find((c) => c.key === f.sel);
      if (!cand) return;
      if (cand.entry) detail.catalogEntry = cand.entry;
      else detail.entity = cand.entity;
    } else {
      const label = f.name.trim();
      if (!label) return;
      const opts = f.opts.trim();
      if (f.kind === 8 && !opts) {
        // a select without options is broken in HA — keep the dialog open
        return;
      }
      if (f.kind === 11 && opts && !validHvacModes(opts)) {
        // invalid HVAC modes make HA reject the whole config — keep
        // the dialog open like the empty-select case
        return;
      }
      const num = (v: string): number => {
        const n = Number(v);
        return Number.isFinite(n) ? n : 0;
      };
      detail.binding = signalBinding(
        identFrom(label),
        tyForKind(f.kind),
        f.kind,
        label,
        f.unit.trim() || undefined,
        f.devCls.trim() || undefined,
        num(f.minV),
        num(f.maxV),
        num(f.stepV),
      );
      if ((f.kind === 8 || f.kind === 11) && opts) detail.binding.opts = opts;
      if (f.kind === 11 && f.tempUnit) detail.binding.tempUnit = f.tempUnit;
      if (f.role === 'input') {
        detail.binding.direction = inputDirection(f.kind, f.bidir);
        if (f.bidir) detail.binding.bidirectional = true;
      }
    }
    this.haDlg = undefined;
    this.dispatchEvent(
      new CustomEvent<HaInsertRequest>('ha-insert', {
        bubbles: true,
        composed: true,
        detail,
      }),
    );
  }

  private haWizard(): TemplateResult {
    const f = this.haDlg!;
    const insts = this.haInstances ?? [];
    /* merge onto the CURRENT state, not the render-time capture — two
       edits inside one render cycle (fast typing, IME composition)
       must not overwrite each other. */
    const setF = (patch: Partial<HaForm>) => {
      this.haDlg = { ...this.haDlg!, ...patch };
      this.requestUpdate();
    };
    const cands = this.haExistingCandidates(f.instance, f.role);
    const inputKinds = HA_KINDS.filter((k) => [2, 3, 5, 4, 6, 8, 9, 10, 11].includes(k.kind));
    const outputKinds = HA_KINDS.filter((k) => [0, 1].includes(k.kind));
    const kinds = f.role === 'input' ? inputKinds : outputKinds;
    const scan = this.haScan?.[f.instance];
    const objId = this.haFormObjId(f);
    const dupe = objId !== undefined && this.haObjIdPlaced(objId);
    const canConfirm =
      !dupe &&
      (f.mode === 'existing' ? cands.some((c) => c.key === f.sel) : f.name.trim().length > 0);
    const instName = insts.find((i) => i.id === f.instance)?.name ?? f.instance;
    return html`
      <div class="fbd-devdlg" @pointerdown=${(e: Event) => e.stopPropagation()}>
        <div class="fbd-devdlg-box fbd-hadlg-box">
          <h4>Home Assistant signal</h4>
          ${insts.length > 1
            ? html`<label
                >instance
                <select
                  class="fbd-in"
                  .value=${f.instance}
                  @change=${(e: Event) => {
                  const instance = (e.target as HTMLSelectElement).value;
                  setF({
                    instance,
                    sel: undefined,
                    mode: this.haExistingCandidates(instance, f.role).length ? f.mode : 'new',
                  });
                  this.haAutoScan(instance);
                }}
                >
                  ${insts.map((i) => html`<option value=${i.id}>${i.name}</option>`)}
                </select></label
              >`
            : html`<div class="plc-dim fbd-hadlg-inst">instance: <b>${instName}</b></div>`}
          <label
            >direction
            <select
              class="fbd-in"
              .value=${f.role}
              @change=${(e: Event) => {
                const role = (e.target as HTMLSelectElement).value as 'input' | 'output';
                setF({
                  role,
                  sel: undefined,
                  kind: role === 'input' ? 2 : 0,
                  mode: this.haExistingCandidates(f.instance, role).length ? f.mode : 'new',
                });
              }}
            >
              <option value="input">input — Home Assistant commands the PLC</option>
              <option value="output">output — the PLC publishes into Home Assistant</option>
            </select></label
          >
          <div class="fbd-hadlg-mode">
            <label class="fbd-hadlg-radio">
              <input
                type="radio"
                name="fbd-hamode"
                .checked=${f.mode === 'existing'}
                ?disabled=${!cands.length}
                @change=${() => setF({ mode: 'existing' })}
              />
              existing signal
            </label>
            <label class="fbd-hadlg-radio">
              <input
                type="radio"
                name="fbd-hamode"
                .checked=${f.mode === 'new'}
                @change=${() => setF({ mode: 'new' })}
              />
              new signal
            </label>
          </div>
          ${f.role === 'input'
            ? html`<div class="fbd-hadlg-scanrow">
                ${scan?.scanning
                  ? html`<span class="plc-dim">scanning…</span>`
                  : html`<button
                      class="chip-btn"
                      title="fetch /api/states from this instance without leaving the canvas"
                      @click=${() =>
                        this.dispatchEvent(
                          new CustomEvent('ha-scan', {
                            bubbles: true,
                            composed: true,
                            detail: { instance: f.instance },
                          }),
                        )}
                    >
                      ${scan?.entities ? 'rescan' : 'scan now'}
                    </button>`}
                ${scan?.err
                  ? html`<span class="fbd-warn" title=${scan.err}
                      >scan failed — check the instance's REST URL and long-lived token in the
                      Home Assistant tab</span
                    >`
                  : nothing}
              </div>`
            : nothing}
          ${f.mode === 'existing' ? this.haWizardExisting(f, cands, scan, setF) : this.haWizardNew(f, kinds, canConfirm, setF)}
          ${dupe
            ? html`<p class="fbd-warn">
                an FB_HaEntity for <b>${objId}</b> already exists in the project — two blocks
                cannot own the same Home Assistant entity
              </p>`
            : nothing}
          <div class="fbd-devdlg-btns">
            <button
              class="chip-btn primary"
              ?disabled=${!canConfirm}
              title="insert the signal into this FBD network"
              @click=${() => this.confirmHaWizard()}
            >
              Add
            </button>
            <button
              class="chip-btn"
              title="close the dialog without adding"
              @click=${() => {
                this.haDlg = undefined;
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private haWizardExisting(
    f: HaForm,
    cands: ReturnType<FbdCanvas['haExistingCandidates']>,
    scan: HaScanState | undefined,
    setF: (patch: Partial<HaForm>) => void,
  ): TemplateResult {
    return html`<div class="fbd-hadlg-list">
      ${cands.length
        ? cands.map(
            (c) => html`<div
              class="fbd-hadlg-row ${f.sel === c.key ? 'sel' : ''}"
              @click=${() => setF({ sel: c.key })}
              @dblclick=${() => {
                setF({ sel: c.key });
                this.confirmHaWizard();
              }}
            >
              <span>${c.label}</span>
              <span class="plc-dim">${c.detail}</span>
            </div>`,
          )
        : html`<p class="plc-dim">
            no existing ${f.role}s for this instance yet — create a new one below
            ${f.role === 'input' ? ', or scan the live entities' : ''}
          </p>`}
    </div>
    ${f.role === 'output'
      ? html`<p class="plc-dim">
          outputs publish PLC state as new Home Assistant entities — entities already in Home
          Assistant belong to other devices and can only be mirrored as PLC inputs
        </p>`
      : nothing}`;
  }

  private haWizardNew(
    f: HaForm,
    kinds: typeof HA_KINDS,
    canConfirm: boolean,
    setF: (patch: Partial<HaForm>) => void,
  ): TemplateResult {
    const num = (label: string, key: 'minV' | 'maxV' | 'stepV', ph: string) => html`
      <label
        >${label}
        <input
          class="fbd-in num"
          type="number"
          .value=${f[key]}
          placeholder=${ph}
          @input=${(e: Event) => setF({ [key]: (e.target as HTMLInputElement).value })}
        />
      </label>`;
    return html`
      <label
        >name
        <input
          class="fbd-in"
          .value=${f.name}
          placeholder="e.g. Kitchen switch"
          @input=${(e: Event) => setF({ name: (e.target as HTMLInputElement).value })}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter' && canConfirm) this.confirmHaWizard();
          }}
        />
      </label>
      <label
        >kind
        <select
          class="fbd-in"
          .value=${String(f.kind)}
          @change=${(e: Event) => setF({ kind: Number((e.target as HTMLSelectElement).value) })}
        >
          ${kinds.map(
            (k) =>
              html`<option value=${k.kind} ?selected=${k.kind === f.kind}>
                ${k.label} — ${k.hint}
              </option>`,
          )}
        </select></label
      >
      ${[8, 11].includes(f.kind)
        ? html`<label
            >${f.kind === 8 ? 'options' : 'modes'}
            <input
              class="fbd-in"
              .value=${f.opts}
              placeholder=${f.kind === 8 ? 'off,auto,manual' : 'off,heat,auto'}
              title=${
                f.kind === 8
                  ? 'comma-separated dropdown options — required for a select'
                  : 'comma-separated hvac modes — empty uses off,heat,auto'
              }
              @input=${(e: Event) => setF({ opts: (e.target as HTMLInputElement).value })}
            />
          </label>`
        : nothing}
      ${f.kind === 11
        ? html`<label
            >temp unit
            <select
              class="fbd-in"
              title="the unit your PLC temperatures are expressed in — empty uses the HA system unit"
              .value=${f.tempUnit}
              @change=${(e: Event) =>
                setF({ tempUnit: (e.target as HTMLSelectElement).value })}
            >
              <option value="">HA default</option>
              <option value="C" ?selected=${f.tempUnit === 'C'}>Celsius (°C)</option>
              <option value="F" ?selected=${f.tempUnit === 'F'}>Fahrenheit (°F)</option>
            </select>
          </label>`
        : nothing}
      ${f.role === 'input' && HA_BIDIR_KINDS.includes(f.kind)
        ? html`<label
            class="fbd-hadlg-radio"
            title="two-way mirror on one variable: the PLC reads the HA state AND may write the variable to command the entity — off means read-only (nothing in the PLC can write back)"
          >
            <input
              type="checkbox"
              .checked=${f.bidir}
              @change=${(e: Event) => setF({ bidir: (e.target as HTMLInputElement).checked })}
            />
            bidirectional — the PLC may also write it
          </label>`
        : nothing}
      ${f.kind === 3
        ? html`<div class="fbd-hadlg-numrow">
            ${num('min', 'minV', '0')} ${num('max', 'maxV', '100')} ${num('step', 'stepV', '1')}
          </div>
            <p class="plc-dim">
              number inputs need bounds — without min/max Home Assistant renders a broken slider
            </p>`
        : nothing}
      ${f.role === 'output'
        ? html`<label
              >unit
              <input
                class="fbd-in"
                .value=${f.unit}
                placeholder="°C, W, % — optional"
                @input=${(e: Event) => setF({ unit: (e.target as HTMLInputElement).value })}
              />
            </label>
            <label
              >device class
              <input
                class="fbd-in"
                .value=${f.devCls}
                placeholder="temperature, power, … — optional"
                @input=${(e: Event) => setF({ devCls: (e.target as HTMLInputElement).value })}
              />
            </label>`
        : nothing}
      <p class="plc-dim">
        the signal is cataloged for this instance and inserted as an FB_HaEntity with its
        primary pin ready to wire — it appears in Home Assistant once the logic is deployed
      </p>
    `;
  }

  private openDeviceWizard(tpl?: DeviceTemplate): void {
    const digital = tpl?.channel === 'DI' || tpl?.channel === 'DO';
    const usedEndpoints = new Set(
      (this.pous ?? []).flatMap((p) =>
        p.networks.flatMap((n) => n.blocks.filter((b) => b.kind === 'device' && b.endpoint).map((b) => b.endpoint!)),
      ),
    );
    this.devForm = {
      name: tpl?.name ?? 'EK1108',
      channel: tpl?.channel ?? 'DI',
      count: Math.max(1, Math.min(64, tpl?.count ?? 8)),
      ty: tpl?.ty ?? (digital ? 'BOOL' : 'REAL'),
      pitch: tpl?.pitch ?? (digital ? 0 : 4),
      base: 0,
      endpoint: tpl?.endpointPrefix ? suggestEndpoint(tpl.endpointPrefix, usedEndpoints) : '',
      part: tpl?.endpointPrefix ? tpl.name : undefined,
    };
    this.devDlg = { tpl };
  }

  /** Generate channel pins for a channel spec (wizard or template group). */
  private devicePins(
    f: { channel: 'DI' | 'DO' | 'AI' | 'AO'; count: number; ty: string; base: number; pitch?: number },
    prefix?: string,
  ): IfaceVar[] {
    return deviceChannelPins({ ...f, prefix });
  }

  /** Create a device block from the wizard form (+ template group 2). */
  private addDevice(): void {
    const f = this.devForm;
    if (!f) return;
    const tpl = this.devDlg?.tpl;
    this.devDlg = undefined;
    this.devForm = undefined;
    if (f.discovered) {
      const spec = (this.discoveredDevices ?? []).find((s) => s.endpoint === f.discovered);
      if (spec) {
        if (!this.endpointUsed(spec.endpoint)) this.insertDeviceSpec(spec);
        return;
      }
    }
    const pins = this.devicePins(f);
    /* mixed terminals (EK1110 DI+DO, EK1122 AI+AO): the template's
       second group lands in the other %I/%Q region or a different pin
       prefix, so it shares base 0 without address collisions */
    if (tpl?.channel2) {
      const d2 = tpl.channel2 === 'DI' || tpl.channel2 === 'DO';
      pins.push(
        ...this.devicePins({
          channel: tpl.channel2,
          count: Math.max(1, Math.min(64, tpl.count2 ?? 8)),
          ty: tpl.ty2 ?? (d2 ? 'BOOL' : 'REAL'),
          base: 0,
          pitch: d2 ? 0 : 4,
        }),
      );
    }
    this.mutate((net) => {
      net.blocks.push({
        id: nextNodeId(this.pou!),
        kind: 'device',
        type_ref: f.name,
        pos: { x: this.nextBlockX(net, 'device'), y: 2 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: tpl?.channel2
          ? `${f.name} — ${f.channel}${f.count} + ${tpl.channel2}${tpl.count2 ?? ''}`
          : `${f.channel} terminal — ${f.count}ch ${f.ty}`,
        endpoint: f.endpoint || undefined,
        pins,
      });
      const nb = net.blocks[net.blocks.length - 1]!;
      this.selIds = new Set([nb.id]);
    });
  }

  /** One-click catalog terminal: same spec the Devices doc's `+`
      button builds (auto %I/%Q base, suggested PDO endpoint), placed
      at the palette position like any other block. */
  private addTerminalQuick(part: string): void {
    const t = terminalSpec(part);
    const net = this.net;
    const pou = this.pou;
    if (!t || !net || !pou) return;
    const usedEndpoints = new Set(
      (this.pous ?? []).flatMap((p) =>
        p.networks.flatMap((n) =>
          n.blocks.filter((b) => b.kind === 'device' && b.endpoint).map((b) => b.endpoint!),
        ),
      ),
    );
    /* Prefer the live bus terminal: its endpoint is bus-qualified and
       its pins are bit-exact, so the project↔bus diff recognizes it. */
    const live = (this.discoveredDevices ?? []).find(
      (s) =>
        s.endpoint &&
        !usedEndpoints.has(s.endpoint) &&
        s.type_ref.toUpperCase() === part.toUpperCase(),
    );
    const spec = live ?? mkTerminalDeviceEx(this.ioBindings ?? [], usedEndpoints, t);
    if (!spec) return;
    this.insertDeviceSpec(spec);
  }

  /**
   * Graphical channel editor for a device block — the same table the
   * wizard generates, editable per channel (name / direction / type /
   * process-image address).
   */
  private deviceEditor(b: Block, set: (f: (blk: Block) => void) => void): TemplateResult {
    const pins = b.pins ?? [];
    const setPin = (i: number, patch: Partial<IfaceVar>) =>
      set((x) => {
        x.pins = (x.pins ?? []).map((p, j) => (j === i ? { ...p, ...patch } : p));
      });
    const DIRS: IfaceVar['kind'][] = ['var_output', 'var_input', 'var_in_out'];
    return html`
      <div class="fbd-devedit">
        <b>channels</b>
        <label class="fbd-devep">PDO endpoint
          <input class="fbd-in" .value=${b.endpoint ?? ''} placeholder="el1014.c1 — empty = file channel"
            @change=${(e: Event) =>
              set((x) => { x.endpoint = (e.target as HTMLInputElement).value.trim() || undefined; })} /></label>
        <table class="fbd-devtbl">
          <tr><th>name</th><th>dir</th><th>type</th><th>at</th><th></th></tr>
          ${pins.map(
            (p, i) => html`
              <tr>
                <td><input class="fbd-in" .value=${p.name}
                  @change=${(e: Event) => setPin(i, { name: (e.target as HTMLInputElement).value })} /></td>
                <td><select class="fbd-in" .value=${p.kind}
                  @change=${(e: Event) => setPin(i, { kind: (e.target as HTMLSelectElement).value as IfaceVar['kind'] })}>
                  ${DIRS.map((d) => html`<option value=${d}>${d.replace('var_', '')}</option>`)}
                </select></td>
                <td><input class="fbd-in" .value=${p.type}
                  @change=${(e: Event) => setPin(i, { type: (e.target as HTMLInputElement).value })} /></td>
                <td><input class="fbd-in" .value=${p.at ?? ''} placeholder="%IX0.0"
                  @change=${(e: Event) => setPin(i, { at: (e.target as HTMLInputElement).value || undefined })} /></td>
                <td><button class="chip-btn" title="remove channel"
                  @click=${() => set((x) => { x.pins = (x.pins ?? []).filter((_, j) => j !== i); })}>×</button></td>
              </tr>`,
          )}
        </table>
        <button class="chip-btn" title="append a channel pin to the device" @click=${() =>
          set((x) => {
            const cur = x.pins ?? [];
            const last = cur[cur.length - 1];
            const kind = last?.kind === 'var_input' ? 'var_input' : 'var_output';
            x.pins = [...cur, { name: `CH${cur.length}`, kind, type: last?.type ?? 'BOOL', at: '' }];
          })}>+ channel</button>
        <button class="chip-btn" title="copy IEC located-var declarations for an ST POU"
          @click=${() => {
            const text = deviceStDecls(this.pou!, b);
            void navigator.clipboard?.writeText(text).catch(() => {});
          }}>copy ST decls</button>
      </div>
    `;
  }

  /**
   * Unified pin table — one row per input and output pin: the compact-
   * mode visibility checkbox, name, direction, type, the typed param
   * widget for unconnected inputs, and the pin's source description.
   * Wired pins are always visible (checkbox locked); `pins_show`
   * force-enables unwired ones.  Visibility is purely cosmetic:
   * unconnected inputs read their param either way, outputs compute.
   */
  private pinEditor(
    b: Block,
    net: Network,
    set: (f: (blk: Block) => void) => void,
  ): TemplateResult | typeof nothing {
    if (b.kind !== 'fb' && b.kind !== 'function' && b.kind !== 'st' && b.kind !== 'device')
      return nothing;
    const sig = blockSig(b, this.pous);
    if (!sig.ins.length && !sig.outs.length) return nothing;
    /* visibility column only when the block is big enough to compact —
       small blocks always draw every pin, so the picks would be noise */
    const canCompact =
      (b.kind === 'fb' || b.kind === 'function') &&
      Math.max(sig.ins.length, sig.outs.length) > FbdCanvas.COMPACT_MIN_PINS;
    const wiredIn = new Set<number>();
    const wiredOut = new Set<number>();
    for (const w of net.wires) {
      if (w.src.block === b.id) {
        const oi = outIndex(b, w.src.port, this.pous);
        if (oi >= 0) wiredOut.add(oi);
      }
      for (const d of w.dsts)
        if (d.block === b.id) {
          const di = inIndex(b, d.port, this.pous);
          if (di >= 0) wiredIn.add(di);
        }
    }
    for (const a of net.assocs)
      if (a.dst.block === b.id) {
        const di = inIndex(b, a.dst.port, this.pous);
        if (di >= 0) wiredIn.add(di);
      }
    const shown = new Set((b.pins_show ?? []).map((n) => n.toUpperCase()));
    const togglePin = (pn: string, on: boolean) =>
      set((x) => {
        const cur = (x.pins_show ?? []).filter((n) => n.toUpperCase() !== pn.toUpperCase());
        if (on) cur.push(pn);
        x.pins_show = cur.length ? cur : undefined;
      });
    const visCell = (pn: string, isWired: boolean) =>
      html`<input type="checkbox" class="fbd-pinvis-cb"
        title=${isWired ? 'wired pins are always visible' : 'keep this pin visible in compact mode'}
        .checked=${isWired || shown.has(pn.toUpperCase())} ?disabled=${isWired}
        @change=${(e: Event) => togglePin(pn, (e.target as HTMLInputElement).checked)} />`;
    const inRow = (pn: string, i: number): TemplateResult => {
      const key = pn || `IN${i}`;
      const ty = this.inf?.pin.get(`${b.id}:in:${i}`);
      const tname = ty ? tyName(ty) : '';
      const desc = pinDescription(b.type_ref, key, this.pous ?? [], 'in', i) ?? '';
      const cur = Object.entries(b.params).find(([k]) => k.toUpperCase() === key.toUpperCase())?.[1];
      const setParam = (v: string) =>
        set((x) => {
          const p = { ...x.params };
          const existing = Object.keys(p).find((k) => k.toUpperCase() === key.toUpperCase());
          p[existing ?? key] = v;
          if (x.kind === 'st' && x.params.CODE !== undefined) p.CODE = x.params.CODE;
          x.params = p;
        });
      let widget: TemplateResult;
      if (wiredIn.has(i)) {
        widget = html`<span class="plc-dim">wired</span>`;
      } else if (ty?.k === 'bool') {
        widget = html`<input type="checkbox" .checked=${cur === 'TRUE' || cur === 'true' || cur === '1'}
          @change=${(e: Event) => setParam((e.target as HTMLInputElement).checked ? 'TRUE' : 'FALSE')} />`;
      } else {
        const isTime = ty?.k === 'time';
        const badTime = isTime && !!cur?.trim() && !isValidTimeLiteral(cur);
        const timeTitle = badTime
          ? `invalid TIME literal — ${TIME_LITERAL_TITLE}`
          : `${key}: ${TIME_LITERAL_TITLE}`;
        const input = html`<input class="fbd-in ${badTime ? 'invalid' : ''}" .value=${cur ?? ''}
          placeholder=${isTime ? '3s / T#200ms' : ty ? tname : 'literal'}
          title=${isTime ? timeTitle : ''}
          @change=${(e: Event) => setParam((e.target as HTMLInputElement).value)} />`;
        widget = isTime
          ? html`<span class="fbd-timeinput">${input}<time-literal-help /></span>`
          : input;
      }
      return html`<tr>
        ${canCompact ? html`<td class="fbd-viscell">${visCell(key, wiredIn.has(i))}</td>` : nothing}
        <td class="fbd-pname" title=${[tname, desc].filter(Boolean).join(' — ') || key}>${key}</td>
        <td class="fbd-pdir">in</td>
        <td class="fbd-pty">${tname}</td>
        <td class="fbd-pval">${widget}</td>
        <td class="fbd-pdesc" title=${desc}>${desc}</td>
      </tr>`;
    };
    const outRow = (pn: string, i: number): TemplateResult => {
      const key = pn || `OUT${i}`;
      const ty = this.inf?.pin.get(`${b.id}:out:${i}`);
      const tname = ty ? tyName(ty) : '';
      const desc = pinDescription(b.type_ref, key, this.pous ?? [], 'out', i) ?? '';
      return html`<tr>
        ${canCompact ? html`<td class="fbd-viscell">${visCell(key, wiredOut.has(i))}</td>` : nothing}
        <td class="fbd-pname" title=${[tname, desc].filter(Boolean).join(' — ') || key}>${key}</td>
        <td class="fbd-pdir">out</td>
        <td class="fbd-pty">${tname}</td>
        <td class="fbd-pval"></td>
        <td class="fbd-pdesc" title=${desc}>${desc}</td>
      </tr>`;
    };
    return html`
      <div class="fbd-pinparams fbd-pinvisbox">
        <div class="fbd-pinhead">
          <b>pins</b>
          ${canCompact
            ? html`<label class="fbd-pinvisall" title="opt out of compact rendering — draw every pin of this block">
                <input type="checkbox" .checked=${!!b.fullpins}
                  @change=${(e: Event) =>
                    set((x) => (x.fullpins = (e.target as HTMLInputElement).checked ? true : undefined))} />
                <span>show all pins</span>
              </label>`
            : nothing}
        </div>
        <table class="fbd-devtbl fbd-pintbl">
          <colgroup>
            ${canCompact ? html`<col class="c-vis" />` : nothing}<col class="c-name" /><col class="c-dir" /><col class="c-ty" /><col class="c-val" /><col />
          </colgroup>
          ${sig.ins.map((pn, i) => inRow(pn, i))}${sig.outs.map((pn, i) => outRow(pn, i))}
        </table>
      </div>
    `;
  }

  /** Structural + type issues with severities (client-side check). */
  validateIssues(): TypeIssue[] {
    const out: TypeIssue[] = [];
    for (const m of this.validate()) out.push({ severity: 'error', message: m });
    const net = this.net;
    if (net && this.pou) out.push(...(this.inf ?? inferNetwork(net, this.pou, this.pous)).issues);
    return out;
  }

  /** Construct the block a palette token denotes (no mutation). */
  private mkPaletteBlock(
    t: string,
    net: Network,
    pos?: { x: number; y: number },
    fnKind?: 'fb' | 'function',
  ): Block {
    const at = pos ?? { x: this.nextBlockX(net, 'fb'), y: 2 };
    const base = {
      pos: at,
      params: {} as Record<string, string>,
      exec_order: 0,
      negated: [] as number[],
      comment: '',
    };
    if (t === 'var-in' || t === 'var-out')
      return {
        ...base,
        id: nextNodeId(this.pou!),
        kind: 'variable',
        type_ref: '',
        role: t === 'var-in' ? 'in' : 'out',
        name: `v${net.blocks.length}`,
      };
    if (t === 'ST')
      return {
        ...base,
        id: nextNodeId(this.pou!),
        kind: 'st',
        type_ref: 'ST',
        params: { CODE: 'OUT := IN;\n' },
        pins: [
          { name: 'IN', kind: 'var_input', type: 'REAL' },
          { name: 'OUT', kind: 'var_output', type: 'REAL' },
        ],
      };
    if (
      [
        'AND', 'OR', 'XOR', 'NOT', 'ADD', 'SUB', 'MUL', 'DIV',
        'GT', 'GE', 'LT', 'LE', 'EQ', 'NE', 'SEL', 'LIMIT', 'MUX',
        'MOVE', 'MIN', 'MAX', 'ABS', 'MOD', 'SHL', 'SHR',
      ].includes(t)
    )
      return { ...base, id: nextNodeId(this.pou!), kind: 'operator', type_ref: t };
    return { ...base, id: nextNodeId(this.pou!), kind: fnKind ?? 'fb', type_ref: t };
  }

  private addFromPalette(t: string, fnKind?: 'fb' | 'function'): void {
    /* wire-drop mode: a pending out-pin was released on empty
       canvas — place the picked block at the drop point and land
       the wire on its first type-compatible input */
    const wp = this.wirePick;
    this.wirePick = undefined;
    const net = this.net;
    const pou = this.pou;
    if (wp && net && pou) {
      this.mutate((n) => {
        const b = this.mkPaletteBlock(t, n, { x: wp.gx, y: wp.gy }, fnKind);
        n.blocks.push(b);
        const d = declaredPins(b, pou, this.pous);
        const rank = (l: string) =>
          l === 'exact' ? 3 : l === 'ok' ? 2 : l === 'narrow' ? 1 : 0;
        let best = -1;
        let bestRank = 0;
        d.ins.forEach((ty, i) => {
          const r = rank(coerce(wp.ty, ty));
          if (r > bestRank) { best = i; bestRank = r; }
        });
        if (best < 0) return;   /* no compatible input — block stays unwired */
        const srcBlk = n.blocks.find((x) => x.id === wp.srcBlock);
        const sel: PortSel =
          srcBlk &&
          (srcBlk.kind === 'fb' || srcBlk.kind === 'function' ||
           srcBlk.kind === 'device' || srcBlk.kind === 'st')
            ? (blockSig(srcBlk, this.pous).outs[
                outIndex(srcBlk, wp.srcPort, this.pous)
              ] ?? wp.srcPort)
            : wp.srcPort;
        const dst = { block: b.id, port: best as PortSel };
        const existing = n.wires.find(
          (w) => w.src.block === wp.srcBlock && samePort(w.src.port, sel),
        );
        if (existing) existing.dsts.push(dst);
        else
          n.wires.push({
            id: nextNodeId(pou),
            src: { block: wp.srcBlock, port: sel },
            dsts: [dst],
          });
      });
      return;
    }
    if (t === 'var-in') this.addBlock('variable', '', 'in');
    else if (t === 'var-out') this.addBlock('variable', '', 'out');
    else if (
      [
        'AND',
        'OR',
        'XOR',
        'NOT',
        'ADD',
        'SUB',
        'MUL',
        'DIV',
        'GT',
        'GE',
        'LT',
        'LE',
        'EQ',
        'NE',
        'SEL',
        'LIMIT',
        'MUX',
        'MOVE',
        'MIN',
        'MAX',
        'ABS',
        'MOD',
        'SHL',
        'SHR',
      ].includes(t)
    )
      this.addBlock('operator', t);
    else if (t === 'ST') {
      this.mutate((n) => {
        n.blocks.push({
          id: nextNodeId(this.pou!),
          kind: 'st',
          type_ref: 'ST',
          pos: { x: this.nextBlockX(n, 'st'), y: 2 },
          params: { CODE: 'OUT := IN;\n' },
          exec_order: 0,
          negated: [],
          comment: '',
          pins: [
            { name: 'IN', kind: 'var_input', type: 'REAL' },
            { name: 'OUT', kind: 'var_output', type: 'REAL' },
          ],
        });
      });
    } else this.addBlock('fb', t);
  }

  private selProps(): TemplateResult | typeof nothing {
    const net = this.net;
    if (!net) return nothing;
    if (this.selIds.size > 1) {
      return html`
        <div class="fbd-props">
          <b>${this.selIds.size} blocks</b>
          <button class="chip-btn" title="Align left edges" @click=${() => this.alignSel('x')}>
            align ⇤
          </button>
          <button class="chip-btn" title="Align top edges" @click=${() => this.alignSel('y')}>
            align ⤒
          </button>
          <button class="chip-btn" title="delete the selected blocks" @click=${() => this.deleteSel()}>Delete</button>
        </div>
      `;
    }
    const selId = [...this.selIds][0];
    const b = net.blocks.find((x) => x.id === selId);
    if (!b) return nothing;
    const set = (f: (blk: Block) => void) =>
      this.mutate((net2) => {
        const blk = net2.blocks.find((x) => x.id === selId);
        if (blk) f(blk);
      });
    return this.blockSettings(b, net, set, 'inline');
  }

  private blockSettings(
    b: Block,
    net: Network,
    set: (f: (blk: Block) => void) => void,
    scope: string,
  ): TemplateResult {
    const listId = `fbd-varnames-${scope}`;
    const ek = this.editKindFor(b);
    return html`
      <div class="fbd-props">
        <span class="plc-kind">b${b.id}</span>
        <b>${b.type_ref || b.kind}</b>
        <span class="plc-dim">${b.kind}</span>
        ${
          b.kind === 'variable'
            ? html`name
                <input
                  class="fbd-in"
                  list=${listId}
                  placeholder="declared var…"
                  .value=${b.name ?? ''}
                  @change=${(e: Event) => set((x) => (x.name = (e.target as HTMLInputElement).value || undefined))}
                />
                <datalist id=${listId}>
                  ${(this.pou?.interface ?? [])
                    .filter((v) => v.name)
                    .map((v) => html`<option value=${v.name}>${v.type}</option>`)}
                </datalist>
                role
                <select
                  class="fbd-in"
                  .value=${b.role ?? 'in'}
                  @change=${(e: Event) =>
                    set((x) => (x.role = (e.target as HTMLSelectElement).value as Block['role']))}
                >
                  <option value="in">in</option>
                  <option value="out">out</option>
                  <option value="in_out">in_out</option>
                </select>`
            : nothing
        }
        at
        <input
          class="fbd-in"
          .value=${b.at ?? ''}
          placeholder="%QX0.0"
          @change=${(e: Event) => set((x) => (x.at = (e.target as HTMLInputElement).value || undefined))}
        />
        ${
          b.kind === 'fb'
            ? html`inst
                <input
                  class="fbd-in"
                  .value=${b.instance ?? ''}
                  @change=${(e: Event) => set((x) => (x.instance = (e.target as HTMLInputElement).value || undefined))}
                />`
            : nothing
        }
        params
        <input
          class="fbd-in wide"
          .value=${Object.entries(b.params)
            .filter(([k]) => !(b.kind === 'st' && k === 'CODE'))
            .map(([k, v]) => `${k}=${v}`)
            .join(' ')}
          placeholder="PT=3s"
          title=${`pin=literal …; ${TIME_LITERAL_HINT}`}
          @change=${(e: Event) =>
            set((x) => {
              const p: Record<string, string> = {};
              for (const tok of (e.target as HTMLInputElement).value.split(/\s+/)) {
                const i = tok.indexOf('=');
                if (i > 0) p[tok.slice(0, i)] = tok.slice(i + 1);
              }
              if (x.kind === 'st' && x.params.CODE !== undefined) p.CODE = x.params.CODE;
              x.params = p;
            })}
        />
        comment
        <input
          class="fbd-in wide"
          .value=${b.comment}
          placeholder="block note"
          @change=${(e: Event) => set((x) => (x.comment = (e.target as HTMLInputElement).value))}
        />
        color
        <span class="fbd-colorctl">
          <input
            class="fbd-colorin"
            type="color"
            .value=${colorInputValue(b.bg_color)}
            title="block background color — default uses the theme canvas tint"
            @change=${(e: Event) =>
              set((x) => (x.bg_color = (e.target as HTMLInputElement).value || undefined))}
          />
          <button
            class="chip-btn"
            title="use the default block color"
            ?disabled=${!b.bg_color}
            @click=${() => set((x) => (x.bg_color = undefined))}
          >
            default
          </button>
        </span>
        <button class="chip-btn" title="delete this block" @click=${() => this.deleteSel()}>Delete</button>
      </div>
      ${b.kind === 'device' ? this.deviceEditor(b, set) : nothing}
      ${this.pinEditor(b, net, set)}
      ${b.kind === 'st' ? this.stBlockEditor(b, set) : nothing}
      ${
        ek
          ? html`<div class="fbd-props">
              <button
                class="chip-btn"
                title="open the ${ek} editor for this block"
                @click=${() => this.emitBlockEdit(ek, b)}
              >
                Edit ${ek}…
              </button>
            </div>`
          : nothing
      }
    `;
  }

  /** pin table + ST body for an inline `st` block. */
  private stBlockEditor(b: Block, set: (f: (blk: Block) => void) => void): TemplateResult {
    const pins = b.pins ?? [];
    const setPin = (i: number, patch: Partial<IfaceVar>) =>
      set((x) => {
        if (!x.pins) x.pins = [];
        x.pins[i] = { ...x.pins[i]!, ...patch };
      });
    return html`
      <div class="fbd-props fbd-stprops">
        <b>pins</b>
        ${pins.map(
          (p, i) => html`
            <span class="fbd-stpin">
              <input
                class="fbd-in"
                .value=${p.name}
                placeholder="NAME"
                @change=${(e: Event) => setPin(i, { name: (e.target as HTMLInputElement).value })}
              />
              <select
                .value=${p.kind}
                @change=${(e: Event) =>
                  setPin(i, { kind: (e.target as HTMLSelectElement).value as typeof p.kind })}
              >
                <option value="var_input">in</option>
                <option value="var_output">out</option>
                <option value="var_in_out">in_out</option>
                <option value="var">var</option>
              </select>
              <input
                class="fbd-in"
                .value=${p.type}
                placeholder="REAL"
                @change=${(e: Event) => setPin(i, { type: (e.target as HTMLInputElement).value })}
              />
              <input
                class="fbd-in"
                .value=${p.init ?? ''}
                placeholder="init"
                @change=${(e: Event) =>
                  setPin(i, { init: (e.target as HTMLInputElement).value || undefined })}
              />
              <button
                class="chip-btn"
                @click=${() => set((x) => x.pins?.splice(i, 1))}
                title="remove pin"
              >
                ×
              </button>
            </span>
          `,
        )}
        <button
          class="chip-btn"
          title="append an input pin to the ST block"
          @click=${() =>
            set((x) => {
              (x.pins ??= []).push({
                name: `P${(x.pins?.length ?? 0) + 1}`,
                kind: 'var_input',
                type: 'REAL',
              });
            })}
        >
          + pin
        </button>
        <textarea
          class="fbd-stcode"
          spellcheck="false"
          .value=${b.params.CODE ?? ''}
          @change=${(e: Event) =>
            set((x) => (x.params = { ...x.params, CODE: (e.target as HTMLTextAreaElement).value }))}
        ></textarea>
      </div>
    `;
  }

  private blockSvg(b: Block, net: Network) {
    const { w, h } = this.blockSize(b);
    const x = b.pos.x * GX;
    const y = b.pos.y * GX;
    const lay = this.pinLayout(b, net);
    const sel = this.selIds.has(b.id);
    const neg = new Set(b.negated);
    const hidden = this.hiddenPinCount(b, net);
    const commentFull = blockComment(b);
    const comment = fitComment(commentFull, w);
    const metaY = commentFull ? h - COMMENT_H - 4 : h - 4;
    const bg = cssColor(b.bg_color);
    const title =
      b.kind === 'variable' ? b.name || b.at || 'var' : blockDisplayTitle(b);
    /* second header line: the block type, shown whenever the title is a
       distinct label (HA entity name) rather than the type itself —
       never duplicated under a plain type title */
    const typeLine =
      b.type_ref && b.kind !== 'variable' && !title.startsWith(b.type_ref)
        ? b.type_ref
        : '';
    const flagged = this.diags?.some(
      (d) => d.fbd && d.fbd.node === b.id && d.fbd.sheet === this.netIndex,
    );
    const pinTyRaw = (dir: 'in' | 'out', i: number): Ty | undefined =>
      this.inf?.pin.get(`${b.id}:${dir}:${i}`);
    const pinTy = (dir: 'in' | 'out', i: number): string => {
      const t = pinTyRaw(dir, i);
      return t ? tyName(t) : '';
    };
    const bad = (pin?: string): boolean =>
      !!this.inf?.issues.some(
        (i) => i.block === b.id && i.severity === 'error' && (!pin || i.pin === pin),
      );
    const warn = (pin?: string): boolean =>
      !!this.inf?.issues.some(
        (i) => i.block === b.id && i.severity === 'warning' && (!pin || i.pin === pin),
      );
    const liveOf = (pn: string) =>
      this.pou ? livePin(this.pou, b, pn, this.values) : undefined;
    const pinTip = (blk: Block, pn: string, t: string, dir: 'in' | 'out', full: number): string => {
      const pv = dir === 'in' ? this.pinParam(blk, full) : undefined;
      if (!pn && !t && pv === undefined) return '';
      const head = `${pn}${pn && t ? ' : ' : ''}${t}`;
      const desc = pn ? pinDescription(blk.type_ref, pn, this.pous ?? [], dir, full) : undefined;
      const param =
        pv !== undefined
          ? `param = ${pv} — pinned to a literal; clear it in the block editor to wire this pin`
          : undefined;
      return [head, param, desc].filter(Boolean).join('\n');
    };
    const pinCls = (pn: string, dir: 'in' | 'out', full: number) =>
      `${bad(pn) ? 'err' : warn(pn) ? 'warn' : ''}${dir === 'in' && neg.has(full) ? ' negated' : ''}`;
    return svg`
      <g class="fbd-block ${sel ? 'sel' : ''} ${flagged || bad() ? 'diag' : ''}" data-block="${b.id}"
         data-type="${b.type_ref}" data-instance="${b.instance ?? ''}"
         transform="translate(${x} ${y})"
         @pointerenter=${(e: Event) => this.onBlockDocEnter(e, b)}
         @pointerleave=${hideBlockDoc}
         @pointerdown=${(e: PointerEvent) => this.onBlockDown(e, b)}
         @dblclick=${(e: MouseEvent) => this.onBlockDblClick(e, b)}
         @contextmenu=${(e: MouseEvent) => this.onBlockMenu(e, b)}>
        <rect class="fbd-rect" width="${w}" height="${h}" rx="3"
          style=${bg ? `fill:${bg}` : nothing}></rect>
        <text class="fbd-title" x="${w / 2}" y="${typeLine ? 10 : 13}">${title}</text>
        ${typeLine ? svg`<text class="fbd-subtitle" x="${w / 2}" y="20">${typeLine}</text>` : nothing}
        ${b.at ? svg`<text class="fbd-at" x="${w / 2}" y="${metaY}">${b.at}</text>` : nothing}
        ${
          hidden > 0
            ? svg`<text class="fbd-pinmore" x="${w / 2}" y="${metaY}" data-pinmore="${b.id}"
                @pointerdown=${(e: PointerEvent) => e.stopPropagation()}
                @click=${(e: MouseEvent) => {
                  e.stopPropagation();
                  this.openBlockEditor(b);
                }}
              ><title>${hidden} unwired pins hidden by compact rendering — click to open the block editor and enable pins</title>+${hidden} pins</text>`
            : nothing
        }
        ${
          comment
            ? svg`<text class="fbd-comment" x="${w / 2}" y="${h - 4}">
                <title>${commentFull}</title>${comment}</text>`
            : nothing
        }
        ${lay.ins.pins.map(({ full: i, name: pn }, row) => {
          const t = pinTy('in', i);
          const v = pn ? liveOf(pn) : undefined;
          const tip = pinTip(b, pn, t, 'in', i);
          const pv = this.pinParam(b, i);
          const pvShow =
            pv !== undefined ? (pv.length > 14 ? `${pv.slice(0, 13)}…` : pv) : undefined;
          return svg`
            <circle class="fbd-pin in ${pinCls(pn, 'in', i)} ${tyClass(pinTyRaw('in', i))}${pv !== undefined ? ' hasparam' : ''}" cx="0" cy="${ROW + row * ROW + ROW / 2}" r="${PIN_R}"
              data-node="${b.id}" data-pin="${i}"
              @pointerdown=${(e: PointerEvent) => e.stopPropagation()}
              @pointerup=${(e: PointerEvent) => this.onInPinUp(e, b, i)}
              @click=${(e: MouseEvent) => this.onPinClick(e, b, i)}
              @contextmenu=${(e: MouseEvent) => this.onPinMenu(e, b, i, 'in')}>
              ${tip ? svg`<title>${tip}</title>` : nothing}
            </circle>
            ${neg.has(i) ? svg`<circle class="fbd-neg" cx="0" cy="${ROW + row * ROW + ROW / 2}" r="${PIN_R + 2.5}"></circle>` : nothing}
            ${pn
              ? svg`<text class="fbd-pin-name" x="6" y="${ROW + row * ROW + ROW / 2 + 3}">${tip ? svg`<title>${tip}</title>` : nothing}${pn}${pvShow !== undefined ? svg`<tspan class="fbd-pin-param"> =${pvShow}</tspan>` : nothing}</text>`
              : pvShow !== undefined
                ? svg`<text class="fbd-pin-param" x="6" y="${ROW + row * ROW + ROW / 2 + 3}">=${pvShow}</text>`
                : nothing}
            ${v !== undefined ? svg`<text class="fbd-pin-live" x="6" y="${ROW + row * ROW + ROW / 2 + 14}">${fmtLive(v)}</text>` : nothing}
          `;
        })}
        ${lay.outs.pins.map(({ full: i, name: pn }, row) => {
          const t = pinTy('out', i);
          const v = pn ? liveOf(pn) : undefined;
          const tip = pinTip(b, pn, t, 'out', i);
          return svg`
            <circle class="fbd-pin out ${pinCls(pn, 'out', i)} ${tyClass(pinTyRaw('out', i))}" cx="${w}" cy="${ROW + row * ROW + ROW / 2}" r="${PIN_R}"
              data-node="${b.id}" data-pin="${i}"
              @pointerdown=${(e: PointerEvent) => this.onOutPinDown(e, b, i)}
              @contextmenu=${(e: MouseEvent) => this.onPinMenu(e, b, i, 'out')}>
              ${tip ? svg`<title>${tip}</title>` : nothing}
            </circle>
            ${pn ? svg`<text class="fbd-pin-name" x="${w - 6}" y="${ROW + row * ROW + ROW / 2 + 3}" text-anchor="end">${tip ? svg`<title>${tip}</title>` : nothing}${pn}</text>` : nothing}
            ${v !== undefined ? svg`<text class="fbd-pin-live" x="${w - 6}" y="${ROW + row * ROW + ROW / 2 + 14}" text-anchor="end">${fmtLive(v)}</text>` : nothing}
          `;
        })}
      </g>
    `;
  }

  private wireSvg(w: Wire, net: Network) {
    const sb = net.blocks.find((b) => b.id === w.src.block);
    if (!sb) return nothing;
    const si = outIndex(sb, w.src.port, this.pous);
    const from = this.outPinPos(sb, Math.max(0, si));
    const sel = this.selWire === w.id;
    const live =
      w.probe && this.values && this.pou
        ? resolveKey(probeKeys(this.pou, w.id), this.values)
        : undefined;
    const dstIssue = (): 'err' | 'warn' | '' => {
      let worst: 'err' | 'warn' | '' = '';
      for (const d of w.dsts) {
        const db = net.blocks.find((b) => b.id === d.block);
        if (!db) continue;
        const di = inIndex(db, d.port, this.pous);
        const name = blockSig(db, this.pous).ins[di];
        for (const is of this.inf?.issues ?? []) {
          if (is.block === db.id && is.pin === name) {
            if (is.severity === 'error') return 'err';
            worst = 'warn';
          }
        }
      }
      return worst;
    };
    const bad = dstIssue();
    /* net type: the source pin's type, falling back to the first typed
       destination — drives the wire color and the hover tooltip */
    const srcTy = this.inf?.pin.get(`${sb.id}:out:${Math.max(0, si)}`);
    const dstTys = w.dsts.map((d) => {
      const db = net.blocks.find((b) => b.id === d.block);
      if (!db) return undefined;
      return this.inf?.pin.get(`${db.id}:in:${Math.max(0, inIndex(db, d.port, this.pous))}`);
    });
    const wty = [srcTy, ...dstTys].find((t) => tyClass(t));
    const seen = new Set<string>();
    const tipParts: string[] = [];
    for (const t of [srcTy, ...dstTys]) {
      if (!t) continue;
      const n = tyName(t);
      if (!seen.has(n)) {
        seen.add(n);
        tipParts.push(n);
      }
    }
    const tip = tipParts.join(' → ');
    return svg`
      <g class="fbd-wire ${sel ? 'sel' : ''} ${w.probe ? 'probe' : ''} ${bad} ${tyClass(wty)}"
         @pointerdown=${(e: PointerEvent) => {
           this.selWire = w.id;
           this.selIds = new Set();
           this.selNote = undefined;
           e.stopPropagation();
         }}
         @contextmenu=${(e: MouseEvent) => this.onWireMenu(e, w)}>
        ${tip ? svg`<title>${tip}</title>` : nothing}
        ${
          live !== undefined
            ? svg`<text class="fbd-live" x="${from.x + 8}" y="${from.y - 5}">${String(
                this.values!.get(live),
              )}</text>`
            : nothing
        }
        ${w.dsts.map((d, di) => {
          const db = net.blocks.find((b) => b.id === d.block);
          if (!db) return nothing;
          const di2 = inIndex(db, d.port, this.pous);
          const to = this.inPinPos(db, Math.max(0, di2));
          const mx = (from.x + to.x) / 2;
          const pts = `${from.x},${from.y} ${mx},${from.y} ${mx},${to.y} ${to.x},${to.y}`;
          /* invisible fat hit line under the 1px visual — clicking
             *near* a wire selects it, not just pixel-perfect on it */
          return svg`<polyline class="fbd-line-hit" fill="none" stroke="transparent" stroke-width="12"
              points="${pts}"></polyline><polyline class="fbd-line" fill="none"
              points="${pts}"></polyline>`;
        })}
      </g>
    `;
  }

  private wireHandlesSvg(net: Network) {
    const w = net.wires.find((x) => x.id === this.selWire);
    if (!w) return nothing;
    const sb = net.blocks.find((b) => b.id === w.src.block);
    if (!sb) return nothing;
    const si = outIndex(sb, w.src.port, this.pous);
    const from = this.outPinPos(sb, Math.max(0, si));
    return svg`
      <g class="fbd-wire-ends">
        <circle class="fbd-wire-end" cx="${from.x}" cy="${from.y}" r="5"
          @pointerdown=${(e: PointerEvent) => this.onWireEndDown(e, w, 'src', -1)} />
        ${w.dsts.map((d, di) => {
          const db = net.blocks.find((b) => b.id === d.block);
          if (!db) return nothing;
          const di2 = inIndex(db, d.port, this.pous);
          const to = this.inPinPos(db, Math.max(0, di2));
          return svg`<circle class="fbd-wire-end" cx="${to.x}" cy="${to.y}" r="5"
            @pointerdown=${(e: PointerEvent) => this.onWireEndDown(e, w, 'dst', di)} />`;
        })}
      </g>
    `;
  }

  private resizeHandleSvg(net: Network) {
    if (this.selIds.size !== 1) return nothing;
    const b = net.blocks.find((x) => x.id === [...this.selIds][0]);
    if (!b) return nothing;
    const { w, h } = this.blockSize(b);
    return svg`<rect class="fbd-resize" x="${b.pos.x * GX + w - 7}"
      y="${b.pos.y * GX + h - 7}" width="12" height="12" rx="2"
      @pointerdown=${(e: PointerEvent) => this.onResizeDown(e, b)} />`;
  }

  private pendingSvg(net: Network) {
    const p = this.pending!;
    const sb = net.blocks.find((b) => b.id === p.block);
    if (!sb) return nothing;
    const from = this.outPinPos(sb, p.port);
    const ty = tyClass(this.inf?.pin.get(`${sb.id}:out:${p.port}`));
    return svg`<line class="fbd-line pend ${ty}" x1="${from.x}" y1="${from.y}" x2="${p.x}" y2="${p.y}"></line>`;
  }

  private pendingRecSvg(net: Network) {
    const r = this.pendingRec;
    if (!r) return nothing;
    const w = net.wires.find((x) => x.id === r.wire);
    if (!w) return nothing;
    let ax = 0;
    let ay = 0;
    if (r.end === 'src') {
      const sb = net.blocks.find((b) => b.id === w.src.block);
      if (!sb) return nothing;
      const si = outIndex(sb, w.src.port, this.pous);
      const fp = this.outPinPos(sb, Math.max(0, si));
      ax = fp.x; ay = fp.y;
    } else {
      const d = w.dsts[r.di];
      const db = d && net.blocks.find((b) => b.id === d.block);
      if (!db) return nothing;
      const di = inIndex(db, d!.port, this.pous);
      const fp = this.inPinPos(db, Math.max(0, di));
      ax = fp.x; ay = fp.y;
    }
    const mx = (ax + r.x) / 2;
    /* color the drag by the anchored end's type — the moving end is
       still unknown until it lands */
    let aty: Ty | undefined;
    if (r.end === 'src') {
      const d = w.dsts[r.di];
      const db = d && net.blocks.find((b) => b.id === d.block);
      if (db) aty = this.inf?.pin.get(`${db.id}:in:${Math.max(0, inIndex(db, d!.port, this.pous))}`);
    } else {
      const sb = net.blocks.find((b) => b.id === w.src.block);
      if (!sb) return nothing;
      const si = outIndex(sb, w.src.port, this.pous);
      aty = this.inf?.pin.get(`${sb.id}:out:${Math.max(0, si)}`);
    }
    return svg`<polyline class="fbd-line pend ${tyClass(aty)}" fill="none"
      points="${ax},${ay} ${mx},${ay} ${mx},${r.y} ${r.x},${r.y}"></polyline>`;
  }

  private marqueeSvg() {
    const m = this.marquee!;
    return svg`<rect class="fbd-marquee" x="${Math.min(m.x0, m.x1)}" y="${Math.min(
      m.y0,
      m.y1,
    )}" width="${Math.abs(m.x1 - m.x0)}" height="${Math.abs(m.y1 - m.y0)}"></rect>`;
  }
}

function samePort(a: PortSel, b: PortSel): boolean {
  return a === b;
}

customElements.define('fbd-canvas', FbdCanvas);
