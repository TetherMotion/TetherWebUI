/** composition layer: I/O map card and map generation/validation. */
import { html, nothing, TemplateResult } from 'lit';
import {
  atCollisions,
  endpointCollisions,
  generateDeployMap,
  parseDeployMap,
  deployMapOverlaps,
  rangesOverlap,
  projectIoBindingsEx,
  stIoBindings,
  validateDeployMapText,
  type DeployMapChannel,
} from '../deploymap';
import { IdeIomapEditor } from './iomap-editor';

export abstract class IdeIomapCard extends IdeIomapEditor {
  protected ioMapCard(): TemplateResult {
    const m = this.ioMap ?? parseDeployMap('');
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
    const saved = this.project.deployMap;
    const draft = this.mapEdit ?? this.genMap?.text ?? saved ?? '';
    const bindingsEx = projectIoBindingsEx(this.project);
    const atColl = atCollisions(this.project.fbd);
    const epColl = endpointCollisions(this.project.fbd);
    const stBinds = stIoBindings(this.project.stSources);
    return html`
      <h4>
        i/o map
        <span class="plc-dim">which process-image bytes go to which transport channel</span>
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
          title="draft a deploy map from the project's AT bindings and device endpoints"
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
          title="persist the map — injected as DEPLOY_MAP on build & deploy"
          ?disabled=${!draft.trim()}
          @click=${() => this.onSaveMap()}
        >
          save for deploy
        </button>
        ${
          saved
            ? html`<button
                class="chip-btn"
                title="remove the saved deploy map"
                @click=${() => {
                  this.project.deployMap = undefined;
                  this.mapEdit = undefined;
                  this.genMap = undefined;
                  this.save();
                }}
              >
                clear
              </button>`
            : nothing
        }
      </div>
      ${
        this.genMap?.warnings.length
          ? html`<ul class="plc-od-warn">
              ${this.genMap.warnings.map((w) => html`<li>${w}</li>`)}
            </ul>`
          : nothing
      }
      ${
        this.mapViolations?.length
          ? html`<ul class="plc-od-warn">
              ${this.mapViolations.map((x) => html`<li>[${x.rule}] ${x.detail}</li>`)}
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
          this.mapEdit = (e.target as HTMLTextAreaElement).value;
          this.mapViolations = undefined;
        }}
      ></textarea>
      ${
        this.mapRows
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
  protected async onGenMap(): Promise<void> {
    this.ctlErr = '';
    try {
      const r = await generateDeployMap(this.project);
      this.genMap = { text: r.text, warnings: r.warnings };
      this.mapEdit = r.text;
      this.mapViolations = validateDeployMapText(r.text, this.busEndpoints());
    } catch (e) {
      this.ctlErr = `map generation: ${e instanceof Error ? e.message : e}`;
    }
    this.requestUpdate();
  }

  protected onValidateMap(): void {
    this.mapViolations = validateDeployMapText(this.mapEdit ?? '', this.busEndpoints());
    this.requestUpdate();
  }

  /** persist the edited map — injected as DEPLOY_MAP at build+deploy. */
  protected onSaveMap(): void {
    const text = (this.mapEdit ?? '').trim();
    if (!text) return;
    this.project.deployMap = text.endsWith('\n') ? text : text + '\n';
    this.save();
    this.flash('deploy map saved — injected on build+deploy');
  }

  protected async onIoMap(): Promise<void> {
    try {
      const raw = await this.ctl.mapGet();
      this.ioMap = parseDeployMap(new TextDecoder().decode(raw));
      this.ctlErr = '';
    } catch (e) {
      this.ioMap = undefined;
      this.ctlErr = `i/o map: ${e instanceof Error ? e.message : e}`;
    }
    this.requestUpdate();
  }

  // ---- audit journal ----------------------------------------------------

  protected journalCard(): TemplateResult {
    const lines = this.journal ?? [];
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
            this.journal = undefined;
            this.requestUpdate();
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

  protected async onJournal(n = 50): Promise<void> {
    try {
      this.journal = await this.ctl.journalTail(n);
      this.ctlErr = '';
    } catch (e) {
      this.ctlErr = `audit journal: ${e instanceof Error ? e.message : e}`;
    }
    this.requestUpdate();
  }

  /** compile on the plc host and deploy the returned package directly. */
}
