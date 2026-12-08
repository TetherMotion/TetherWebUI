/** composition layer: ST navigation, source breakpoints, usages and rename. */
import {ctlErrText, DbgSym } from '../ctl';
import type { StEditor, StNavEvent } from '../st-editor';
import {
  declaredPous as declaredPousIn,
  findDefinition,
  instanceType,
  renameInSource,
  renameMemberAccesses,
  renamePou,
  stWorld,
  stVarSections,
} from '../stnav';
import type { DefTarget, StWorld, Usage } from '../stnav';
import { Pou } from '../model';
import { writeScalar } from '../mon';
import type { CatalogEntry } from '../../protocol';
import { codecForSym } from './utils';
import type { TetherPlcIde } from '../plc-ide';

export class StNavCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  stNavWorld(): StWorld {
    return stWorld({ fbd: this.host.project.fbd, stSources: this.host.project.stSources });
  }

  onStNav(e: CustomEvent<StNavEvent>): void {
    const d = e.detail;
    const pou = this.host.project.fbd.pous.find((p) => p.id === this.host.selPou) ?? this.host.project.fbd.pous[0];
    if (!pou) return;
    if (d.action === 'goto' && d.target) void this.stGoto(d.target, pou);
    else if (d.action === 'usages') this.host.usagesPanel = { name: d.name ?? '', list: d.usages ?? [] };
    else if (d.action === 'rename' && d.name !== undefined && d.from !== undefined)
      void this.stRename(d.name, pou, d.from);
  }

  // ---- source-level breakpoints --------------------------------------

  /** gutter lines for an st-editor buffer: line → armed. Memoized — the
      editor reconfigures its gutter whenever the Map identity changes,
      so identical sets must reuse the object. */
  breakLinesFor(pouName: string): Map<number, boolean> {
    const bps = (this.host.project.srcBreaks ?? []).filter((b) => b.pou === pouName);
    const sig = bps
      .map((b) => `${b.line}:${this.host.bpHandles.has(`${b.pou}:${b.line}`) ? 1 : 0}`)
      .sort()
      .join(',');
    const memo = this.host.bpLinesMemo.get(pouName);
    if (memo && memo.sig === sig) return memo.lines;
    const lines = new Map<number, boolean>();
    for (const b of bps) lines.set(b.line, this.host.bpHandles.has(`${b.pou}:${b.line}`));
    this.host.bpLinesMemo.set(pouName, { sig, lines });
    return lines;
  }

  /** toggle handler for `st-break` gutter clicks. `custom` (shift-click)
      opens the expression dialog instead of arming the derived
      changed() default — any trigger expression over symmap paths is
      valid (see Debug → Tasks → arm expr). */
  onStBreak(pouName: string, line: number, custom = false, text?: string): void {
    const bps = this.host.project.srcBreaks ?? [];
    const idx = bps.findIndex((b) => b.pou === pouName && b.line === line);
    const key = `${pouName}:${line}`;
    if (idx >= 0) {
      const bp = bps[idx]!;
      const handle = this.host.bpHandles.get(key);
      if (handle !== undefined) {
        /* armed — disarm and remove the definition entirely */
        void this.host.deployCtl.ctlOp('breakpoint clear', () => this.host.ctl.dbgBreakClear(handle)).then(() => {
          this.host.bpHandles.delete(key);
          this.host.project.srcBreaks = (this.host.project.srcBreaks ?? []).filter(
            (b) => !(b.pou === pouName && b.line === line),
          );
          this.host.save();
          this.host.deployCtl.refreshCtl();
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
      this.host.flash('no variable on this line — breakpoints trigger on a variable change');
      return;
    }
    void (async () => {
      /* multi-program packages qualify symmap paths PROGRAM.var —
         probe which spelling the running program actually uses */
      const path = await this.probeSymPath(pouName, v);
      const derived = `changed(${path})`;
      if (custom) {
        void this.host.promptInput(
          `breakpoint at ${pouName} line ${line} — trigger expression`,
          derived,
          'paths are symmap names — bare (x) in single-program packages, PROGRAM.x ' +
            'once several programs compile in; changed()/rising()/falling(), comparisons, && || arithmetic. ' +
            'The task suspends at the scan boundary when the expression turns true.',
        ).then((text) => {
          const expr = text?.trim();
          if (!expr) return;
          const bp = { pou: pouName, line, expr, taskIdx: 0 };
          this.host.project.srcBreaks = [...(this.host.project.srcBreaks ?? []), bp];
          this.host.save();
          void this.armSrcBreak(bp);
        });
        return;
      }
      const bp = { pou: pouName, line, expr: derived, taskIdx: 0 };
      this.host.project.srcBreaks = [...bps, bp];
      this.host.save();
      void this.armSrcBreak(bp);
    })();
  }

  /** the symmap spelling for a var path: bare in single-program
      packages, PROGRAM.var once more than one program compiles in.
      Probe both — the runtime answer is authoritative however the
      package was built. Dotted GVL/member paths probe verbatim first,
      so GVL1.x and t1.Q pass through untouched in either layout. */
  async probeSymPath(pouName: string, path: string): Promise<string> {
    try {
      await this.host.ctl.dbgResolve(path);
      return path;
    } catch {
      /* not the bare spelling */
    }
    const qualified = `${pouName}.${path}`;
    try {
      await this.host.ctl.dbgResolve(qualified);
      return qualified;
    } catch {
      /* fall back to bare — the arm error names the term either way */
    }
    return path;
  }

  /** arm a source breakpoint on the runtime; the handle is session
      state, reconciliation happens in refreshCtl via the expr text. */
  async armSrcBreak(bp: {
    pou: string;
    line: number;
    expr: string;
    taskIdx: number;
  }): Promise<void> {
    if (this.host.ctlOk === false) {
      this.host.flash('backend unreachable — connect first, then click the breakpoint again');
      this.host.requestUpdate();
      return;
    }
    try {
      const h = await this.host.ctl.dbgBreakExpr(bp.taskIdx, bp.expr);
      this.host.bpHandles.set(`${bp.pou}:${bp.line}`, h);
      this.host.flash(
        `breakpoint armed: ${bp.expr} — task suspends at the scan boundary when it turns true`,
      );
      this.host.deployCtl.refreshCtl();
    } catch (e) {
      this.host.flash(`breakpoint arm failed: ${ctlErrText(e)}`);
      this.host.requestUpdate();
    }
  }

  /** extract the trigger variable for a line: the assignment target if
      present, else the first identifier that is a declared var of the
      buffer. Returns the symmap path — BARE names (`x`, `t1.Q`):
      program-instance prefixes are not part of the runtime resolver's
      naming (verified against DBG_RESOLVE). */
  pickLineVar(pouName: string, line: number, clickText?: string): string | undefined {
    /* the gutter click carries the line text (the editor document is
       authoritative); falling back to the project model covers
       programmatic callers */
    const lineText =
      clickText ??
      (this.host.project.stSources[pouName] ?? this.stSourcesOfPou(pouName) ?? '').split('\n')[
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
  stSourcesOfPou(pouName: string): string | undefined {
    return this.host.project.stSources[pouName];
  }

  /** reconcile armed handles against the runtime break list — expr
      triggers carry their source text since DBG_BREAK_LIST v2. */
  reconcileSrcBreaks(): void {
    const bps = this.host.project.srcBreaks ?? [];
    const runtime = (this.host.breaks ?? []).filter((b) => b.cmp === 0xff && b.src);
    let changed = false;
    for (const bp of bps) {
      const key = `${bp.pou}:${bp.line}`;
      const hit = runtime.find((r) => r.src === bp.expr && !r.stale);
      const cur = this.host.bpHandles.get(key);
      if (hit && cur !== hit.handle) {
        this.host.bpHandles.set(key, hit.handle);
        changed = true;
      } else if (!hit && cur !== undefined) {
        this.host.bpHandles.delete(key);
        changed = true;
      }
    }
    if (changed) this.host.requestUpdate();
  }

  /** open `pouName`'s ST source (fbd POU or attached lib file) at `off`. */
  async openStSource(pouName: string, off?: number): Promise<boolean> {
    const pou = this.host.project.fbd.pous.find((p) => p.name.toUpperCase() === pouName.toUpperCase());
    if (pou) {
      this.host.selPou = pou.id;
      this.host.selLib = undefined;
      this.host.alarmsEventsCtl.gotoActivity('program', 'st');
    } else if (this.host.project.stSources[pouName]) {
      this.host.selLib = pouName;
      this.host.selPou = '';
      this.host.alarmsEventsCtl.gotoActivity('program', 'st');
    } else {
      /* lib file whose key differs from the POU name — find the source
         that declares it */
      const key = Object.keys(this.host.project.stSources).find((k) =>
        declaredPousIn(this.host.project.stSources[k]!).some(
          (d) => d.name.toUpperCase() === pouName.toUpperCase(),
        ),
      );
      if (!key) return false;
      this.host.selLib = key;
      this.host.selPou = '';
      this.host.alarmsEventsCtl.gotoActivity('program', 'st');
      pouName = key;
    }
    if (off !== undefined) {
      await this.host.updateComplete;
      this.host.querySelector<StEditor>('st-editor')?.jumpTo(off);
    }
    return true;
  }

  async stGoto(t: DefTarget, fromPou: Pou): Promise<void> {
    switch (t.kind) {
      case 'pou': {
        /* prefer the declaring source + decl offset (covers lib files) */
        const key = t.source ?? t.pou;
        if (t.offset !== undefined && this.host.project.stSources[key]) {
          await this.openStSource(key, t.offset);
          return;
        }
        await this.openStSource(t.pou);
        return;
      }
      case 'var': {
        if (t.source && this.host.project.stSources[t.source]) {
          await this.openStSource(t.source, t.offset);
        } else {
          const pou = this.host.project.fbd.pous.find(
            (p) => p.name.toUpperCase() === t.pou.toUpperCase(),
          );
          if (pou) {
            this.host.selPou = pou.id;
            this.host.selLib = undefined;
            this.host.alarmsEventsCtl.gotoActivity('program', 'st');
          }
        }
        return;
      }
      case 'member': {
        const src = this.host.project.stSources[fromPou.name] ?? '';
        const ty = instanceType(src, t.instance);
        if (!ty) return;
        /* find the source declaring the FB type, then the member decl */
        const key = Object.keys(this.host.project.stSources).find(
          (k) =>
            k.toUpperCase() === ty.toUpperCase() ||
            declaredPousIn(this.host.project.stSources[k]!).some(
              (d) => d.name.toUpperCase() === ty.toUpperCase(),
            ),
        );
        if (!key) {
          await this.openStSource(ty);
          return;
        }
        const fsrc = this.host.project.stSources[key]!;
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

  onUsageClick(u: Usage): void {
    if (!u.where.startsWith('st:')) return;
    void this.openStSource(u.where.slice(3), u.offset);
  }

  /** rename the symbol under the caret. POU renames are project-wide;
      var/member renames are scoped to the declaring POU's source +
      `inst.member` accesses (named-arg call sites are flagged by the
      compiler if they go stale). */
  async stRename(name: string, pou: Pou, at: number): Promise<void> {
    const world = this.stNavWorld();
    const src = this.host.project.stSources[pou.name] ?? '';
    const t = findDefinition(world, pou.name, src, at);
    const nw = await this.host.promptInput(
      `Rename '${name}' to:`,
      name,
      'identifiers: letters, digits, underscore',
    );
    if (!nw || nw === name || !/^[A-Za-z_]\w*$/.test(nw)) return;

    if (t?.kind === 'pou') {
      const r = renamePou(world, t.pou, nw);
      this.host.project.stSources = r.stSources;
      for (const p of this.host.project.fbd.pous)
        if (p.name.toUpperCase() === t.pou.toUpperCase()) p.name = nw;
      for (const tk of this.host.project.fbd.tasks ?? []) {
        const progs = (tk as { programs?: string[] }).programs;
        if (progs)
          for (let i = 0; i < progs.length; i++)
            if (progs[i]!.toUpperCase() === t.pou.toUpperCase()) progs[i] = nw;
      }
      this.host.save();
      this.host.status = `renamed ${t.pou} → ${nw}`;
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
      this.host.status = 'rename failed — could not find where this name is declared';
      return;
    }
    const sym = t?.kind === 'member' ? t.member : name;
    /* source key: fbd pou name, or the lib file declaring it */
    const key = this.host.project.stSources[pouName]
      ? pouName
      : Object.keys(this.host.project.stSources).find(
          (k) =>
            k.toUpperCase() === pouName.toUpperCase() ||
            declaredPousIn(this.host.project.stSources[k]!).some(
              (d) => d.name.toUpperCase() === pouName.toUpperCase(),
            ),
        );
    if (key) {
      this.host.project.stSources[key] = renameInSource(this.host.project.stSources[key]!, sym, nw);
    }
    /* member accesses in every other source */
    for (const [k, v] of Object.entries(this.host.project.stSources)) {
      if (k === key) continue;
      this.host.project.stSources[k] = renameMemberAccesses(v, pouName, sym, nw);
    }
    /* fbd.v1 interface + variable blocks of the declaring POU */
    const dp = this.host.project.fbd.pous.find((p) => p.name.toUpperCase() === pouName.toUpperCase());
    if (dp) {
      for (const v of dp.interface) if (v.name.toUpperCase() === sym.toUpperCase()) v.name = nw;
      for (const net of dp.networks)
        for (const b of net.blocks)
          if (b.kind === 'variable' && b.name?.toUpperCase() === sym.toUpperCase()) b.name = nw;
    }
    this.host.save();
    this.host.status = `renamed ${sym} → ${nw} in ${pouName}`;
  }

  /** for `inst.member`, find the POU type `inst` is declared as. */
  memberPouName(pou: Pou, inst: string, member: string): string | undefined {
    void member;
    const src = this.host.project.stSources[pou.name] ?? '';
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
  async onImageForce(entry: CatalogEntry, input: HTMLInputElement): Promise<void> {
    const hub = this.host.hub;
    if (!hub) return;
    const m = /^plc\.image\.[IQM]\.ch\.(.+)$/.exec(entry.name);
    if (!m) return;
    const name = m[1]!;
    const text = input.value.trim();
    if (!text) return;
    let sym: DbgSym;
    try {
      sym = await this.host.ctl.dbgResolve(name);
    } catch (e) {
      this.host.flash(`cannot force ${name}: ${ctlErrText(e)}`);
      return;
    }
    /* SMAP kind 10 = the image-channel entry itself — its "offset" is
       an image byte, not a blob offset; only the var entry is forceable */
    if (sym.kind === 10) {
      this.host.flash(`${name}: this channel has no program variable to force`);
      return;
    }
    const codec = codecForSym(sym);
    let bytes: Uint8Array;
    try {
      bytes = codec.encode(text);
    } catch (e) {
      this.host.flash(`cannot force ${name}: ${ctlErrText(e)}`);
      return;
    }
    if (bytes.length !== sym.size) {
      this.host.flash(
        `${name}: ${codec.label} writes ${bytes.length} B but the variable is ${sym.size} B`,
      );
      return;
    }
    try {
      await this.host.ctl.dbgForce(sym.offset, bytes);
      input.value = '';
      this.host.flash(`${name} := ${text} — input forced until cleared`);
    } catch (e) {
      this.host.flash(`cannot force ${name}: ${ctlErrText(e)}`);
    }
  }

  /** Write a scalar value to a writable catalog param (the force path). */
  async onForce(entry: CatalogEntry, input: HTMLInputElement): Promise<void> {
    const hub = this.host.hub;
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
      this.host.flash(`${entry.name}: not a number`);
      return;
    }
    try {
      await writeScalar(hub.client, entry, v);
      input.value = '';
      this.host.flash(`${entry.name} := ${v}`);
    } catch (e) {
      this.host.flash(`write failed: ${ctlErrText(e)}`);
    }
  }

  // ---- render --------------------------------------------------------

  /** Catalog + project names for datalist-driven symbol/signal fields
      (watch, alarm rules, task triggers, debug reads, historian): every
      ctl-exported signal/param as `plc.<name>` plus project-side names —
      `GVL.<var>`, `<POU>.<var>`, and located `%I/%Q/%M` addresses. */
  sigNameOptions(): string[] {
    const names = new Set<string>();
    for (const e of [...(this.host.hub?.signals ?? []), ...(this.host.hub?.params ?? [])]) {
      names.add(`plc.${e.name}`);
      names.add(e.name);
    }
    const f = this.host.project.fbd;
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
}
