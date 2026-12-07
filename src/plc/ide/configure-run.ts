/** composition layer: small configure sections and run/tasks headers. */
import { html, nothing, TemplateResult } from 'lit';
import { icon } from '../../icons';
import { IdeHaLegacy } from './ha-legacy';

export abstract class IdeConfigureRun extends IdeHaLegacy {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract ctlOp(...args: any[]): any;
  protected abstract debugCard(...args: any[]): any;
  protected abstract ioMapCard(...args: any[]): any;
  protected abstract journalCard(...args: any[]): any;
  protected abstract odCard(...args: any[]): any;
  protected abstract onBuildDeploy(...args: any[]): any;
  protected abstract onPkgFile(...args: any[]): any;
  protected abstract progTable(...args: any[]): any;
  protected abstract refreshCtl(...args: any[]): any;
  protected abstract retainCard(...args: any[]): any;
  protected abstract shadowCard(...args: any[]): any;

  /** I/O Mapping — deploy map moved out of the old Deploy pane. */
  protected iomapSection(): TemplateResult {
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
  protected librariesSection(): TemplateResult {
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
  protected servicesSection(): TemplateResult {
    return html`
      <div class="tile-scroll">
        <h3>Services <span class="plc-dim">external systems the runtime talks to</span></h3>
        <p class="plc-dim">
          Live status of the connections your program uses — MQTT brokers for Home Assistant
          integration and similar. A service that is not <em>connected</em> here explains why
          nothing arrives on the other side.
        </p>
        ${this.ctlOk === false ? this.ctlOfflineNote() : nothing} ${this.mqttBrokersCard()}
      </div>
    `;
  }

  /** Sections that host re-homed rail tiles (commissioning,
      diagnostics, explore) — the tile elements mount in updated().
      These tools all operate on a MACHINE server connection (Tether
      IO), not the PLC backend: with no machine connected every tile
      would be dead weight, so render one honest explainer instead. */
  protected tilesSection(name: string): TemplateResult {
    const copy: Record<string, { what: string; hint: string }> = {
      Commissioning: {
        what: 'Drive commissioning tools — object inspection, configuration capture and rollout checklists for machine axes.',
        hint: 'they operate on a machine server (Tether IO connection), not the PLC. Connect a machine under Configure → Target → machine connection.',
      },
      Diagnostics: {
        what: 'Machine diagnostics — EtherCAT master health, axis states, slave recovery, PDO layout.',
        hint: 'they operate on a machine server (Tether IO connection), not the PLC. Connect a machine under Configure → Target → machine connection. For PLC-side debugging use Run, Watch and I/O Image.',
      },
      Explore: {
        what: 'Browse every signal, parameter and function a connected machine publishes — the starting point for picking what to plot or watch.',
        hint: 'it lists machine-server signals. Connect a machine under Configure → Target → machine connection; PLC variables are in the Watch section instead.',
      },
    };
    const c = copy[name];
    const machineConnected = this.hub?.connected === true;
    return html`
      <div class="tile-scroll">
        <h3>${name}</h3>
        ${c ? html`<p class="plc-dim">${c.what}</p>` : nothing}
        ${machineConnected
          ? html`<div class="plc-tiles"></div>`
          : html`<div class="plc-empty">
              <p>
                Nothing to show yet — ${c?.hint ??
                'these tools need a machine server connection.'}
              </p>
            </div>`}
      </div>
    `;
  }

  // ---- Debug: run control / task runtime ----------------------------

  /** Run-control header — always visible while the Debug activity is
      active: program state + deploy/start/stop actions. The detailed
      cards stay in the Run section below. */
  protected runHeader(): TemplateResult {
    const ctl = this.ctl;
    const p = this.prog;
    const state = p ? (['stopped', 'running', 'fault'][p.state] ?? `s${p.state}`) : 'no program';
    /* the runtime rejects illegal transitions (MGMT_STATE) — don't
       offer buttons that can only fail when the state is known */
    const running = p?.state === 1;
    const startTitle = running
      ? 'program is already running — stop it first, or redeploy to restart it'
      : 'start the deployed program on the target';
    const stopTitle = p !== undefined && !running
      ? `program is ${state} — there is nothing to stop`
      : 'stop the running program on the target';
    const retainKb =
      p?.retainDirtyBytes !== undefined
        ? `${(Number(p.retainDirtyBytes) / 1024).toFixed(1)}kB`
        : '';
    return html`
      <div class="plc-runbar">
        <span class="plc-runstate ${p ? `s${p.state}` : ''}">
          ${p ? icon('circle-dot') : icon('circle')} ${state}
        </span>
        <span
          class="plc-dim"
          title=${p ? `deployment generation (epoch) ${p.epoch ?? '?'}${p.version ? ` · package version ${p.version}` : ''} — epoch increments each time a modified program is deployed` : ''}
        >
          ${p ? `${p.name}${p.deployedAtNs ? ` · deployed ${new Date(Number(p.deployedAtNs / 1_000_000n)).toLocaleTimeString()}` : ''}` : 'connect to a target — Debug → Run refreshes'}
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
          title=${startTitle}
          ?disabled=${running}
          @click=${() => this.ctlOp('start', () => ctl.progStart())}
        >
          ${icon('play')} start
        </button>
        <button
          class="chip-btn"
          title=${stopTitle}
          ?disabled=${p !== undefined && !running}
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
        ${
          p?.retainDirtyBytes
            ? html`<span class="plc-dim" title="retain memory holds values that should survive restarts — this much has changed since the last flush to persistent storage">retain ${retainKb} unsaved</span>`
            : nothing
        }
        ${
          p?.shadowState
            ? html`<span class="plc-dim" title="a shadow copy of the program is running alongside the live one for comparison">${['', 'shadow: running', 'shadow: paused', 'shadow: faulted'][Math.min(Number(p.shadowState), 3)]}</span>`
            : nothing
        }
      </div>
    `;
  }

  /** Run — program/task detail tables (the old Deploy pane's run
      half; its configuration passengers live under Configure). */
  protected runSection(): TemplateResult {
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
        ${this.rt ? html`<p class="plc-dim" title="runtime process status — master: the I/O image owner, plc: the program executor">${rtSummary(this.rt)}</p>` : nothing}
      </div>
    `;
  }

  /** Tasks (runtime) — suspend/step/resume + trigger/watch channels. */
  protected tasksRtSection(): TemplateResult {
    return html`
      <div class="tile-scroll">
        <h3>Tasks <span class="plc-dim">runtime control — suspend, step, triggers</span></h3>
        <p class="plc-dim">
          Advanced diagnostics for the running program: inspect or override variables by name,
          freeze execution on a condition (trigger), or record per-cycle value history with the
          flight recorder. For simply watching values, the Watch section is the easier tool.
        </p>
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
}

/** Human one-liner for the runtime status — decoded states, readable
    uptime, no raw enum numbers. Shared by the Run and Target panes. */
export function rtSummary(rt: {
  uptimeS: number | bigint;
  progCount: number;
  runningCount: number;
  masterStatus: number;
  plcStatus: number;
  version?: string;
}): string {
  const up = Number(rt.uptimeS);
  const uptime =
    up >= 3600
      ? `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m`
      : up >= 60
        ? `${Math.floor(up / 60)}m ${up % 60}s`
        : `${up}s`;
  const master = ['starting', 'running', 'degraded', 'stopping'][rt.masterStatus] ?? '?';
  const plc = ['open', 'running', 'faulted', 'stopped', 'safe state'][rt.plcStatus] ?? '?';
  const progs =
    rt.progCount === 0
      ? 'no programs'
      : `${rt.progCount} program${rt.progCount === 1 ? '' : 's'} (${rt.runningCount} running)`;
  return `runtime up ${uptime} · ${progs} · master ${master} · plc ${plc}${rt.version ? ` · ${rt.version}` : ''}`;
}
