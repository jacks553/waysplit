// Пределы компаньона и расширения — одни и те же числа: компаньон отдаёт не больше серверов,
// чем у расширения локальных портов (PORT_RANGE). Иначе в окне два разных предела.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PORT_RANGE } from '../extension/lib/storage.js';

test('links.MaxServers у компаньона равен PORT_RANGE расширения', () => {
  const src = readFileSync(new URL('../host/internal/links/links.go', import.meta.url), 'utf8');
  const m = src.match(/^const MaxServers = (\d+)$/m);
  assert.ok(m, 'в host/internal/links/links.go нет «const MaxServers = N»');
  assert.equal(Number(m[1]), PORT_RANGE);
});
