import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('supabase/functions/_shared/money.mjs is byte-identical to shared/money.mjs', () => {
  const a = readFileSync(new URL('../shared/money.mjs', import.meta.url));
  const b = readFileSync(new URL('../supabase/functions/_shared/money.mjs', import.meta.url));
  assert.ok(a.equals(b), 'run: bash scripts/sync-shared.sh');
});
