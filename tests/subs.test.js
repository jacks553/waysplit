// Тесты совместимости подписок (SPEC-SUBS.md): «Проверить подписку».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { S1, setup } from './fakes.js';

const SUB = { id: 'u_1', name: 'Тест', url: 'https://sub.example.com/api/sub/SECRET', intervalHours: 12, updatedAt: 1, info: null };

test('«Проверить подписку»: без идентификатора устройства, пока человек не попросил', async () => {
  const asked = [];
  const { c, store } = setup({
    local: { servers: [{ ...S1, subscriptionId: 'u_1' }], currentServerId: 's_1', subscriptions: [SUB] },
    host: { sub_info: (p) => { asked.push(p); return { report: 'Проверка подписки (адрес скрыт)', device: p.device, viaVpn: false }; } },
  });
  await c.init();
  const r = await c.checkSubscription('u_1');
  assert.deepEqual(asked[0], { url: SUB.url, device: false, proxyServerId: '' });
  assert.equal(r.report, 'Проверка подписки (адрес скрыт)');
  assert.equal(r.device, false);
  await c.checkSubscription('u_1', 'да'); // только настоящее true считается согласием
  assert.equal(asked[1].device, false);
  const r2 = await c.checkSubscription('u_1', true);
  assert.equal(asked[2].device, true);
  assert.equal(r2.device, true);
  assert.match(store.session.events.at(-1).text, /Проверка подписки «Тест» с идентификатором устройства/);
  assert.ok(!JSON.stringify(store.session.events).includes('SECRET'), 'адреса подписки в журнале нет');
  await assert.rejects(c.checkSubscription('u_nope'), /Такой подписки нет/);
});

// SPEC-SUBS, шаг 2: привязка к устройству и сообщение провайдера.
const NL = { key: 'k1', name: 'NL', link: 'vless://x@nl.example.com:443#NL', protocol: 'vless', address: 'nl.example.com', port: 443, transport: 'tcp', security: 'reality', core: 'sing-box' };

test('подписка с привязкой к устройству: запоминается, дальше — сразу с идентификатором', async () => {
  const asked = [];
  let used = true;
  const { c, store } = setup({
    local: { subscriptions: [{ ...SUB, updatedAt: null }] },
    host: { fetch_subscription: (p) => { asked.push(p.device); return { servers: [NL], errors: [], deviceUsed: used, announce: 'Пишите в поддержку' }; } },
  });
  await c.init();
  const r = await c.updateSubscription('u_1');
  assert.equal(asked[0], false, 'первый раз — без идентификатора (компаньон сам повторит с ним)');
  assert.equal(r.device, true);
  let sub = store.local.subscriptions[0];
  assert.equal(sub.device, true);
  assert.equal(sub.announce, 'Пишите в поддержку');
  assert.match(store.session.events.map((e) => e.text).join('\n'), /отдаёт серверы только устройствам — этот компьютер привязан/);
  used = false; // привязка не теряется, даже если компаньон не сообщил о ней снова
  await c.updateSubscription('u_1');
  assert.equal(asked[1], true, 'привязанная — сразу с идентификатором');
  sub = store.local.subscriptions[0];
  assert.equal(sub.device, true);
  const backup = await c.exportBackup();
  assert.equal(backup.subscriptions[0].device, true, 'в резервной копии — привязка (секретом не является)');
});

test('итог добавления подписки говорит о привязке', async () => {
  const { addSummary } = await import('../extension/lib/format.js');
  const text = addSummary({ added: 0, skipped: [], subscriptions: [{ name: 'П', added: 2, kept: 0, skipped: [], device: true }] });
  assert.match(text, /привязана к этому компьютеру как устройство/);
});

// Аудит № 21: название подписки от провайдера (profile-title) чистится, как имена из резервной
// копии: без управляющих символов и знаков направления текста, переводы строки — пробелом, до 100
// знаков. Перевод строки в имени подделал бы строку журнала, знаки направления разворачивают текст.
test('№ 21: название подписки от провайдера — без управляющих символов и знаков направления, до 100 знаков', async () => {
  const { mergeSubscription } = await import('../extension/lib/subscriptions.js');
  const { normalize } = await import('../extension/lib/storage.js');
  const st = normalize({ subscriptions: [SUB] });
  const name = (title) => mergeSubscription(st, 'u_1', { servers: [NL], errors: [], title }, 5).patch.subscriptions[0].name;
  assert.equal(name('  \u202eПровайдер\nVPN\x00\u200f\u2066\u061c\x7f\x9b  '), 'Провайдер VPN');
  assert.equal(name('\u202a\u202b\u202c\u202d\u2067\u2068\u2069\u200e \t\r\n'), 'Тест', 'одни управляющие — прежнее имя');
  assert.equal(name('Я'.repeat(150)), 'Я'.repeat(100));
  assert.ok(name(`a${'😀'.repeat(150)}`).isWellFormed(), 'обрезка не рвёт эмодзи пополам');
  assert.equal(name(42), 'Тест', 'не строка — прежнее имя');
  assert.equal(name('Обычное имя'), 'Обычное имя');
});

// Аудит № 21 и № 8: имена из резервной копии чистятся той же функцией; имя подписки по умолчанию —
// хост адреса подписки без того, что прилипло к нему («;ключ»), как на экране подписки (maskUrl).
test('№ 21, 8: имена из копии без управляющих символов; имя подписки по умолчанию — хост без «;ключа»', async () => {
  const { subHost } = await import('../extension/lib/subscriptions.js');
  assert.equal(subHost('https://sub.example.com;ключ/api/SECRET'), 'sub.example.com');
  assert.equal(subHost('https://sub.example.com;KEY'), 'sub.example.com');
  assert.equal(subHost('https://user:pass@sub.example.com/x'), 'sub.example.com');
  assert.equal(subHost('https://xn--e1afmkfd.xn--p1ai/x'), 'пример.рф');
  assert.equal(subHost('https://пример.рф;ключ/x'), 'пример.рф');
  assert.equal(subHost('http://[2001:db8::1]:8080/x'), '[2001:db8::1]');
  assert.equal(subHost('не адрес'), 'Подписка');

  const parse_links = () => ({ servers: [{ ...NL, link: 'vless://x@nl.example.com:443' }], errors: [] });
  const { c, store } = setup({ local: { settings: { language: 'ru' }, siteSetsApplied: true }, host: { parse_links } });
  await c.init();
  await c.importBackup(JSON.parse(JSON.stringify({
    type: 'backup',
    servers: [{ id: 'a', link: 'vless://x@nl.example.com:443', name: '\u202eNL\r\nFAKE 2026-12-03\x00' }],
    subscriptions: [
      { id: 'u1', url: 'https://sub.example.com;ключ/api', name: '\u2066\u200f ' },
      { id: 'u2', url: 'https://sub.example.com/x', name: '\u202eПодписка\x1b[31m' },
    ],
  })));
  assert.equal(store.local.servers[0].name, 'NL  FAKE 2026-12-03');
  assert.deepEqual(store.local.subscriptions.map((s) => s.name), ['sub.example.com', 'Подписка[31m']);
});
