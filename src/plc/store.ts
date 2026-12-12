/**
 * PLC project container + persistence.
 *
 * The working document is the fbd.v1 JSON (graphical sources) plus a
 * per-POU ST source map (textual sources — ST bodies are not part of
 * fbd.v1). Persisted in localStorage under `tether.plc.project.v1`;
 * import/export is canonical .fbd.json.
 */
import { CurveProfile } from './curve';
import { emptyProject, FbdProject, isFbdProject } from './model';
import { normalizeFbdNodeIds } from './normalize';
import type { MetaChannel } from './build';
import * as pa from './projectapi';
import { TuneCfg } from './tune';
import type { AlarmRule } from './alarms';
import type { HaProjectSignal } from './ha';
import type { RemoteTargetConfig } from './remote';
import { normalizeScreen, type HmiScreen } from '../hmi/screen';

export const PROJECT_STORAGE_KEY = 'tether.plc.project.v1';
const STORAGE_KEY = PROJECT_STORAGE_KEY;

export interface PlcProject {
  fbd: FbdProject;
  /** POU name → ST source text (POUs written in ST, not the FBD model). */
  stSources: Record<string, string>;
  /** stSources entries auto-attached from the backend library catalog.
      They remain visible/editable in the IDE, but compile inputs omit
      them while unmodified so the backend can resolve the library as a
      binary `.tplc` package when one is available. Editing an entry
      drops this marker and the customized source is compiled inline. */
  autoLibs?: Record<string, { lib: string; file: string }>;
  /** POU name → temperature profile being edited for it (Curves pane). */
  curves?: Record<string, CurveProfile>;
  /** POU name → autotune configuration being edited for it (Curves pane). */
  tunes?: Record<string, TuneCfg>;
  /** explicit deploy-map override (bridge text) injected into the
      package at build+deploy time; absent = use the compiler-generated
      DEPLOY_MAP. */
  deployMap?: string;
  /** stSources stem → project-relative file path the entry mirrors.
      Files opened from the project pane land here; edits write back
      via project_file_put, and the CLI skips the matching
      manifest.sources entry (the stSources copy is the same text). */
  fileMap?: Record<string, string>;
  /** user-defined alarm rules (Alarms pane) — compiled into the
      generated `AlarmRules` FBD program on demand. */
  alarms?: AlarmRule[];
  /** watch-pane expressions — persisted with the project so a debug
      session survives reloads and project switches. */
  watchExprs?: string[];
  /** source-level breakpoints (ST editor gutter) — definitions persist;
      armed state lives in the runtime and is reconciled by matching
      the expression text reported in DBG_BREAK_LIST. */
  srcBreaks?: SrcBreak[];
  /** instance-scoped Home Assistant signal catalog — entries created in
      the HA tab can later be inserted into FBD logic. */
  haSignals?: HaProjectSignal[];
  /** non-secret SSH deployment target settings. Passwords/private keys are
      deliberately not representable here — OpenSSH agent/config/keys own
      authentication on the serve host. */
  remoteTarget?: RemoteTargetConfig;
  /** authored HMI screens (WYSIWYG designer). Persisted in manifest.ui
      so screens travel with the project, git history and the compiled
      package's SourceManifest provenance section. */
  screens?: HmiScreen[];
  /** name of the screen the runtime viewer boots into. */
  activeScreen?: string;
}

/** a source-level breakpoint definition: suspend the task at the scan
    boundary when the expression (over this line's variable) turns true. */
export interface SrcBreak {
  /** editor buffer / symmap program name the line belongs to */
  pou: string;
  /** 1-based line number in the ST source */
  line: number;
  /** trigger expression, e.g. changed(Main.x) */
  expr: string;
  /** runtime task index the trigger is armed on */
  taskIdx: number;
}

export function emptyPlcProject(): PlcProject {
  return { fbd: emptyProject('untitled'), stSources: {} };
}

/** Tolerant parse of a persisted HMI screen list (drops malformed docs). */
function normalizeScreens(raw: unknown): HmiScreen[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: HmiScreen[] = [];
  for (const s of raw) {
    const n = normalizeScreen(s);
    if (n) out.push(n);
  }
  return out.length ? out : undefined;
}

export function loadProject(): PlcProject {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyPlcProject();
    const parsed = JSON.parse(raw);
    if (parsed && isFbdProject(parsed.fbd)) {
      normalizeFbdNodeIds(parsed.fbd);
      return {
        fbd: parsed.fbd,
        stSources: parsed.stSources && typeof parsed.stSources === 'object' ? parsed.stSources : {},
        curves: parsed.curves && typeof parsed.curves === 'object' ? parsed.curves : {},
        tunes: parsed.tunes && typeof parsed.tunes === 'object' ? parsed.tunes : {},
        deployMap: typeof parsed.deployMap === 'string' ? parsed.deployMap : undefined,
        fileMap:
          parsed.fileMap && typeof parsed.fileMap === 'object'
            ? (parsed.fileMap as Record<string, string>)
            : undefined,
        autoLibs:
          parsed.autoLibs && typeof parsed.autoLibs === 'object'
            ? (parsed.autoLibs as Record<string, { lib: string; file: string }>)
            : undefined,
        alarms: Array.isArray(parsed.alarms) ? parsed.alarms : undefined,
        watchExprs: Array.isArray(parsed.watchExprs)
          ? parsed.watchExprs.filter((x: unknown) => typeof x === 'string')
          : undefined,
        srcBreaks: Array.isArray(parsed.srcBreaks) ? parsed.srcBreaks : undefined,
        haSignals: Array.isArray(parsed.haSignals) ? parsed.haSignals : undefined,
        remoteTarget:
          parsed.remoteTarget && typeof parsed.remoteTarget === 'object'
            ? (parsed.remoteTarget as RemoteTargetConfig)
            : undefined,
        screens: normalizeScreens(parsed.screens),
        activeScreen:
          typeof parsed.activeScreen === 'string' ? parsed.activeScreen : undefined,
      };
    }
    // tolerate a bare fbd.v1 doc saved by an earlier version
    if (isFbdProject(parsed)) {
      normalizeFbdNodeIds(parsed);
      return { fbd: parsed, stSources: {} };
    }
  } catch {
    /* fall through to empty */
  }
  return emptyPlcProject();
}

export function saveProject(p: PlcProject): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
}

/* ---- backend project persistence (tplc serve project meta-ops) ----
   The canonical store is the project directory's `.tplc/project.json`
   (`manifest.ui` holds this PlcProject document).  localStorage stays
   as the offline fallback / pre-project cache. */

/** Parse a persisted UI document (manifest.ui or localStorage value). */
export function plcProjectFromJson(parsed: unknown): PlcProject | undefined {
  if (parsed && typeof parsed === 'object') {
    const u = parsed as Record<string, unknown>;
    if (u.fbd && isFbdProject(u.fbd)) {
      normalizeFbdNodeIds(u.fbd);
      return {
        fbd: u.fbd,
        stSources:
          u.stSources && typeof u.stSources === 'object'
            ? (u.stSources as Record<string, string>)
            : {},
        curves: u.curves && typeof u.curves === 'object' ? (u.curves as never) : undefined,
        tunes: u.tunes && typeof u.tunes === 'object' ? (u.tunes as never) : undefined,
        deployMap: typeof u.deployMap === 'string' ? u.deployMap : undefined,
        fileMap:
          u.fileMap && typeof u.fileMap === 'object'
            ? (u.fileMap as Record<string, string>)
            : undefined,
        autoLibs:
          u.autoLibs && typeof u.autoLibs === 'object'
            ? (u.autoLibs as Record<string, { lib: string; file: string }>)
            : undefined,
        alarms: Array.isArray(u.alarms) ? (u.alarms as never) : undefined,
        watchExprs: Array.isArray(u.watchExprs)
          ? u.watchExprs.filter((x): x is string => typeof x === 'string')
          : undefined,
        srcBreaks: Array.isArray(u.srcBreaks) ? (u.srcBreaks as never) : undefined,
        haSignals: Array.isArray(u.haSignals) ? (u.haSignals as never) : undefined,
        remoteTarget:
          u.remoteTarget && typeof u.remoteTarget === 'object'
            ? (u.remoteTarget as RemoteTargetConfig)
            : undefined,
        screens: normalizeScreens(u.screens),
        activeScreen: typeof u.activeScreen === 'string' ? u.activeScreen : undefined,
      };
    }
  }
  return undefined;
}

/**
 * Push the working document into the backend project manifest
 * (`manifest.ui`).  Best-effort: resolves false when no project is
 * open or the backend is unreachable — callers ignore the result.
 */
export async function saveProjectRemote(ch: MetaChannel, p: PlcProject): Promise<boolean> {
  try {
    const info = await pa.projectGet(ch);
    if (!info) return false;
    const manifest: pa.ProjectManifest = {
      ...(info.manifest ?? {}),
      name: info.name || p.fbd.project || 'project',
      ui: p,
    };
    await pa.projectSave(ch, manifest);
    return true;
  } catch {
    return false;
  }
}

/**
 * Hydrate the working document from the backend project manifest.
 * Returns undefined when no project is open or it has no `ui` doc.
 */
export async function loadRemoteProject(ch: MetaChannel): Promise<PlcProject | undefined> {
  try {
    const info = await pa.projectGet(ch);
    return info ? plcProjectFromJson(info.manifest?.ui) : undefined;
  } catch {
    return undefined;
  }
}

/** Current backend project info for the Project pane (undefined = none). */
export async function remoteProjectInfo(ch: MetaChannel): Promise<pa.ProjectInfo | undefined> {
  return pa.projectGet(ch);
}

/** Parse an imported .fbd.json document into a PlcProject. */
export function importFbdJson(text: string): PlcProject {
  const parsed: unknown = JSON.parse(text);
  if (!isFbdProject(parsed)) throw new Error('not an fbd.v1 project document');
  normalizeFbdNodeIds(parsed);
  return { fbd: parsed, stSources: {} };
}

/** Canonical export — the fbd.v1 document only. */
export function exportFbdJson(p: PlcProject): string {
  return `${JSON.stringify(p.fbd, null, 1)}\n`;
}
