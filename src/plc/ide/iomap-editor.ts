/** composition layer: deploy-map row editor. */
import { html, nothing, TemplateResult } from 'lit';
import {
  serializeDeployMap,
  parseBusCatalog,
  parseDeployMap,
  validateDeployMapText,
  type DeployMapChannel,
} from '../deploymap';
import { IdeRetainOd } from './retain-od';

export abstract class IdeIomapEditor extends IdeRetainOd {
  protected openMapRows(): void {
    const draft = this.mapEdit ?? this.genMap?.text ?? this.project.deployMap ?? '';
    const m = parseDeployMap(draft);
    this.mapRows = {
      inSize: m.inSize,
      outSize: m.outSize,
      channels: m.channels.map((c) => ({ ...c })),
      bindings: m.bindings.map((b) => ({ ...b })),
    };
    this.requestUpdate();
  }

  protected mapRow(k: string, v: string): void {
    const r = this.mapRows;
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
    this.requestUpdate();
  }

  protected mapBindRow(i: number, k: 'at' | 'key', v: string): void {
    const b = this.mapRows?.bindings[i];
    if (b) {
      b[k] = v;
      this.requestUpdate();
    }
  }

  protected addMapChannel(): void {
    this.mapRows?.channels.push({ dir: 'in', off: 0, size: 1, key: 'ch0' });
    this.requestUpdate();
  }

  protected addMapBind(): void {
    this.mapRows?.bindings.push({ at: '%IX0.0', key: 'ch0' });
    this.requestUpdate();
  }

  protected delMapRow(kind: 'chan' | 'bind', i: number): void {
    if (kind === 'chan') this.mapRows?.channels.splice(i, 1);
    else this.mapRows?.bindings.splice(i, 1);
    this.requestUpdate();
  }

  /** serialize rows back into the editable map text. */
  protected applyMapRows(): void {
    const r = this.mapRows;
    if (!r) return;
    this.mapEdit = serializeDeployMap({
      inSize: r.inSize,
      outSize: r.outSize,
      channels: r.channels,
      bindings: r.bindings,
      safety: [],
    });
    this.mapRows = undefined;
    this.mapViolations = validateDeployMapText(this.mapEdit, this.busEndpoints());
    this.requestUpdate();
  }

  /** editable channel/binding grid — the graphical deploy-map editor. */
  protected mapRowsEditor(): TemplateResult {
    const r = this.mapRows!;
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
            this.mapRows = undefined;
            this.requestUpdate();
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
  protected busEndpoints() {
    const t = this.busData?.bus;
    return t ? parseBusCatalog(t) : undefined;
  }

  /** true when the channel's pdo endpoint exists in the discovered
      catalog (unknown until /bus answers — then only real misses warn). */
  protected pdoOnBus(c: DeployMapChannel, bus?: ReturnType<typeof parseBusCatalog>): boolean {
    if (!c.pdo || !bus?.length) return true;
    return bus.some((e) => e.key === c.pdo && e.tx === (c.dir === 'in'));
  }
}
