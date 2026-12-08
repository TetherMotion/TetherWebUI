/**
 * Project templates — picker dismissal keys and the lazy catalog loader.
 * The template documents themselves live in ./templates/catalog.ts and
 * load on first use so their JSON stays out of the eager IDE chunk.
 */

export type { ProjectTemplate } from './templates/catalog';

/** Picker dismissal keys — sessionStorage suppresses the auto-open
 *  for this tab, localStorage suppresses it permanently. */
export const TPL_PICKER_SESSION_KEY = 'tether.plc.tplPicker.off';
export const TPL_PICKER_FOREVER_KEY = 'tether.plc.tplPicker.never';

/** True when the picker should auto-open for a fresh empty project. */
export function tplPickerWanted(
  session: { getItem(k: string): string | null },
  local: { getItem(k: string): string | null },
): boolean {
  return (
    local.getItem(TPL_PICKER_FOREVER_KEY) === null &&
    session.getItem(TPL_PICKER_SESSION_KEY) === null
  );
}

let catalogPromise: Promise<typeof import('./templates/catalog')> | undefined;

/** Load the template catalog (JSON docs) on first call; cached after. */
export function loadTemplates(): Promise<typeof import('./templates/catalog')> {
  catalogPromise ??= import('./templates/catalog');
  return catalogPromise;
}
