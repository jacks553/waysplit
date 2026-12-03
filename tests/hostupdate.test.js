// «Обновите компаньон» (STYLE.md, пункт 25): компаньон старше советуемого, но расширение с ним ещё
// работает. Магазин обновляет только расширение — исправления в компаньоне человек ставит сам.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_HOST_VERSION, RECOMMENDED_HOST_VERSION, hostUpdateShown, olderThan } from '../extension/lib/companion.js';
import { S1, setup } from './fakes.js';

test('советуемый компаньон — 1.4.0, не младше обязательного', () => {
  assert.equal(RECOMMENDED_HOST_VERSION, '1.4.0');
  assert.ok(!olderThan(RECOMMENDED_HOST_VERSION, MIN_HOST_VERSION));
});

test('строка «Обновите компаньон»: когда показывать', () => {
  assert.equal(hostUpdateShown('1.3.0'), true, 'компаньон 1.3.0 — советуем обновить');
  assert.equal(hostUpdateShown('1.0.0'), true, 'самый старый, с которым ещё работаем');
  assert.equal(hostUpdateShown('1.4.0'), false, 'уже новый');
  assert.equal(hostUpdateShown('1.5.0'), false);
  assert.equal(hostUpdateShown('0.9.0'), false, 'старше обязательного — это беда «Старая версия», не строка');
  assert.equal(hostUpdateShown(null), false, 'версия неизвестна');
  assert.equal(hostUpdateShown('1.3.0', '1.4.1'), false, 'ждёт обновление расширения — только его строка');
});

test('фон кладёт версию компаньона из ответа apply в состояние для окна', async () => {
  const x = setup({ local: { settings: { language: 'ru', themeLcd: 'dark' }, siteSetsApplied: true, enabled: true, servers: [S1], currentServerId: 's_1', autoServer: false },
    host: { apply: async () => ({ running: true, pid: 7, hostVersion: '1.3.0' }) } });
  await x.c.init();
  assert.equal(x.store.session.status.hostVersion, '1.3.0');
  assert.equal(hostUpdateShown(x.store.session.status.hostVersion), true);
});
