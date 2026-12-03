// Сколько пропущено — по-честному: компаньон отдаёт не больше 100 пропущенных строк и итоговые
// записи («и ещё 49 900, подробностей нет», «принимает не больше 199 серверов»). Такая запись стоит за
// count строк, и окно считает пропущенных по count, а не по числу записей.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSummary } from '../extension/lib/format.js';
import { setup } from './fakes.js';

const info = (key, name) => ({
  key, name, link: `vless://x@${key}.example.com:443#${name}`, protocol: 'vless', address: `${key}.example.com`, port: 443, transport: 'tcp', security: 'reality',
});

// Ответ компаньона на 50 000 мусорных строк и 500 серверов: 100 строк с причиной и две итоговые записи.
function errors() {
  const out = [];
  for (let i = 1; i <= 100; i++) out.push({ line: i, text: `мусор ${i}`, reason: 'не похоже на ссылку сервера', msg: 'not_a_link' });
  out.push({ line: 0, text: '', reason: 'и ещё 49900, подробностей нет', msg: 'skipped_more', params: { more: 49900 }, count: 49900 });
  out.push({ line: 0, text: '', reason: 'Waysplit принимает не больше 199 серверов: остальные не добавлены', msg: 'too_many_servers', params: { max: 199 }, count: 301 });
  return out;
}

test('пропущенные считаются по count итоговых записей: ссылки, подписка, обновление подписки', async () => {
  const { c, store } = setup({
    host: {
      parse_links: () => ({ servers: [info('k1', 'NL')], errors: errors(), subscriptions: ['https://sub.example.com/s/SECRET'] }),
      fetch_subscription: () => ({ servers: [info('k2', 'DE')], errors: errors(), title: 'Подписка', info: null }),
    },
  });
  await c.init();
  const res = await c.addLinks('много строк');
  const text = addSummary(res);
  // 100 строк + 49 900 без подробностей + 301 сервер сверх предела.
  assert.match(text, /^Добавлено 1, пропущено 50301: /);
  assert.match(text, /Подписка «Подписка»: серверов 1, новых 1, пропущено 50301 \(/);
  assert.match(text, /не похоже на ссылку сервера; и ещё 49900, подробностей нет; Waysplit принимает не больше 199 серверов/);
  assert.doesNotMatch(text, /показаны/);

  const upd = await c.updateSubscription(store.local.subscriptions[0].id);
  assert.equal(upd.skipped.length, 102, 'записи остаются записями');
  const ev = store.session.events.at(-1).text;
  assert.match(ev, /обновлена: новых 0, удалено 0, пропущено 50301$/);
});
