/**
 * Loader for the vendored @volcanoplot/web bundle (VolcanoPlot WASM engine
 * + WebGPU renderer with Canvas2D fallback).
 *
 * Sources live in the standalone VolcanoPlot repo (sibling checkout
 * ../VolcanoPlot, github.com/ulikoehler/VolcanoPlot, `web/` package
 * @volcanoplot/web). The prebuilt Emscripten artifacts live in
 * public/vendor/volcanoplot/ and are served verbatim because the WASM
 * toolchain is not part of this build. Refresh them with
 * `cd ../VolcanoPlot/web && npm run build` (requires emscripten), then
 * copy web/dist/{bundle.mjs,volcanoplot.js,volcanoplot.wasm,
 * volcanoplot.data} here.
 */

/** Subset of the VolcanoCanvas API used by the dashboard + Servo Magician. */
export interface VolcanoPlotCanvas {
  line(xs: ArrayLike<number>, ys: ArrayLike<number>, color?: string): number;
  scatter(xs: ArrayLike<number>, ys: ArrayLike<number>, color?: string): number;
  fillBetween(
    xs: ArrayLike<number>,
    y1: ArrayLike<number>,
    y2: ArrayLike<number>,
    color?: string,
  ): number;
  spectrum(signal: ArrayLike<number>, fs?: number): number;
  psd(signal: ArrayLike<number>, fs?: number): number;
  specgram(signal: ArrayLike<number>, fs?: number): number;
  heatmap(values: ArrayLike<number>, w: number, h: number, cmap?: string): number;
  contour(values: ArrayLike<number>, w: number, h: number, levels?: number, cmap?: string): number;
  surface(values: ArrayLike<number>, w: number, h: number, elev?: number, azim?: number): number;
  bar(heights: ArrayLike<number>, labels?: string[], color?: string): number;
  groupedBar(heights: ArrayLike<number>[]): number;
  errorbar(
    xs: ArrayLike<number>,
    ys: ArrayLike<number>,
    yerr: ArrayLike<number>,
    color?: string,
  ): number;
  setData(handle: number, xs: ArrayLike<number>, ys: ArrayLike<number>): void;
  subplot(nrows: number, ncols: number, index: number): number;
  axes(i: number): void;
  plot3d(
    xs: ArrayLike<number>,
    ys: ArrayLike<number>,
    zs: ArrayLike<number>,
    elev?: number,
    azim?: number,
  ): number;
  scatter3d(
    xs: ArrayLike<number>,
    ys: ArrayLike<number>,
    zs: ArrayLike<number>,
    elev?: number,
    azim?: number,
  ): number;
  navcube(elev?: number, azim?: number, corner?: string, mode?: string): number;
  axhline(y: number, color?: string, width?: number): void;
  axvline(x: number, color?: string, width?: number): void;
  axhspan(y1: number, y2: number, color?: string): void;
  axvspan(x1: number, x2: number, color?: string): void;
  text(x: number, y: number, txt: string, coords?: 'data' | 'axes' | 'figure'): void;
  xlim(lo: number, hi: number): void;
  ylim(lo: number, hi: number): void;
  xscale(scale: string): void;
  yscale(scale: string): void;
  title(text: string): void;
  suptitle(text: string): void;
  xlabel(text: string): void;
  ylabel(text: string): void;
  grid(on?: boolean): void;
  legend(loc?: string): void;
  enableInteraction(on?: boolean): void;
  render(): void;
  renderIfStale(): boolean;
  resize(): void;
  destroy(): void;
}

interface VolcanoBundleSource {
  createCanvas(
    canvas: HTMLCanvasElement,
    moduleFactory: (arg: Record<string, unknown>) => Promise<unknown>,
  ): Promise<VolcanoPlotCanvas>;
}

/** Bundle facade with the emscripten module factory pre-bound. */
interface VolcanoBundle {
  createCanvas(canvas: HTMLCanvasElement): Promise<VolcanoPlotCanvas>;
}

let bundlePromise: Promise<VolcanoBundle | undefined> | undefined;

function assetUrl(name: string): string {
  return new URL(`${import.meta.env.BASE_URL}vendor/volcanoplot/${name}`, document.baseURI).href;
}

/**
 * Load the WASM bundle once. Resolves to undefined when the dynamic import
 * fails (e.g. assets missing in a dev checkout) — callers degrade to the
 * built-in renderers.
 */
export async function loadVolcanoPlot(): Promise<VolcanoBundle | undefined> {
  bundlePromise ??= (async () => {
    try {
      const bundle = (await import(
        /* @vite-ignore */ assetUrl('bundle.mjs')
      )) as VolcanoBundleSource;
      const glue = (await import(/* @vite-ignore */ assetUrl('volcanoplot.js'))) as {
        default: (arg: Record<string, unknown>) => Promise<unknown>;
      };
      return {
        createCanvas: (canvas) => bundle.createCanvas(canvas, glue.default),
      };
    } catch {
      return undefined;
    }
  })();
  return bundlePromise;
}
