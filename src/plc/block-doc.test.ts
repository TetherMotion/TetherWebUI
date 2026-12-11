import { describe, expect, it } from 'vitest';
import { pinDescription } from './block-doc';

describe('builtin timer pin documentation', () => {
  it('documents duration syntax on every timer PT pin', () => {
    for (const typeRef of ['TON', 'TOF', 'TP', 'T_RETRIG', 'T_BLINK', 'T_WATCHDOG', 'T_ACCUM']) {
      const desc = pinDescription(typeRef, 'PT', [], 'in', 1);
      expect(desc, typeRef).toBeTruthy();
      expect(desc, typeRef).toContain('3s');
      expect(desc, typeRef).toContain('500ms');
      expect(desc, typeRef).toContain('T#3s');
    }
  });
});
