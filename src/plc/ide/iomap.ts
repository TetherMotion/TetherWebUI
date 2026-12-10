/** deploy-map feature — controller for TetherPlcIde: I/O map card,
    channel/binding grid editor, map generation/validation, and the
    audit journal card. State lives on the host element. */
import { html, nothing, TemplateResult } from 'lit';
import {
  atCollisions,
  endpointCollisions,
  generateDeployMap,
  parseDeployMap,
  deployMapOverlaps,
  rangesOverlap,
  parseBusCatalog,
  projectIoBindingsEx,
  serializeDeployMap,
  stIoBindings,
  validateDeployMapText,
  type DeployMapChannel,
} from '../deploymap';
import { ctlErrText } from '../ctl';
import type { TetherPlcIde } from '../plc-ide';

export class IoMapCtl {
  constructor(private host: TetherPlcIde) {}

  // ---- channel/binding grid editor ------------------------------------

  openMapRows(): void {
    const host = this.host;
    const draft = host.mapEdit ?? host.genMap?.text ?? host.project.deployMap ?? '';
    const m = parseDeployMap(draft);
    host.mapRows = {
      inSize: m.inSize,
      outSize: m.outSize,
      channels: m.channels.map((c) => ({ ...c })),
      bindings: m.bindings.map((b) => ({ ...b })),
    };
    host.requestUpdate();
  }

  mapRow(k: string, v: string): void {
    const host = this.host;
    const r = host.mapRows;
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
    host.requestUpdate();
  }

  mapBindRow(i: number, k: 'at' | 'key', v: string): void {
    const host = this.host;
    const b = host.mapRows?.bindings[i];
    if (b) {
      b[k] = v;
      host.requestUpdate();
    }
  }

  addMapChannel(): void {
    const host = this.host;
    host.mapRows?.channels.push({ dir: 'in', off: 0, size: 1, key: 'ch0' });
    host.requestUpdate();
  }

  addMapBind(): void {
    const host = this.host;
    host.mapRows?.bindings.push({ at: '%IX0.0', key: 'ch0' });
    host.requestUpdate();
  }

  delMapRow(kind: 'chan' | 'bind', i: number): void {
    const host = this.host;
    if (kind === 'chan') host.mapRows?.channels.splice(i, 1);
    else host.mapRows?.bindings.splice(i, 1);
    host.requestUpdate();
  }

  /** serialize rows back into the editable map text. */
  applyMapRows(): void {
    const host = this.host;
    const r = host.mapRows;
    if (!r) return;
    host.mapEdit = serializeDeployMap({
      inSize: r.inSize,
      outSize: r.outSize,
      channels: r.channels,
      bindings: r.bindings,
      safety: [],
    });
    host.mapRows = undefined;
    host.mapViolations = validateDeployMapText(host.mapEdit, this.busEndpoints());
    host.requestUpdate();
  }

  /** editable channel/binding grid — the graphical deploy-map editor. */
  mapRowsEditor(): TemplateResult {
    const host = this.host;
    const r = host.mapRows!;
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
            host.mapRows = undefined;
            host.requestUpdate();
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
  busEndpoints() {
    const t = this.host.busData?.bus;
    return t ? parseBusCatalog(t) : undefined;
  }

  /** true when the channel's pdo endpoint exists in the discovered
      catalog (unknown until /bus answers — then only real misses warn). */
  pdoOnBus(c: DeployMapChannel, bus?: ReturnType<typeof parseBusCatalog>): boolean {
    if (!c.pdo || !bus?.length) return true;
    return bus.some((e) => e.key === c.pdo && e.tx === (c.dir === 'in'));
  }

  // ---- I/O map card -----------------------------------------------------

  ioMapCard(): TemplateResult {
    const host = this.host;
    const m = host.ioMap ?? parseDeployMap('');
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
    const saved = host.project.deployMap;
    const draft = host.mapEdit ?? host.genMap?.text ?? saved ?? '';
    const bindingsEx = projectIoBindingsEx(host.project);
    const atColl = atCollisions(host.project.fbd);
    const epColl = endpointCollisions(host.project.fbd);
    const stBinds = stIoBindings(host.project.stSources);
    return html`
      <h4>
        i/o map
        <span class="plc-dim">wires PLC variables to the outside world</span>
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
          title="draft a manual deploy-map override (normal deploys use the compiler-generated map)"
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
          title="persist the map as an override — replaces the compiler-generated DEPLOY_MAP on build & deploy"
          ?disabled=${!draft.trim()}
          @click=${() => this.onSaveMap()}
        >
          save for deploy
        </button>
        ${
          saved
            ? html`<button
                class="chip-btn"
                title="remove the saved override and use the compiler-generated deploy map"
                @click=${() => {
                  host.project.deployMap = undefined;
                  host.mapEdit = undefined;
                  host.genMap = undefined;
                  host.save();
                }}
              >
                clear
              </button>`
            : nothing
        }
      </div>
      ${
        host.genMap?.warnings.length
          ? html`<ul class="plc-od-warn">
              ${host.genMap.warnings.map((w) => html`<li>${w}</li>`)}
            </ul>`
          : nothing
      }
      ${
        host.mapViolations?.length
          ? html`<ul class="plc-od-warn">
              ${host.mapViolations.map((x) => html`<li>[${x.rule}] ${x.detail}</li>`)}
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
          host.mapEdit = (e.target as HTMLTextAreaElement).value;
          host.mapViolations = undefined;
        }}
      ></textarea>
      ${
        host.mapRows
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
  async onGenMap(): Promise<void> {
    const host = this.host;
    host.ctlErr = '';
    try {
      const r = await generateDeployMap(host.project);
      host.genMap = { text: r.text, warnings: r.warnings };
      host.mapEdit = r.text;
      host.mapViolations = validateDeployMapText(r.text, this.busEndpoints());
    } catch (e) {
      host.ctlErr = `map generation: ${ctlErrText(e)}`;
    }
    host.requestUpdate();
  }

  onValidateMap(): void {
    const host = this.host;
    host.mapViolations = validateDeployMapText(host.mapEdit ?? '', this.busEndpoints());
    host.requestUpdate();
  }

  /** persist the edited map — explicit DEPLOY_MAP override at build+deploy. */
  onSaveMap(): void {
    const host = this.host;
    const text = (host.mapEdit ?? '').trim();
    if (!text) return;
    host.project.deployMap = text.endsWith('\n') ? text : text + '\n';
    host.save();
    host.flash('deploy-map override saved — replaces the compiler-generated map on build+deploy');
  }

  async onIoMap(): Promise<void> {
    const host = this.host;
    try {
      const raw = await host.ctl.mapGet();
      host.ioMap = parseDeployMap(new TextDecoder().decode(raw));
      host.ctlErr = '';
    } catch (e) {
      host.ioMap = undefined;
      host.ctlErr = `i/o map: ${ctlErrText(e)}`;
    }
    host.requestUpdate();
  }

  // ---- audit journal ----------------------------------------------------

  journalCard(): TemplateResult {
    const host = this.host;
    const lines = host.journal ?? [];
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
            host.journal = undefined;
            host.requestUpdate();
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

  async onJournal(n = 50): Promise<void> {
    const host = this.host;
    try {
      host.journal = await host.ctl.journalTail(n);
      host.ctlErr = '';
    } catch (e) {
      host.ctlErr = `audit journal: ${ctlErrText(e)}`;
    }
    host.requestUpdate();
  }
}
