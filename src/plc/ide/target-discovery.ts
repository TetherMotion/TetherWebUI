/** composition layer: target card and fieldbus discovery entry points. */
import { html, nothing, TemplateResult } from 'lit';
import { rtSummary } from './utils';
import { projectSources } from '../build';
import { ctlErrText } from '../ctl';
import {
  remoteTargetComplete,
  sameRemoteTarget,
  shortHash,
  type RemoteStatus,
  type RemoteTargetConfig,
} from '../remote';
import { saveProject, saveProjectRemote } from '../store';
import type { TetherPlcIde } from '../plc-ide';

export class TargetCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  private cfg(): RemoteTargetConfig {
    const cur = this.host.project.remoteTarget ?? {};
    return {
      enabled: cur.enabled ?? false,
      destination: cur.destination ?? '',
      port: cur.port,
      identity: cur.identity ?? '',
      acceptNew: cur.acceptNew ?? false,
      name: cur.name?.trim() || this.host.project.fbd.project || 'main',
    };
  }

  private updateRemote(patch: Partial<RemoteTargetConfig>): void {
    const cur: RemoteTargetConfig = { ...(this.host.project.remoteTarget ?? {}) };
    Object.assign(cur, patch);
    if (!cur.port) delete cur.port;
    if (!cur.identity?.trim()) delete cur.identity;
    if (!cur.destination?.trim()) cur.destination = '';
    this.host.project.remoteTarget = cur;
    saveProject(this.host.project);
    void saveProjectRemote(this.host.ctl, this.host.project).catch(() => {});
    this.host.requestUpdate();
  }

  async refreshRemoteStatus(): Promise<RemoteStatus | undefined> {
    try {
      const st = await this.host.ctl.meta<RemoteStatus>('remote_status');
      this.host.remoteStatus = st;
      this.host.requestUpdate();
      return st;
    } catch {
      return undefined;
    }
  }

  /** Connect (or reconnect) the configured SSH target. Authentication is
      deliberately delegated to OpenSSH: keys, agent, config aliases and
      known_hosts. The returned tunnel becomes serve's effective ctl backend,
      so the existing /ws ctl stream must be reopened before further ctl use. */
  async connectRemote(): Promise<boolean> {
    const cfg = this.cfg();
    if (!remoteTargetComplete(cfg)) {
      this.host.flash('configure and enable an SSH destination first');
      return false;
    }
    if (this.host.remoteBusy) return false;
    this.host.remoteBusy = true;
    this.host.ctlErr = '';
    this.host.requestUpdate();
    try {
      const st = await this.host.ctl.meta<RemoteStatus>('remote_connect', {
        destination: cfg.destination,
        port: cfg.port,
        identity: cfg.identity || undefined,
        acceptNew: cfg.acceptNew ?? false,
        name: cfg.name || 'main',
      });
      this.host.remoteStatus = st;
      /* The ctl stream inside this ws still points at the previous target.
         Close it after the successful reply; PlcWs reconnects lazily and the
         server then links the SSH-forwarded ctl endpoint. Event subscriptions
         survive reconnects by design. */
      this.host.ctl.ws.close();
      this.host.deployCtl.resetTargetDeployment();
      this.host.flash(`SSH target connected: ${cfg.destination}`);
      return true;
    } catch (e) {
      this.host.ctlErr = ctlErrText(e);
      throw e;
    } finally {
      this.host.remoteBusy = false;
      this.host.requestUpdate();
    }
  }

  async disconnectRemote(): Promise<void> {
    if (this.host.remoteBusy) return;
    this.host.remoteBusy = true;
    this.host.requestUpdate();
    try {
      await this.host.ctl.meta('remote_disconnect');
      this.host.ctl.ws.close();
      this.host.deployCtl.resetTargetDeployment();
      await this.refreshRemoteStatus();
      this.host.flash('SSH target disconnected — backend is local again');
    } catch (e) {
      this.host.ctlErr = ctlErrText(e);
      throw e;
    } finally {
      this.host.remoteBusy = false;
      this.host.requestUpdate();
    }
  }

  /** Ensure the right ctl target before a deploy. A user-configured enabled
      target wins; an already-active backend target is also honored (it may
      have been connected manually or by another project/tab). */
  async ensureRemoteConnected(): Promise<boolean> {
    const cfg = this.cfg();
    const desired = remoteTargetComplete(cfg);
    const st = await this.refreshRemoteStatus();
    if (desired) {
      if (st?.active && sameRemoteTarget(st.target ?? undefined, cfg)) return true;
      this.host.deployPhase = 'connecting SSH target…';
      this.host.requestUpdate();
      return this.connectRemote();
    }
    return !!st?.active;
  }

  /** Ensure the remote machine has the current runtime/toolchain and a live
      runtime. Logic deployment remains the ordinary transparent ctl deploy
      that follows this call. */
  async deployRuntime(): Promise<void> {
    const { files } = projectSources(this.host.project);
    if (!files.length) throw new Error('project has no compile sources');
    this.host.deployPhase = 'checking remote runtime…';
    this.host.requestUpdate();
    const st = await this.host.ctl.meta<RemoteStatus>('remote_deploy', {
      files,
      deployMap: this.host.project.deployMap ?? '',
    });
    this.host.remoteStatus = st;
    this.host.requestUpdate();
  }

  private async runRemoteAction(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
    } catch (e) {
      this.host.ctlErr = ctlErrText(e);
      this.host.requestUpdate();
    }
  }

  targetSection(): TemplateResult {
    const ctl = this.host.ctl;
    const hubState = this.host.hub?.client.state ?? 'disconnected';
    const rc = this.cfg();
    const st = this.host.remoteStatus;
    const probe = st?.probe;
    const remoteCore = probe?.runtime_core || '';
    const localCore = st?.local?.runtimeCore || '';
    const coreCurrent = !!remoteCore && remoteCore === localCore;
    const active = st?.active === true;
    return html`
      <div class="tile-scroll">
        <h3>Target <span class="plc-dim">compile/deploy backend + machine connection</span></h3>
        <h4>plc backend</h4>
        <div class="plc-ctlbar">
          <input
            class="fbd-in wide"
            title="URL of the tplc serve backend that performs compilation and target orchestration"
            .value=${ctl.url}
            @change=${(e: Event) => this.host.deployCtl.setCtlUrl((e.target as HTMLInputElement).value)}
          />
          <button
            class="chip-btn"
            title="re-probe the backend and refresh connection status"
            @click=${this.host.deployCtl.refreshCtl}
          >
            refresh
          </button>
          ${
            this.host.ctlOk === undefined
              ? nothing
              : html`<span class="${this.host.ctlOk ? 'plc-ok' : 'fbd-warn'}"
                  >${this.host.ctlOk ? 'connected' : 'unreachable'}</span
                >`
          }
        </div>
        ${this.host.ctlErr ? html`<p class="fbd-warn">${this.host.ctlErr}</p>` : nothing}
        <p class="plc-dim">
          The backend compiles locally. It can deploy to its own auto-managed runtime or through
          OpenSSH to a remote Linux host below; raw ctl is never exposed on TCP.
        </p>

        <h4>remote linux deployment</h4>
        <label class="plc-check">
          <input
            type="checkbox"
            .checked=${rc.enabled ?? false}
            @change=${(e: Event) => this.updateRemote({ enabled: (e.target as HTMLInputElement).checked })}
          />
          use this SSH target for deploys
        </label>
        <div class="plc-remotegrid">
          <label>
            destination
            <input
              class="fbd-in"
              placeholder="user@host or ssh-alias"
              title="OpenSSH destination. Use an ssh config alias for advanced proxy/user/port setup."
              .value=${rc.destination ?? ''}
              @change=${(e: Event) => this.updateRemote({ destination: (e.target as HTMLInputElement).value.trim() })}
            />
          </label>
          <label>
            port
            <input
              class="fbd-in"
              placeholder="22"
              title="optional SSH port; leave empty for the ssh config/default"
              .value=${rc.port?.toString() ?? ''}
              @change=${(e: Event) => {
                const raw = (e.target as HTMLInputElement).value.trim();
                this.updateRemote({ port: raw ? Number(raw) : undefined });
              }}
            />
          </label>
          <label>
            identity file
            <input
              class="fbd-in"
              placeholder="~/.ssh/id_ed25519 (optional)"
              title="optional local private-key path passed to ssh -i; key material is never stored or uploaded"
              .value=${rc.identity ?? ''}
              @change=${(e: Event) => this.updateRemote({ identity: (e.target as HTMLInputElement).value.trim() })}
            />
          </label>
          <label>
            instance
            <input
              class="fbd-in"
              placeholder=${this.host.project.fbd.project || 'main'}
              title="remote instance name — isolates process image, ctl socket, retain data and packages"
              .value=${rc.name ?? ''}
              @change=${(e: Event) => this.updateRemote({ name: (e.target as HTMLInputElement).value.trim() })}
            />
          </label>
        </div>
        <label class="plc-check">
          <input
            type="checkbox"
            .checked=${rc.acceptNew ?? false}
            @change=${(e: Event) => this.updateRemote({ acceptNew: (e.target as HTMLInputElement).checked })}
          />
          trust new host keys automatically
          <span class="plc-dim">OpenSSH accept-new / trust-on-first-use; known hosts always win</span>
        </label>
        <div class="plc-ctlbar">
          <button
            class="chip-btn"
            ?disabled=${this.host.remoteBusy || !remoteTargetComplete(rc)}
            title="install/refresh the rootless remote agent, copy tplc-image, and open the ctl SSH tunnel"
            @click=${() => void this.runRemoteAction(() => this.connectRemote())}
          >
            ${this.host.remoteBusy ? 'working…' : active ? 'reconnect' : 'connect'}
          </button>
          <button
            class="chip-btn"
            ?disabled=${this.host.remoteBusy || !active}
            title="compile the current project as a monolith, update the remote runtime when its runtime-core fingerprint differs, freeze/resume state, and roll back on failure"
            @click=${() => void this.runRemoteAction(() => this.deployRuntime())}
          >
            update runtime
          </button>
          <button
            class="chip-btn"
            ?disabled=${this.host.remoteBusy || !st?.configured}
            title="close the SSH ctl tunnel; the remote PLC process is deliberately left running"
            @click=${() => void this.runRemoteAction(() => this.disconnectRemote())}
          >
            disconnect
          </button>
          <button
            class="chip-btn"
            title="refresh SSH target and remote runtime status"
            @click=${() => void this.refreshRemoteStatus()}
          >
            status
          </button>
        </div>
        ${
          st
            ? html`<table class="plc-table plc-remotestat">
                <tbody>
                  <tr>
                    <td>ssh</td>
                    <td class="${active ? 'plc-ok' : 'plc-dim'}">
                      ${active ? 'connected' : st.configured ? 'configured, tunnel down' : 'not connected'}
                      ${st.target?.destination ? ` · ${st.target.destination}` : ''}
                    </td>
                  </tr>
                  <tr>
                    <td>host</td>
                    <td class="plc-dim">
                      ${probe ? `${probe.uname_kernel} · ${probe.uname_machine}` : '—'}
                    </td>
                  </tr>
                  <tr>
                    <td>runtime</td>
                    <td class="${probe?.pid ? 'plc-ok' : 'plc-dim'}">
                      ${probe?.pid ? `running · pid ${probe.pid}` : 'not running'}
                      ${probe?.artifact_sha ? ` · artifact ${shortHash(probe.artifact_sha)}` : ''}
                    </td>
                  </tr>
                  <tr>
                    <td>supervision</td>
                    <td class="${probe?.supervisor === 'systemd-user' ? 'plc-ok' : 'plc-dim'}">
                      ${probe?.supervisor ?? '—'}
                      ${probe?.linger ? html`<span class="plc-dim"> · linger ${probe.linger}</span>` : nothing}
                    </td>
                  </tr>
                  <tr>
                    <td>runtime core</td>
                    <td class="${coreCurrent ? 'plc-ok' : remoteCore ? 'fbd-warn' : 'plc-dim'}">
                      ${coreCurrent ? 'current' : remoteCore ? 'update available' : 'not installed'}
                      <span class="plc-dim">
                        remote ${shortHash(remoteCore)} / local ${shortHash(localCore)}
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <td>toolchain</td>
                    <td class="plc-dim">
                      remote tplcc ${probe?.tplcc_version || '—'} ${shortHash(probe?.compiler_sha, 8)} · local tplc
                      ${st.local?.tplcVersion ?? '—'}
                    </td>
                  </tr>
                  ${st.effectiveCtl ? html`<tr><td>ctl</td><td class="plc-dim">${st.effectiveCtl}</td></tr>` : nothing}
                  ${st.lastError ? html`<tr><td>error</td><td class="fbd-warn">${st.lastError}</td></tr>` : nothing}
                </tbody>
              </table>`
            : html`<p class="plc-dim">no remote status yet — press status or connect.</p>`
        }
        ${
          st?.deploy?.log?.length
            ? html`<details class="plc-busraw" open>
                <summary class="plc-dim">last remote runtime deployment</summary>
                <pre class="plc-dim plc-simlog">${st.deploy.log.join('\n')}</pre>
              </details>`
            : nothing
        }
        <p class="plc-dim">
          Remote setup is rootless under <code>~/.local/share/tplc-remote</code>, plus an optional
          systemd --user service when available. Passwords are not stored or supported; use
          ssh-agent, keys, or an OpenSSH config alias. Runtime updates use freeze/resume with
          automatic rollback; logic updates remain normal in-process deploys.
        </p>

        <h4>machine connection</h4>
        <p class="plc-dim">${this.host.hub?.prefs.url ?? '—'} · ${hubState}</p>
        ${
          this.host.rt
            ? html`<p
                class="plc-dim"
                title="runtime process status — master: the I/O image owner, plc: the program executor"
              >
                ${rtSummary(this.host.rt)}
              </p>`
            : nothing
        }
      </div>
    `;
  }

  /** Discovery — what the project talks to + bus-scan status. */
  discoverySection(): TemplateResult {
    this.ensureBusData();
    if (!this.host.busIfacesFetched) void this.host.busMgmtCtl.refreshIfaces();
    const devices = this.host.project.fbd.pous.flatMap((p) =>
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
            ecpump artifacts in ${this.host.busData?.simdir ?? '…'} — named buses qualify endpoints as
            <code>pdo=&lt;bus&gt;/&lt;endpoint&gt;</code>
          </span>
        </h4>
        ${this.host.busMgmtCtl.busDefaultCard()}
        ${(this.host.busData?.buses ?? [])
          .filter((b) => b.name !== 'default')
          .map((b) => this.host.busMgmtCtl.busCard(b))}
        ${this.host.busMgmtCtl.busAddRow()} ${this.host.busMgmtCtl.staleEndpointBlock()}
        ${
          this.host.busData?.fleet ||
          this.host.busData?.bus ||
          (this.host.busData?.buses ?? []).some((b) => b.fleet || b.bus)
            ? html`<details class="plc-busraw">
                <summary class="plc-dim">
                  raw artifacts — .fleet (pump --fleet input) · .bus (pdo= endpoint catalog,
                  bus-qualified)
                </summary>
                ${
                  this.host.busData?.fleet
                    ? html`<pre class="plc-dim plc-simlog">${this.host.busData.fleet}</pre>`
                    : nothing
                }
                ${this.host.busData?.bus ? this.host.haCtl.busCatalogTable(this.host.busData.bus) : nothing}
              </details>`
            : nothing
        }
        ${
          !this.host.busData?.topology &&
          !this.host.busData?.fleet &&
          !this.host.busData?.bus &&
          !(this.host.busData?.buses ?? []).length
            ? html`<p class="plc-dim">
                nothing discovered yet — press <strong>scan bus</strong> above to probe the
                fieldbus, or add a bus and the pump starts itself. Once slaves answer, their
                terminals appear here for wiring into your program.
              </p>`
            : nothing
        }
      </div>
    `;
  }

  ensureBusData(): void {
    if (this.host.busData || this.host.busDataLoading) return;
    this.host.busDataLoading = true;
    void this.host.busMgmtCtl.refreshBus().finally(() => {
      this.host.busDataLoading = false;
    });
  }

  /** GET /bus — ecpump's published artifacts (.topology/.fleet/.bus). */
}
