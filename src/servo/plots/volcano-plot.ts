/**
 * <servo-vplot> — VolcanoPlot Lit wrapper for Servo Magician (plan §3.6/M5
 * item 3, first needed by Geometry in M4).
 *
 * Lifecycle: the WASM bundle loads lazily on first attach, the canvas is
 * created once per element, a ResizeObserver keeps it sized, and
 * `destroy()` runs on detach. Consumers get the live
 * {@link VolcanoPlotCanvas} via `plot` after the `ready` event and drive
 * `setData`/`renderIfStale` themselves; declarative one-shot scenes go
 * through the `scene` callback which runs once the canvas exists.
 *
 * The VolcanoCanvas op stream has no "clear" — `rebuild()` destroys and
 * recreates the canvas so a changed scene starts clean. Live channels
 * (setData handles) must be re-registered by the new scene.
 *
 * Degradation: when the vendored bundle is missing or canvas creation
 * fails the element emits `unavailable` and renders a notice — sections
 * keep working (numeric entry, tables) without the plot.
 */
import { html, LitElement, nothing, TemplateResult } from 'lit';
import { ref } from 'lit/directives/ref.js';
import { loadVolcanoPlot, VolcanoPlotCanvas } from '../../vendor/volcanoplot';

export class ServoVPlot extends LitElement {
  static properties = {
    title: { type: String },
    scene: { attribute: false },
    interactive: { type: Boolean },
  };

  /** Figure title (also used as the canvas aria-label). */
  declare title: string;
  /** One-shot declarative scene: called with the canvas after creation. */
  declare scene?: (plot: VolcanoPlotCanvas) => void;
  /** Enable pan/zoom interaction (default true). */
  declare interactive: boolean;

  /** Live canvas once ready — undefined while loading or after failure. */
  plot?: VolcanoPlotCanvas;
  /** True when the bundle/canvas could not be created. */
  unavailable = false;

  private canvasEl?: HTMLCanvasElement;
  private ro?: ResizeObserver;
  private attaching?: Promise<void>;
  private destroyed = false;

  createRenderRoot(): this {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.title ??= '';
    this.interactive ??= true;
  }

  disconnectedCallback(): void {
    this.destroyed = true;
    this.ro?.disconnect();
    this.plot?.destroy();
    this.plot = undefined;
    super.disconnectedCallback();
  }

  /** Recreate the canvas and re-run the scene (config/data shape changed). */
  rebuild(): void {
    this.ro?.disconnect();
    this.plot?.destroy();
    this.plot = undefined;
    this.unavailable = false;
    this.attaching = undefined;
    void this.attach();
  }

  private async attach(): Promise<void> {
    if (this.attaching || this.destroyed) return this.attaching;
    this.attaching = (async () => {
      const bundle = await loadVolcanoPlot();
      if (this.destroyed) return;
      if (!bundle || !this.canvasEl) {
        this.unavailable = true;
        this.dispatchEvent(new CustomEvent('unavailable'));
        this.requestUpdate();
        return;
      }
      try {
        this.plot = await bundle.createCanvas(this.canvasEl);
      } catch {
        this.unavailable = true;
        this.dispatchEvent(new CustomEvent('unavailable'));
        this.requestUpdate();
        return;
      }
      if (this.destroyed) {
        this.plot.destroy();
        this.plot = undefined;
        return;
      }
      this.plot.enableInteraction(this.interactive);
      this.plot.grid(true);
      if (this.scene) this.scene(this.plot);
      this.plot.render();
      this.dispatchEvent(new CustomEvent('ready', { detail: { plot: this.plot } }));
      this.ro = new ResizeObserver(() => this.plot?.resize());
      this.ro.observe(this.canvasEl);
      this.requestUpdate();
    })();
    try {
      await this.attaching;
    } finally {
      this.attaching = undefined;
    }
  }

  private canvasRef = (el: Element | undefined): void => {
    if (el instanceof HTMLCanvasElement) {
      this.canvasEl = el;
      // Kick attach once the element exists (first render).
      void this.attach();
    }
  };

  protected render(): TemplateResult {
    return html`<div class="servo-vplot">
      <canvas ${ref(this.canvasRef)} aria-label=${this.title || 'servo plot'} role="img"></canvas>
      ${
        this.unavailable
          ? html`<p class="widget-empty servo-vplot-unavailable">
              Plot unavailable — the VolcanoPlot bundle failed to load.
            </p>`
          : nothing
      }
    </div>`;
  }
}

customElements.define('servo-vplot', ServoVPlot);
