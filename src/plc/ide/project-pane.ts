/** composition layer: project workspace, git, file sync and program table. */
import { html, nothing, TemplateResult } from 'lit';
import {ctlErrText, ProgStatus } from '../ctl';
import { plcProjectFromJson, remoteProjectInfo, saveProject } from '../store';
import * as pa from '../projectapi';
import { parseDeployMap } from '../deploymap';
import { fmtDur } from './utils';
import type { TetherPlcIde } from '../plc-ide';

export class ProjectPaneCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  projInfoLoaded = false;
  projInfoProbed = false;
  projEdit: Record<string, string> = {};
  /* project-file mirroring: stSources stems that back a real project
     file (fileMap) write edits back via project_file_put, debounced */
  fileDirty = new Set<string>();
  fileSyncTimer?: number;
  filePreview?: { path: string; content: string };

  async refreshProjectPane(): Promise<void> {
    this.host.projBusy = true;
    try {
      const [info, files, entries, commits, recent, branch] = await Promise.all([
        remoteProjectInfo(this.host.ctl),
        pa.projectFiles(this.host.ctl),
        pa.gitStatus(this.host.ctl),
        pa.gitLog(this.host.ctl, 30),
        pa.projectsRecent(this.host.ctl),
        pa.gitBranch(this.host.ctl),
      ]);
      this.host.projInfo = info;
      this.host.projFiles = files;
      this.host.gitEntries = entries;
      this.host.gitCommits = commits;
      this.host.projRecent = recent;
      this.host.gitBranch = branch;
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
      this.host.projBusy = false;
      this.host.publishPlcState();
      this.host.requestUpdate();
    }
  }

  /** Open a project file from the Project pane. `.st` sources mirror
      into stSources as a file-backed lib tab (edits write back via
      project_file_put); other text files preview inline. */
  async openProjectFile(path: string): Promise<void> {
    const f = await pa.projectFileGet(this.host.ctl, path);
    if (!f) {
      this.host.flash(`cannot read ${path} — is a project open on the backend?`);
      return;
    }
    if (!/\.st$/i.test(path)) {
      this.filePreview = { path, content: f.content };
      this.host.requestUpdate();
      return;
    }
    const base = (path.split('/').pop() ?? path).replace(/\.st$/i, '');
    const sanitize = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_') || 'src';
    let stem = sanitize(base);
    for (
      let n = 2;
      this.host.project.stSources[stem] !== undefined && this.host.project.fileMap?.[stem] !== path;
      n++
    )
      stem = `${sanitize(base)}_${n}`;
    /* only (re)import when the stem isn't already this file's mirror —
       re-clicking an open file must not clobber in-flight edits */
    if (this.host.project.stSources[stem] === undefined || this.host.project.fileMap?.[stem] !== path) {
      this.host.project.stSources[stem] = f.content;
      (this.host.project.fileMap ??= {})[stem] = path;
      this.host.save();
    }
    this.host.openTab(stem, 'lib');
  }

  queueFileSync(key: string): void {
    this.fileDirty.add(key);
    if (this.fileSyncTimer !== undefined) clearTimeout(this.fileSyncTimer);
    this.fileSyncTimer = window.setTimeout(() => void this.flushFileSync(), 800);
  }

  /** push dirty file-backed stSources back to their project paths. */
  async flushFileSync(): Promise<void> {
    this.fileSyncTimer = undefined;
    const keys = [...this.fileDirty];
    this.fileDirty.clear();
    for (const k of keys) {
      const path = this.host.project.fileMap?.[k];
      const src = this.host.project.stSources[k];
      if (path && src !== undefined) await pa.projectFilePut(this.host.ctl, path, src).catch(() => {});
    }
  }

  /** Adopt backend project info as THE open project: swap the IDE
      document to its manifest.ui (when present), reset editor tabs —
      the IDE scope is exactly one project at a time. */
  adoptProjectInfo(info: pa.ProjectInfo, verb: string): void {
    this.host.projInfo = info;
    const rp = plcProjectFromJson(info.manifest?.ui);
    if (rp) {
      this.host.project = rp;
      this.host.selPou = rp.fbd.pous[0]?.id ?? '';
      this.host.selNet = 0;
      this.host.selLib = undefined;
      this.host.tabs = [];
      this.host.activeTab = undefined;
      saveProject(rp);
    }
    this.host.projPickerOpen = false;
    this.host.flash(`${verb}: ${info.name} (${info.root})`);
    void this.refreshProjectPane();
    this.host.publishPlcState();
    this.host.requestUpdate();
  }

  async projOpenDir(path: string): Promise<void> {
    this.host.projBusy = true;
    try {
      const info = await pa.projectOpen(this.host.ctl, path);
      this.adoptProjectInfo(info, 'project opened');
    } catch (e) {
      this.host.flash(`open failed: ${ctlErrText(e)}`);
    } finally {
      this.host.projBusy = false;
      this.host.requestUpdate();
    }
  }

  /** Create + open a new project workspace at `path` (scaffolds
      .tplc/, src/, git repo via the backend). */
  async projCreateDir(path: string): Promise<void> {
    this.host.projBusy = true;
    try {
      const info = await pa.projectNew(this.host.ctl, path, this.host.projPickerName.trim() || undefined);
      this.adoptProjectInfo(info, 'project created');
    } catch (e) {
      this.host.flash(`create failed: ${ctlErrText(e)}`);
    } finally {
      this.host.projBusy = false;
      this.host.requestUpdate();
    }
  }

  /** Public hook for the shell navbar project selector. */
  openProjectPicker(): void {
    this.host.projPickerOpen = true;
    void this.refreshProjectPane();
    this.host.requestUpdate();
  }

  /** Project/workspace picker — the single place projects are
      selected or created (shell navbar + Configure → Project). */
  projectPicker(): TemplateResult {
    const info = this.host.projInfo;
    const current = info?.root ?? '';
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) {
            this.host.projPickerOpen = false;
            this.host.requestUpdate();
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
            this.host.projRecent.length
              ? html`<div class="plc-tpl-sub">Recent workspaces</div>
                  <div class="plc-projrecent-list">
                    ${this.host.projRecent.map(
                      (r) => html`
                        <button
                          class="plc-projrecent${r === current ? ' current' : ''}"
                          title=${r === current ? 'current project' : `open ${r}`}
                          ?disabled=${this.host.projBusy || r === current}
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
              .value=${this.host.projPickerPath}
              @input=${(ev: Event) => {
                this.host.projPickerPath = (ev.target as HTMLInputElement).value;
              }}
            />
            <input
              class="fbd-in"
              placeholder="name (optional)"
              .value=${this.host.projPickerName}
              @input=${(ev: Event) => {
                this.host.projPickerName = (ev.target as HTMLInputElement).value;
              }}
            />
            <button
              class="chip-btn"
              title="open the project at this path (adopts or initializes .tplc/project.json)"
              ?disabled=${this.host.projBusy || !this.host.projPickerPath.trim()}
              @click=${() => void this.projOpenDir(this.host.projPickerPath.trim())}
            >
              open
            </button>
            <button
              class="chip-btn primary"
              title="create a new project workspace at this path — scaffolds .tplc/, src/main.st and a git repo"
              ?disabled=${this.host.projBusy || !this.host.projPickerPath.trim()}
              @click=${() => void this.projCreateDir(this.host.projPickerPath.trim())}
            >
              new project
            </button>
          </div>
          <div class="plc-tpl-foot">
            <button
              class="chip-btn"
              title="project settings — manifest, files and git live under Configure → Project"
              @click=${() => {
                this.host.projPickerOpen = false;
                this.host.alarmsEventsCtl.gotoActivity('configure', 'project');
              }}
            >
              project settings…
            </button>
            <button
              class="chip-btn"
              title="close the picker"
              @click=${() => {
                this.host.projPickerOpen = false;
                this.host.requestUpdate();
              }}
            >
              close
            </button>
          </div>
        </div>
      </div>
    `;
  }

  async projSaveManifest(): Promise<void> {
    const info = this.host.projInfo;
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
      ui: this.host.project,
    };
    try {
      await pa.projectSave(this.host.ctl, manifest);
      this.host.flash('project manifest saved');
    } catch (err) {
      this.host.flash(`save failed: ${ctlErrText(err)}`);
    }
  }

  async projGitCommit(): Promise<void> {
    const msg = this.host.gitMsg.trim();
    if (!msg) return;
    try {
      const short = await pa.gitCommit(this.host.ctl, msg);
      this.host.gitMsg = '';
      this.host.flash(short ? `committed ${short}` : 'commit failed');
      await this.refreshProjectPane();
    } catch (e) {
      this.host.flash(`commit failed: ${ctlErrText(e)}`);
    }
  }

  async projGitDiff(path?: string): Promise<void> {
    this.host.gitDiffText = await pa.gitDiff(this.host.ctl, path);
    this.host.requestUpdate();
  }

  projectPane(): TemplateResult {
    if (!this.projInfoLoaded && !this.host.projBusy) void this.refreshProjectPane();
    const info = this.host.projInfo;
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
            .value=${this.host.projOpenPath}
            @input=${(ev: Event) => {
              this.host.projOpenPath = (ev.target as HTMLInputElement).value;
            }}
          />
          <button
            class="chip-btn"
            title="open the project directory at the entered path"
            ?disabled=${this.host.projBusy || !this.host.projOpenPath.trim()}
            @click=${() => void this.projOpenDir(this.host.projOpenPath.trim())}
          >
            open
          </button>
          <button
            class="chip-btn"
            title="reload project info, file list, and git status"
            ?disabled=${this.host.projBusy}
            @click=${() => void this.refreshProjectPane()}
          >
            refresh
          </button>
        </div>
        ${
          this.host.projRecent.length
            ? html`<div class="plc-dim">recent:</div>
                ${this.host.projRecent.map(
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

                <h4>Files (${this.host.projFiles.length})</h4>
                <div class="plc-projfiles">
                  ${this.host.projFiles.slice(0, 200).map(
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
                            void pa.gitDiff(this.host.ctl, f.path).then((d) => {
                              this.host.gitDiffText = d;
                              this.host.requestUpdate();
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

                <h4>Git ${info.git ? html`<code>${this.host.gitBranch}</code>` : nothing}</h4>
                ${
                  this.host.gitEntries.length
                    ? html`<div class="plc-projgit">
                        ${this.host.gitEntries.map(
                          (g) =>
                            html`<div class="plc-progmeta">
                              <code>${g.status}</code> ${g.path}
                              <button
                                class="chip-btn"
                                title="show the git diff for this file"
                                @click=${() =>
                                  void pa.gitDiff(this.host.ctl, g.path).then((d) => {
                                    this.host.gitDiffText = d;
                                    this.host.requestUpdate();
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
                    .value=${this.host.gitMsg}
                    @input=${(ev: Event) => {
                      this.host.gitMsg = (ev.target as HTMLInputElement).value;
                    }}
                    @keydown=${(ev: KeyboardEvent) => {
                      if (ev.key === 'Enter') void this.projGitCommit();
                    }}
                  />
                  <button
                    class="chip-btn"
                    title="commit all working-tree changes with the typed message"
                    ?disabled=${!this.host.gitMsg.trim()}
                    @click=${() => void this.projGitCommit()}
                  >
                    commit all
                  </button>
                </div>
                ${
                  this.host.gitDiffText != null
                    ? html`<pre class="plc-diff">${this.host.gitDiffText || '(no diff)'}</pre>`
                    : nothing
                }
                <h4>History</h4>
                <div class="plc-projgit">
                  ${this.host.gitCommits.map(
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

  progTable(p: ProgStatus): TemplateResult {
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
                            @click=${() => this.host.deployCtl.ctlOp('resume', () => this.host.ctl.taskResume(i))}
                          >
                            resume</button
                          ><button
                            class="chip-btn"
                            title="step the suspended task once"
                            @click=${() => this.host.deployCtl.ctlOp('step', () => this.host.ctl.taskStep(i, 1))}
                          >
                            step</button
                          ><button
                            class="chip-btn"
                            title="step the suspended task 10 times"
                            @click=${() => this.host.deployCtl.ctlOp('step×10', () => this.host.ctl.taskStep(i, 10))}
                          >
                            +10
                          </button>`
                      : html`<button
                          class="chip-btn"
                          title="suspend this task until resumed or stepped"
                          ?disabled=${p.state !== 1}
                          @click=${() => this.host.deployCtl.ctlOp('suspend', () => this.host.ctl.taskSuspend(i))}
                        >
                          suspend
                        </button>`
                  }
                </td>
              </tr>`,
          )}
        </tbody>
      </table>
      ${this.progMeta(p)} ${this.programBuses()}
    `;
  }

  /** Buses the program's I/O rides on, with pump/wire health — the
      Run pane's answer to "is the fieldbus actually alive". Sources:
      device-block `endpoint`s and deploy-map `pdo=` channels; a bare
      endpoint means the unqualified default bus, `bus/ep` names a
      managed bus. */
  programBuses(): TemplateResult | typeof nothing {
    const names = new Set<string>();
    const busOf = (ep: string) => {
      const i = ep.indexOf('/');
      return i > 0 ? ep.slice(0, i) : 'default';
    };
    for (const pou of this.host.project.fbd.pous)
      for (const net of pou.networks)
        for (const b of net.blocks)
          if (b.kind === 'device' && b.endpoint) names.add(busOf(b.endpoint));
    const draft = this.host.mapEdit ?? this.host.genMap?.text ?? this.host.project.deployMap ?? '';
    if (draft) for (const c of parseDeployMap(draft).channels) if (c.pdo) names.add(busOf(c.pdo));
    for (const c of this.host.ioMap?.channels ?? []) if (c.pdo) names.add(busOf(c.pdo));
    if (!names.size) return nothing;

    const arts = this.host.busData?.buses ?? [];
    const rootArtifacts = !!(
      this.host.busData?.topology ||
      this.host.busData?.fleet ||
      this.host.busData?.bus
    );
    const ordered = [...names].sort((a, b) =>
      a === 'default' ? -1 : b === 'default' ? 1 : a.localeCompare(b),
    );
    const chip = (name: string): TemplateResult => {
      const a = arts.find((b) => b.name === name);
      if (a?.exit !== undefined)
        return html`<span
          class="plc-busstat plc-busstat-exit"
          title=${a.logtail ? `pump exited:\n${a.logtail}` : `pump exited ${a.exit}`}
          >${name}: exited ${a.exit}</span
        >`;
      if (a?.running)
        return html`<span
          class="plc-busstat plc-busstat-run"
          title="managed pump pid ${a.pid ?? '?'} — ${a.wire === 'live' ? 'wire heartbeat live, frames reaching hardware' : 'pump alive'}"
          >${name}: running${this.host.busMgmtCtl.wireChip(a)}</span
        >`;
      if (a)
        return html`<span
          class="plc-busstat plc-busstat-wirebad"
          title="the managed pump for this bus is stopped — I/O bound to it is dead"
          >${name}: stopped</span
        >`;
      if (name === 'default')
        return rootArtifacts
          ? html`<span
              class="plc-busstat"
              title="bus artifacts exist but no buses.json config — an external pump owns them; wire state unknown"
              >default: external</span
            >`
          : html`<span
              class="plc-busstat plc-busstat-wirebad"
              title="the program uses default-bus PDO endpoints but no bus artifacts were found — scan the bus first"
              >default: not scanned</span
            >`;
      return html`<span
        class="plc-busstat plc-busstat-wirebad"
        title="no artifacts for this bus — it was never scanned or its pump never ran"
        >${name}: missing</span
      >`;
    };
    return html`<div class="plc-progmeta" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
      <span class="plc-dim">buses:</span> ${ordered.map(chip)}
    </div>`;
  }

  /** v2+ program metadata: version, deploy time, fault/force/retain
      and online-change quarantine state — omitted when all default */
  progMeta(p: ProgStatus): TemplateResult | typeof nothing {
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
}
