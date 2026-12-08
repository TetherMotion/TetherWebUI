/** retain store + object-dictionary feature — controller for
    TetherPlcIde. State lives on the host element; this class owns the
    feature's actions and render fragments so it can be tested against a
    stub host without the rest of the IDE. */
import { html, nothing, TemplateResult } from 'lit';
import { ctlErrText, OdEntry, RetainStatus } from '../ctl';
import { defaultCodec, hex, odDecode, odEncode, odTypeName, parseHex } from '../typedval';
import type { TetherPlcIde } from '../plc-ide';

export class RetainOdCtl {
  constructor(private host: TetherPlcIde) {}

  retainCard(r: RetainStatus): TemplateResult {
    const host = this.host;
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
          @click=${() => host.deployCtl.ctlOp('retain flush', () => host.ctl.retainFlush())}
        >
          flush
        </button>
        <button
          class="chip-btn"
          title="clear the retain store"
          @click=${() => host.deployCtl.ctlOp('retain clear', () => host.ctl.retainClear())}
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
  async onRetainDump(): Promise<void> {
    const host = this.host;
    try {
      const bytes = await host.ctl.retainDump();
      const url = URL.createObjectURL(
        new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = `${host.prog?.name ?? 'retain'}-dump.bin`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      host.ctlErr = ctlErrText(e);
    }
  }

  // ---- object dictionary ----------------------------------------------

  odCard(): TemplateResult {
    const host = this.host;
    const entries = host.odEntries ?? [];
    const vals = host.odVals ?? {};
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
                  const odTy = host.odTypes?.[key];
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
                              .value=${host.odWriteHex[key] ?? ''}
                              @input=${(ev: Event) =>
                                (host.odWriteHex[key] = (ev.target as HTMLInputElement).value)}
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

  async onOdList(): Promise<void> {
    const host = this.host;
    try {
      host.odEntries = await host.ctl.odList();
      host.odVals = {};
      host.ctlErr = '';
    } catch (e) {
      host.ctlErr = `object dictionary: ${ctlErrText(e)}`;
    }
    host.requestUpdate();
  }

  async onOdRead(e: OdEntry): Promise<void> {
    const host = this.host;
    try {
      const v = await host.ctl.odRead(e.index, e.sub);
      host.odVals = { ...(host.odVals ?? {}), [`${e.index}.${e.sub}`]: odDecode(v) };
      host.odRaw = { ...(host.odRaw ?? {}), [`${e.index}.${e.sub}`]: v.data };
      host.odTypes = { ...(host.odTypes ?? {}), [`${e.index}.${e.sub}`]: v.type };
      host.ctlErr = '';
    } catch (err) {
      host.ctlErr = `object dictionary read: ${ctlErrText(err)}`;
    }
    host.requestUpdate();
  }

  async onOdRefreshAll(): Promise<void> {
    const host = this.host;
    const entries = host.odEntries ?? [];
    const vals: Record<string, string> = {};
    const raws: Record<string, Uint8Array> = {};
    const types: Record<string, number> = {};
    for (const e of entries) {
      if (e.access === 2) continue; // write-only has nothing to read
      try {
        const v = await host.ctl.odRead(e.index, e.sub);
        vals[`${e.index}.${e.sub}`] = odDecode(v);
        raws[`${e.index}.${e.sub}`] = v.data;
        types[`${e.index}.${e.sub}`] = v.type;
      } catch {
        /* per-row read failure leaves the cell blank */
      }
    }
    host.odVals = vals;
    host.odRaw = raws;
    host.odTypes = types;
    host.requestUpdate();
  }

  async onOdWrite(e: OdEntry): Promise<void> {
    const host = this.host;
    const key = `${e.index}.${e.sub}`;
    const text = (host.odWriteHex[key] ?? '').trim();
    if (!text) {
      host.ctlErr = 'object dictionary: enter a value first';
      return;
    }
    /* declared OD_T_* type wins (learned on read); write-only objects
       fall back to the length-codec/hex path */
    let bytes: Uint8Array;
    const raw = host.odRaw?.[key];
    const declaredLen = e.len || raw?.length || 0;
    const odType = host.odTypes?.[key];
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
      host.ctlErr = `object dictionary write: ${ctlErrText(err)}`;
      return;
    }
    /* length check applies to fixed-width types only — for STR/BYTES
       the listed len is the *current* value size, not a capacity */
    const fixedWidth = odType === undefined || odType <= 4;
    if (fixedWidth && declaredLen && bytes.length !== declaredLen) {
      host.ctlErr = `object dictionary: value is ${bytes.length} B but the object declares ${declaredLen} B`;
      return;
    }
    try {
      const ok = await host.ctl.odWrite(e.index, e.sub, bytes);
      host.ctlErr = ok
        ? ''
        : `object dictionary write refused (0x${e.index.toString(16)}/sub${e.sub})`;
      delete host.odWriteHex[key];
      await this.onOdRead(e);
    } catch (err) {
      host.ctlErr = `object dictionary write: ${ctlErrText(err)}`;
    }
    host.requestUpdate();
  }
}
