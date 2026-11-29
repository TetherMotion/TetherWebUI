/** composition layer: retain store and object-dictionary cards/actions. */
import { html, nothing, TemplateResult } from 'lit';
import { OdEntry, RetainStatus } from '../ctl';
import { defaultCodec, hex, odDecode, odEncode, odTypeName, parseHex } from '../typedval';
import { IdeDebugControl } from './debug-control';

export abstract class IdeRetainOd extends IdeDebugControl {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract ctlOp(...args: any[]): any;

  protected retainCard(r: RetainStatus): TemplateResult {
    return html`
      <h4>
        retain store
        <span class="plc-dim">
          ${r.attached ? (r.dirty ? 'dirty' : 'clean') : 'detached'} · ${r.len}B · gen
          ${r.generation}
        </span>
      </h4>
      <div class="plc-ops">
        <button
          class="chip-btn"
          title="flush dirty retain bytes to the retain store now"
          @click=${() => this.ctlOp('retain flush', () => this.ctl.retainFlush())}
        >
          flush
        </button>
        <button
          class="chip-btn"
          title="clear the retain store"
          @click=${() => this.ctlOp('retain clear', () => this.ctl.retainClear())}
        >
          clear
        </button>
        <button
          class="chip-btn"
          title="download the raw retain region as a .bin file"
          @click=${() => void this.onRetainDump()}
        >
          dump…
        </button>
        <span class="plc-dim">
          ${r.flushes} flushes · ${r.restores} restores · ${r.losses} losses
        </span>
      </div>
    `;
  }

  /** download the raw retain region as a .bin file. */
  protected async onRetainDump(): Promise<void> {
    try {
      const bytes = await this.ctl.retainDump();
      const url = URL.createObjectURL(
        new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = `${this.prog?.name ?? 'retain'}-dump.bin`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      this.ctlErr = e instanceof Error ? e.message : String(e);
    }
  }

  // ---- object dictionary ----------------------------------------------

  protected odCard(): TemplateResult {
    const entries = this.odEntries ?? [];
    const vals = this.odVals ?? {};
    return html`
      <h4>
        object dictionary
        <span class="plc-dim">${entries.length ? `${entries.length} objects` : ''}</span>
      </h4>
      <div class="plc-ops">
        <button
          class="chip-btn"
          title="load the object dictionary entries from the target"
          @click=${() => void this.onOdList()}
        >
          list
        </button>
        <button
          class="chip-btn"
          title="read every object dictionary entry"
          ?disabled=${!entries.length}
          @click=${() => void this.onOdRefreshAll()}
        >
          read all
        </button>
      </div>
      ${
        entries.length
          ? html`<table class="plc-table">
              <thead>
                <tr>
                  <th>index</th>
                  <th>sub</th>
                  <th>name</th>
                  <th>access</th>
                  <th>value</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${entries.map((e) => {
                  const key = `${e.index}.${e.sub}`;
                  const acc = ['ro', 'rw', 'wo'][e.access] ?? '?';
                  const odTy = this.odTypes?.[key];
                  return html`<tr>
                    <td class="plc-dim">0x${e.index.toString(16).padStart(4, '0')}</td>
                    <td>${e.sub}</td>
                    <td>${e.name}</td>
                    <td>${acc}</td>
                    <td>
                      ${vals[key] !== undefined ? html`<code>${vals[key]}</code>` : '—'}
                      ${odTy !== undefined ? html`<span class="plc-dim"> ${odTypeName(odTy)}</span>` : nothing}
                      ${
                        e.access !== 0
                          ? html`<input
                              class="fbd-in plc-force-in"
                              placeholder=${odTy !== undefined ? odTypeName(odTy) : 'hex'}
                              title=${odTy !== undefined ? `write as ${odTypeName(odTy)}` : 'write as hex'}
                              .value=${this.odWriteHex[key] ?? ''}
                              @input=${(ev: Event) =>
                                (this.odWriteHex[key] = (ev.target as HTMLInputElement).value)}
                            />`
                          : nothing
                      }
                    </td>
                    <td>
                      <button
                        class="chip-btn"
                        title="read this object dictionary entry"
                        @click=${() => void this.onOdRead(e)}
                      >
                        read
                      </button>
                      ${
                        e.access !== 0
                          ? html`<button
                              class="chip-btn"
                              title="write the entered value to this object dictionary entry"
                              @click=${() => void this.onOdWrite(e)}
                            >
                              write
                            </button>`
                          : nothing
                      }
                    </td>
                  </tr>`;
                })}
              </tbody>
            </table>`
          : html`<p class="plc-dim">No objects loaded — press list.</p>`
      }
    `;
  }

  protected async onOdList(): Promise<void> {
    try {
      this.odEntries = await this.ctl.odList();
      this.odVals = {};
      this.ctlErr = '';
    } catch (e) {
      this.ctlErr = `object dictionary: ${e instanceof Error ? e.message : e}`;
    }
    this.requestUpdate();
  }

  protected async onOdRead(e: OdEntry): Promise<void> {
    try {
      const v = await this.ctl.odRead(e.index, e.sub);
      this.odVals = { ...(this.odVals ?? {}), [`${e.index}.${e.sub}`]: odDecode(v) };
      this.odRaw = { ...(this.odRaw ?? {}), [`${e.index}.${e.sub}`]: v.data };
      this.odTypes = { ...(this.odTypes ?? {}), [`${e.index}.${e.sub}`]: v.type };
      this.ctlErr = '';
    } catch (err) {
      this.ctlErr = `object dictionary read: ${err instanceof Error ? err.message : err}`;
    }
    this.requestUpdate();
  }

  protected async onOdRefreshAll(): Promise<void> {
    const entries = this.odEntries ?? [];
    const vals: Record<string, string> = {};
    const raws: Record<string, Uint8Array> = {};
    const types: Record<string, number> = {};
    for (const e of entries) {
      if (e.access === 2) continue; // write-only has nothing to read
      try {
        const v = await this.ctl.odRead(e.index, e.sub);
        vals[`${e.index}.${e.sub}`] = odDecode(v);
        raws[`${e.index}.${e.sub}`] = v.data;
        types[`${e.index}.${e.sub}`] = v.type;
      } catch {
        /* per-row read failure leaves the cell blank */
      }
    }
    this.odVals = vals;
    this.odRaw = raws;
    this.odTypes = types;
    this.requestUpdate();
  }

  protected async onOdWrite(e: OdEntry): Promise<void> {
    const key = `${e.index}.${e.sub}`;
    const text = (this.odWriteHex[key] ?? '').trim();
    if (!text) {
      this.ctlErr = 'object dictionary: enter a value first';
      return;
    }
    /* declared OD_T_* type wins (learned on read); write-only objects
       fall back to the length-codec/hex path */
    let bytes: Uint8Array;
    const raw = this.odRaw?.[key];
    const declaredLen = e.len || raw?.length || 0;
    const odType = this.odTypes?.[key];
    const codec = declaredLen > 0 ? defaultCodec(declaredLen) : undefined;
    try {
      if (odType !== undefined) bytes = odEncode(odType, text);
      else {
        const looksNumeric =
          /^-?[\d.]+\s*(ms|s|m|us|ns)?$/i.test(text) || /^(true|false|on|off)$/i.test(text);
        if (codec && looksNumeric) bytes = codec.encode(text);
        else bytes = parseHex(text);
      }
    } catch (err) {
      this.ctlErr = `object dictionary write: ${err instanceof Error ? err.message : err}`;
      return;
    }
    /* length check applies to fixed-width types only — for STR/BYTES
       the listed len is the *current* value size, not a capacity */
    const fixedWidth = odType === undefined || odType <= 4;
    if (fixedWidth && declaredLen && bytes.length !== declaredLen) {
      this.ctlErr = `object dictionary: value is ${bytes.length} B but the object declares ${declaredLen} B`;
      return;
    }
    try {
      const ok = await this.ctl.odWrite(e.index, e.sub, bytes);
      this.ctlErr = ok
        ? ''
        : `object dictionary write refused (0x${e.index.toString(16)}/sub${e.sub})`;
      delete this.odWriteHex[key];
      await this.onOdRead(e);
    } catch (err) {
      this.ctlErr = `object dictionary write: ${err instanceof Error ? err.message : err}`;
    }
    this.requestUpdate();
  }

  // ---- io map ---------------------------------------------------------

  /** process-image layout — the package's DEPLOY_MAP section in
      bridge format: `image in=N out=M`, `in|out off= size= key=
      [pdo=] [type=] [safe=]`, `bind <at> <key>`, `safety <key>`,
      `hash <sha>`. */
  /** parse the current draft into editable channel/binding rows. */
}
