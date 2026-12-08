/** composition layer: alarm rules, navigation banners, historian and MQTT/event feed. */
import { html, nothing, TemplateResult } from 'lit';
import { HistChannel, MqttConn, MqttJournalEntry } from '../ctl';
import { ALARM_OPS, buildAlarmPou, defaultRule, type AlarmRule } from '../alarms';
import { codecsForSize, hex } from '../typedval';
import type { Activity, Pane } from './types';
import { sparkline } from './utils';
import type { TetherPlcIde } from '../plc-ide';

export class AlarmsEventsCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  alarmRules(): AlarmRule[] {
    if (!this.host.project.alarms) this.host.project.alarms = [];
    return this.host.project.alarms;
  }

  setAlarmRule(i: number, k: keyof AlarmRule, v: string): void {
    const r = this.alarmRules()[i];
    if (!r) return;
    if (k === 'priority')
      (r as unknown as Record<string, number>).priority = Math.max(0, Math.min(3, Number(v) || 0));
    else if (k === 'op') (r as unknown as Record<string, string>).op = v;
    else (r as unknown as Record<string, string>)[k] = v;
    this.host.save();
    this.host.requestUpdate();
  }

  addAlarmRule(): void {
    const rules = this.alarmRules();
    const id = Math.max(0, ...rules.map((r) => r.id)) + 1;
    rules.push(defaultRule(id));
    this.host.save();
    this.host.requestUpdate();
  }

  delAlarmRule(i: number): void {
    this.alarmRules().splice(i, 1);
    this.host.save();
    this.host.requestUpdate();
  }

  /** (re)generate the AlarmRules FBD program + ensure a task runs it. */
  buildAlarmProgram(): void {
    const rules = this.alarmRules();
    const pou = buildAlarmPou(rules);
    const idx = this.host.project.fbd.pous.findIndex((p) => p.name === 'AlarmRules');
    if (idx >= 0) this.host.project.fbd.pous[idx] = pou;
    else this.host.project.fbd.pous.push(pou);
    /* run it on the first task (create MAIN if none) */
    const fbd = this.host.project.fbd;
    if (!fbd.tasks.length) {
      fbd.tasks.push({ name: 'MAIN', period_ns: 100000000, priority: 0, programs: [] } as never);
    }
    const t = fbd.tasks[0]! as { programs?: string[] };
    t.programs = t.programs ?? [];
    if (!t.programs.includes('p_alarms') && !t.programs.includes('AlarmRules'))
      t.programs.push('p_alarms');
    this.host.save();
    this.host.flash(`AlarmRules program built (${rules.length} rules)`);
    this.host.selPou = pou.id;
    this.gotoActivity('program', 'fbd');
  }

  alarmRulesEditor(): TemplateResult {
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
                  this.host.project.alarms = [];
                  this.host.save();
                  this.host.requestUpdate();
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
  gotoActivity(activity: Activity, pane: Pane): void {
    /* record the intended target BEFORE the property change —
       updated() tags the plc-navigate echo initiated only when the
       echo's activity actually matches this intent. A bare boolean
       would leak into unrelated echoes when the navigation is a no-op
       (no navKey change → no echo → flag never consumed), letting the
       shell's own activity forcing (operate mode drives
       .activity='program' on the hidden IDE) pass as user navigation
       and revert the user's activity choice */
    this.host.navIntended = activity;
    this.host.activity = activity;
    this.host.pane = pane;
    if (activity === 'program') this.programNav(pane);
    /* no plc-navigate dispatch here — updated() in shell-state reports
       every effective navigation exactly once per (activity, pane),
       including coercion fallbacks; dispatching here would double-write
       the hash and race the coerced values */
  }

  /** Program-activity deep links: section ids translate to the tab the
      document opens in ('st' → ST tab of selPou, 'fbd' → FBD tab…). */
  programNav(pane: Pane): void {
    if (pane === 'st') {
      if (this.host.selLib) this.host.openTab(this.host.selLib, 'lib');
      else if (this.host.selPou && this.host.selPou !== '__globals' && this.host.selPou !== '__devices')
        this.host.openTab(this.host.selPou, 'st');
    } else if (pane === 'fbd' || pane === 'explorer') {
      if (this.host.selPou === '__globals') this.host.openTab('__globals', 'globals');
      else if (this.host.selPou === '__devices') this.host.openTab('__devices', 'devices');
      else if (this.host.selPou) this.host.openTab(this.host.selPou, 'fbd');
    } else if (
      pane === 'curves' &&
      this.host.selPou &&
      this.host.selPou !== '__globals' &&
      this.host.selPou !== '__devices'
    ) {
      this.host.openTab(this.host.selPou, 'curve');
    } else if (pane === 'devices') {
      this.host.openTab('__devices', 'devices');
    }
  }

  /** Persistent "backend unreachable" banner for the Program activity —
      the IDE silently degrades to browser-local without it, which read
      as "my project vanished". Shows the probed URL and a jump to the
      Target setting. */
  backendBanner(): TemplateResult {
    return html`<div class="plc-offbanner">
      <span class="fbd-warn">● backend unreachable</span>
      <code>${this.host.ctl.url}</code>
      <span class="plc-dim"
        >— deploy/check/library features need 'tplc serve'; the project stays browser-local until it
        answers.</span
      >
      <span class="spacer"></span>
      <button class="chip-btn" title="re-probe the backend" @click=${this.host.deployCtl.refreshCtl}>retry</button>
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
  ctlOfflineNote(): TemplateResult {
    return html`<p class="plc-dim">
      Can't reach the running PLC — connect to a target on the
      <button
        class="chip-btn"
        title="open Debug → Run to connect to a running PLC target"
        @click=${() => {
          this.gotoActivity('debug', 'run');
          void this.host.deployCtl.refreshCtl();
        }}
      >
        Debug → Run
      </button>
      section first.
    </p>`;
  }

  /** Historian card — named debug channels → flight-recorder ring
      + sparkline trend. Lives in Debug → Events & Alarms. */
  historianCard(chans: HistChannel[]): TemplateResult {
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
          .value=${this.host.histNamesInput}
          @input=${(e: Event) => (this.host.histNamesInput = (e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter') void this.host.eventsCtl.armHist();
          }}
        />
        <button
          class="chip-btn"
          title="arm the historian: record the listed symbols into the trace ring"
          @click=${() => void this.host.eventsCtl.armHist()}
        >
          arm
        </button>
        <button
          class="chip-btn"
          title="clear the historian flight-recorder ring"
          ?disabled=${!chans.length}
          @click=${() => void this.host.ctl.dbgTraceClear().then(() => this.host.deployCtl.refreshCtl())}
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
                            .checked=${this.host.trendCh === i}
                            @change=${() => {
                              this.host.trendCh = i;
                              this.host.trendSamples = [];
                              this.host.trendLastSeq = 0n;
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
                ${codecsForSize(chans[this.host.trendCh]?.len ?? 0).map(
                  (c) => html`
                    <button
                      class="chip-btn ${
                        this.host.eventsCtl.trendCodecFor(chans[this.host.trendCh]).label === c.label ? 'active' : ''
                      }"
                      title=${`decode channel bytes as ${c.label}`}
                      @click=${() => {
                        this.host.trendCodecLabel = c.label;
                        this.host.trendSamples = [];
                        this.host.trendLastSeq = 0n;
                        this.host.requestUpdate();
                      }}
                    >
                      ${c.label}
                    </button>
                  `,
                )}
              </div>
              <div class="plc-trend">
                ${sparkline(this.host.trendSamples, 320, 48)}
                <span class="plc-dim">
                  ${chans[this.host.trendCh]?.name ?? ''}
                  ${
                    this.host.trendSamples.length
                      ? `= ${this.host.trendSamples[this.host.trendSamples.length - 1]}`
                      : '—'
                  }
                  (${this.host.trendSamples.length} samples)
                </span>
              </div>
            `
          : html`<p class="plc-dim">no historian channels armed</p>`
      }
    `;
  }

  // ---- events (MQTT/HA message feed + history) ------------------------

  mqttTransportName(t: number): string {
    return ['auto', 'tcp', 'ssl', 'ws', 'wss'][t] ?? `t${t}`;
  }

  mqttConnLabel(c: MqttConn): string {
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
  mqttPayloadText(p: Uint8Array): string {
    if (!p.length) return '—';
    try {
      const s = new TextDecoder('utf-8', { fatal: true }).decode(p);
      if (/^[\x20-\x7e\t\r\n]*$/.test(s)) return s;
      return hex(p.subarray(0, 48)) + (p.length > 48 ? '…' : '');
    } catch {
      return hex(p.subarray(0, 48)) + (p.length > 48 ? '…' : '');
    }
  }

  fmtMs(tsMs: bigint): string {
    const d = new Date(Number(tsMs));
    const p = (n: number, w = 2) => String(n).padStart(w, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
  }

  /** merged journal view: newest first across all connections. */
  mqttFeed(): { conn: MqttConn; e: MqttJournalEntry }[] {
    const rows: { conn: MqttConn; e: MqttJournalEntry }[] = [];
    for (const c of this.host.mqttConns ?? []) {
      for (const e of this.host.mqttJournals.get(c.handle)?.entries ?? []) rows.push({ conn: c, e });
    }
    rows.sort((a, b) => (a.e.tsMs < b.e.tsMs ? 1 : -1));
    return rows.slice(0, 200);
  }

  /** Events & Alarms — the Debug section: rules, live events, the
      merged journal stream, and the historian trend. */
  eventsPane(): TemplateResult {
    const st = this.host.alarmStats;
    const live = this.host.alarms ?? [];
    const chans = this.host.histChans ?? [];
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
        ${this.host.ctlOk === false ? this.ctlOfflineNote() : nothing}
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
                          <td>${this.host.eventsCtl.sevName(e.severity)}</td>
                          <td>${this.host.eventsCtl.evStateName(e.state)}</td>
                          <td>cls${e.cls}/evt${e.eventId}</td>
                          <td>${e.text}</td>
                          <td>${this.host.eventsCtl.fmtNs(e.raisedNs)}</td>
                          <td>
                            ${
                              e.state === 1
                                ? html`<button
                                    class="chip-btn"
                                    title="acknowledge this alarm event"
                                    @click=${() => void this.host.eventsCtl.confirmAlarm(e.id)}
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
        ${chans.length || this.host.histNamesInput ? this.historianCard(chans) : nothing}
      </div>
    `;
  }

  /** Merged journal stream — alarm transitions + MQTT messages, one
      filterable timeline. Shared by the Debug section and the dock. */
  mergedEvents(): TemplateResult {
    interface Row {
      ms: number;
      src: string;
      sev: string;
      text: string;
    }
    const rows: Row[] = [
      ...(this.host.alarmHist ?? []).map((r) => ({
        ms: Number(r.tsNs / 1_000_000n),
        src: `evt#${r.journalId}`,
        sev: this.host.eventsCtl.sevName(r.severity),
        text: `${this.host.eventsCtl.evStateName(r.state)} · cls${r.cls}/evt${r.eventId} · ${r.text}`,
      })),
      ...this.mqttFeed().map(({ conn, e }) => ({
        ms: Number(e.tsMs),
        src: `mqtt#${conn.handle}`,
        sev: e.qos ? `qos${e.qos}` : 'rx',
        text: `${e.topic} · ${this.mqttPayloadText(e.payload)}`,
      })),
    ].sort((a, b) => b.ms - a.ms);
    const q = this.host.evFilter.trim().toLowerCase();
    const shown = q
      ? rows.filter((r) => `${r.src} ${r.sev} ${r.text}`.toLowerCase().includes(q))
      : rows;
    return html`
      <input
        class="fbd-in wide"
        placeholder="filter source / severity / text…"
        .value=${this.host.evFilter}
        @input=${(e: Event) => {
          this.host.evFilter = (e.target as HTMLInputElement).value;
          this.host.requestUpdate();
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
  mqttBrokersCard(): TemplateResult {
    const conns = this.host.mqttConns ?? [];
    return html`
      <h4>MQTT brokers</h4>
      ${
        conns.length
          ? html`
              <table class="plc-table">
                <thead>
                  <tr>
                    <th title="runtime-internal handle of this broker connection">id</th>
                    <th>broker</th>
                    <th>transport</th>
                    <th>state</th>
                    <th title="messages received since connect — proof traffic is flowing">msgs received</th>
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
                        <td>${this.host.mqttJournals.get(c.handle)?.total ?? 0}</td>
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
  mqttTick = async (): Promise<void> => {
    if ((this.host.pane !== 'events' && this.host.pane !== 'services') || !this.host.ctlOk) {
      if (this.host.mqttTimer !== undefined) {
        clearInterval(this.host.mqttTimer);
        this.host.mqttTimer = undefined;
      }
      return;
    }
    await this.host.deployCtl.refreshCtl();
  };

  ensureMqttTimer(): void {
    if (this.host.mqttTimer !== undefined) return;
    this.host.mqttTimer = window.setInterval(() => void this.mqttTick(), 1500);
  }

  // ---- deploy --------------------------------------------------------

  // ---- Configure: target / discovery / i/o map ----------------------

  /** Target — which backend + machine the IDE is bound to. */
}
