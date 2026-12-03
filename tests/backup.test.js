// Тесты импорта резервной копии и файла правил: чужие и испорченные файлы (аудит 1.4.0, № 9 и № 22).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, S1 } from './fakes.js';

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const L = (n) => `vless://u${n}@h${n}.example.com:443`;

// Как компаньон: каждая строка vless://… — сервер, остальное — ошибка.
const parse_links = (p) => {
  const servers = [];
  const errors = [];
  for (const line of String(p.text).split('\n').map((x) => x.trim()).filter(Boolean)) {
    if (!line.startsWith('vless://')) {
      errors.push({ text: line.slice(0, 40), reason: 'не ссылка' });
      continue;
    }
    servers.push({ name: `N-${servers.length}`, link: line, protocol: 'vless', address: `h${servers.length}.example.com`, port: 443, transport: 'tcp', security: 'tls', key: `key:${line}` });
  }
  return { servers, errors };
};

async function fresh(local = {}) {
  const x = setup({ local: { servers: [S1], currentServerId: 's_1', settings: { language: 'ru' }, siteSetsApplied: true, ...local }, host: { parse_links } });
  await x.c.init();
  return x;
}

// Как chrome.runtime.sendMessage: данные проходят через JSON.
const sent = (data) => JSON.parse(JSON.stringify(data));

test('№ 9: id сервера и подписки из копии — только строка; null, число, true, массив и объект получают новый id', async () => {
  const x = await fresh();
  await x.c.importBackup(sent({
    type: 'backup',
    servers: [
      { id: null, link: L(1) }, { id: 7, link: L(2), subscriptionId: 5 }, { id: ['arr'], link: L(3) }, { id: true, link: L(4) },
      { id: { a: 1 }, link: L(5) }, { id: 's_ok', link: L(6), subscriptionId: 'u_ok' },
    ],
    subscriptions: [{ id: 5, url: 'https://a.example/1' }, { id: 'u_ok', url: 'https://a.example/2' }, { id: ['u_arr'], url: 'https://a.example/3' }],
    currentServerId: 7,
  }));
  const st = x.store.local;
  assert.equal(st.servers.length, 6);
  for (const s of st.servers) assert.ok(typeof s.id === 'string' && ID.test(s.id), `id сервера: ${JSON.stringify(s.id)}`);
  assert.equal(new Set(st.servers.map((s) => s.id)).size, 6, 'id не повторяются');
  assert.ok(st.servers.some((s) => s.id === 's_ok'), 'правильный id из копии сохранился');
  assert.deepEqual(st.subscriptions.map((s) => s.id), ['u_ok'], 'подписки с id не строкой пропущены');
  assert.deepEqual(st.servers.map((s) => s.subscriptionId), [null, null, null, null, null, 'u_ok']);
  assert.equal(typeof st.currentServerId, 'string');
  const apply = x.host.calls.filter((c) => c.cmd === 'apply').pop();
  if (apply) for (const s of apply.params.servers) assert.equal(typeof s.id, 'string');
});

// --- № 22: чужие и испорченные файлы ---

test('№ 22: записи серверов и подписок не объекты — пропускаются, а не сырой TypeError', async () => {
  const x = await fresh();
  const r = await x.c.importBackup(sent({ type: 'backup', servers: [null, 5, 'x', [], { id: 'a', link: L(1) }], subscriptions: [null, 7, 'x', [], { id: 'u_1', url: 'https://a.example/1' }] }));
  assert.deepEqual([r.servers, r.skipped, r.subscriptions], [1, 4, 1]);
  assert.deepEqual(x.store.local.servers.map((s) => s.id), ['a']);

  const y = await fresh();
  const r2 = await y.c.importBackup(sent({ type: 'backup', servers: [null] }));
  assert.deepEqual([r2.servers, r2.skipped], [0, 1]);
});

test('№ 22: непредвиденная ошибка разбора копии — BAD_FILE, данные не тронуты', async () => {
  const x = await fresh();
  const before = JSON.stringify(x.store.local);
  const data = { type: 'backup', servers: [{ id: 'a', link: L(1) }], get rules() { throw new TypeError("Cannot read properties of null (reading 'x')"); } };
  await assert.rejects(x.c.importBackup(data), (e) => e.code === 'BAD_FILE' && !/Cannot read/.test(e.message));
  assert.equal(JSON.stringify(x.store.local), before);
});

test('№ 22: подписки из копии — без повторов id, url только строка, имя до 100 знаков, интервал как в настройке', async () => {
  const x = await fresh();
  const long = 'Я'.repeat(150);
  await x.c.importBackup(sent({
    type: 'backup',
    servers: [{ id: 'a', link: L(1), name: long, subscriptionId: 'u1' }, { id: 'b', link: L(2), name: { a: 1 } }],
    settings: { subscriptionIntervalHours: 6 },
    subscriptions: [
      { id: 'u1', url: 'https://a.example/1', intervalHours: 24 }, { id: 'u1', url: 'https://a.example/2' },
      { id: 'u2', url: ['https://a.example/3'] }, { id: 'u3', url: 'https://a.example/4', name: { x: 1 }, intervalHours: -5 },
      { id: 'u4', url: 'https://a.example/5', intervalHours: 1e308 }, { id: 'u5', url: 'https://a.example/6', intervalHours: '0.0001' },
      { id: 'u6', url: 'https://a.example/7', intervalHours: 1.5 }, { id: 'u7', url: 'https://a.example/8', name: long, intervalHours: 168 },
    ],
  }));
  const subs = x.store.local.subscriptions;
  assert.deepEqual(subs.map((s) => s.id), ['u1', 'u3', 'u4', 'u5', 'u6', 'u7'], 'повтор u1 и url-массив отброшены');
  assert.equal(subs[0].url, 'https://a.example/1', 'из повторов — первая');
  assert.deepEqual(subs.map((s) => s.intervalHours), [24, 6, 6, 6, 6, 168], 'вне 1–168 или не целое — как в настройке копии');
  assert.equal(subs[1].name, 'a.example', 'имя не строка — адрес сервера подписки');
  assert.equal(subs[5].name, 'Я'.repeat(100));
  const servers = x.store.local.servers;
  assert.equal(servers[0].name, 'Я'.repeat(100), 'имя сервера — до 100 знаков, как при переименовании');
  assert.equal(servers[1].name, 'N-1', 'имя не строка — имя из ссылки');
});

test('№ 22: 20 000 правил в копии — быстро; принимается не больше MAX_RULES', async () => {
  const { MAX_RULES } = await import('../extension/lib/controller.js');
  assert.equal(MAX_RULES, 10000);
  const x = await fresh();
  const rules = Array.from({ length: 20000 }, (_, i) => ({ domain: `r${i}.example`, action: 'direct', siteDomains: [] }));
  const t0 = performance.now();
  const r = await x.c.importBackup(sent({ type: 'backup', servers: [{ id: 'a', link: L(1) }], rules }));
  const ms = performance.now() - t0;
  assert.equal(r.rules, MAX_RULES);
  assert.equal(x.store.local.rules.length, MAX_RULES);
  assert.equal(new Set(x.store.local.rules.map((q) => q.id)).size, MAX_RULES, 'id правил не повторяются');
  assert.equal(x.store.local.rules[0].domain, 'r0.example', 'берутся первые');
  assert.ok(ms < 4000, `${Math.round(ms)} мс`);
});

test('№ 22: файл правил на 20 000 правил — быстро; сверх MAX_RULES — пропущены с причиной', async () => {
  const { MAX_RULES } = await import('../extension/lib/controller.js');
  const x = await fresh({ rules: [] });
  const rules = Array.from({ length: 20000 }, (_, i) => ({ domain: `r${i}.example`, action: 'direct', enabled: i % 2 === 0 }));
  const t0 = performance.now();
  const r = await x.c.importRules(sent({ type: 'rules', rules }));
  const ms = performance.now() - t0;
  assert.equal(r.added, MAX_RULES);
  assert.equal(r.skipped.length, 20000 - MAX_RULES);
  assert.equal(new Set(r.skipped.map((s) => `${s.text} — ${s.reason}`)).size, 1, 'в сообщении — одна строка на все');
  assert.match(r.skipped[0].reason, /10[\s\u00a0,]?000/);
  assert.equal(x.store.local.rules.length, MAX_RULES);
  assert.equal(x.store.local.rules.filter((q) => !q.enabled).length, MAX_RULES / 2, 'выключенные из файла — выключены');
  assert.ok(ms < 4000, `${Math.round(ms)} мс`);

  // Правило на уже имеющийся домен при пределе обновляется, новое — нет.
  const more = await x.c.addRules(['r0.example', 'new.example'], 'proxy');
  assert.deepEqual([more.added, more.updated, more.skipped.length], [0, 1, 1]);
});

// Правка по проверке: правил почти MAX_RULES, а в файле тысячи новых доменов. В сообщении —
// первый пропущенный домен и одна строка на остальные, а не тысячи доменов через «;».
test('№ 22: сверх MAX_RULES — первый домен по имени, остальные одной строкой', async () => {
  const { MAX_RULES } = await import('../extension/lib/controller.js');
  const have = Array.from({ length: MAX_RULES - 10 }, (_, i) => ({ id: `r_${i}`, domain: `old${i}.example`, action: 'direct', serverId: null, enabled: true, siteDomains: [], siteDomainsRemoved: [] }));
  const x = await fresh({ rules: have });
  const rules = Array.from({ length: 5000 }, (_, i) => ({ domain: `new${i}.example`, action: 'direct' }));
  const r = await x.c.importRules(sent({ type: 'rules', rules }));
  assert.deepEqual([r.added, r.skipped.length], [10, 4990]);
  const lines = [...new Set(r.skipped.map((s) => `${s.text} — ${s.reason}`))];
  assert.equal(lines.length, 2, lines.slice(0, 5).join('\n'));
  assert.equal(r.skipped[0].text, 'new10.example');
  assert.ok(!r.skipped.slice(1).some((s) => s.text.includes('.example')), 'остальные — без доменов');

  // Так же и при добавлении вручную: первый домен назван, остальные — одной строкой.
  const more = await x.c.addRules(['a.example', 'b.example', 'c.example'], 'proxy');
  assert.deepEqual([more.added, more.skipped.length], [0, 3]);
  assert.equal(more.skipped[0].text, 'a.example');
  assert.equal(new Set(more.skipped.map((s) => `${s.text} — ${s.reason}`)).size, 2);
});

test('№ 22: вопрос перед восстановлением говорит, что придут защита WebRTC, «Если сервер недоступен» и привязка подписок', async () => {
  const { LANGS } = await import('../extension/lib/i18n.js');
  for (const [lang, d] of Object.entries(LANGS)) {
    const text = d.messages['backup.ask.text'];
    assert.match(text, /WebRTC/, lang);
    assert.ok(text.includes(d.messages['settings.onFailure.legend']), `${lang}: ${text}`);
    assert.doesNotMatch(text, /—/, `${lang}: без длинного тире`);
  }
});

// Итог восстановления: пропущенные серверы — и нераспознанные, и те, кому не хватило свободного
// порта, поэтому «не распознано» в итоге неверно. Число пропущенных — в общем перечне, без скобок.
test('№ 22: итог восстановления с пропущенными серверами — «пропущено», без пояснения в скобках', async () => {
  const { LANGS, setLanguage, t } = await import('../extension/lib/i18n.js');
  const n = { servers: 3, skipped: 2, subs: 1, rules: 4 };
  try {
    setLanguage('ru');
    assert.equal(t('backup.restoredSkipped', n), 'Восстановлено серверов: 3, пропущено серверов: 2. Подписок: 1, правил: 4. Подписки обновятся сами.');
    setLanguage('en');
    assert.equal(t('backup.restoredSkipped', n), 'Restored servers: 3, skipped servers: 2. Subscriptions: 1, rules: 4. Subscriptions will update automatically.');
  } finally {
    setLanguage('ru');
  }
  for (const [lang, d] of Object.entries(LANGS)) {
    assert.doesNotMatch(d.messages['backup.restoredSkipped'], /[()—]/, `${lang}: без скобок и длинного тире`);
  }
});
