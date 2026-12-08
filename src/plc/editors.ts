/**
 * Lazy editor loaders — each editor module is a separate bundle chunk,
 * imported the first time a document pane needs it. Panes emit the custom
 * element tag unconditionally: LitElement replays properties that were set
 * before upgrade, so the tag renders empty for a tick and upgrades in
 * place once the chunk lands.
 */

const loadFbd = () => import('./fbd-canvas');
const loadLd = () => import('./ld-canvas');
const loadSt = () => import('./st-editor');
const loadCurve = () => import('./tempcurve');
const loadTune = () => import('./temp-tune');

const TAG_LOADERS: Record<string, () => Promise<unknown>> = {
  'fbd-canvas': loadFbd,
  'ld-canvas': loadLd,
  'st-editor': loadSt,
  'temp-curve': loadCurve,
  'temp-tune': loadTune,
};

/** In-flight module loads, deduped by loader so one import serves all tags in a module. */
const inflight = new Map<() => Promise<unknown>, Promise<void>>();

/**
 * Resolve once the custom element for `tag` is registered. Tags without a
 * loader (e.g. already-eagerly imported in tests) resolve immediately.
 */
export function ensureEditorTag(tag: string): Promise<void> {
  /* customElements may be gone when a deferred render lands after a
     test DOM teardown — nothing to upgrade then anyway. */
  if (typeof customElements === 'undefined') return Promise.resolve();
  const loader = TAG_LOADERS[tag];
  if (!loader || customElements.get(tag)) return Promise.resolve();
  let pending = inflight.get(loader);
  if (!pending) {
    pending = loader().then(
      () => undefined,
      (err: unknown) => {
        inflight.delete(loader);
        throw err;
      },
    );
    inflight.set(loader, pending);
  }
  return pending;
}
