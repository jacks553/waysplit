// Клавиша «Авто» на корпусе (STYLE.md, «Режим Авто», «Клавиша Авто на корпусе»): справа от клавиши
// питания, переключатель, тот же путь, что строка «Авто» в выборе сервера (setAuto).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { autoKeyToast, autoKeyView } from '../extension/lib/format.js';
import { setLanguage, t } from '../extension/lib/i18n.js';
import { S1, S2, setup } from './fakes.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('клавиша «Авто»: включена, пока Авто включён; без серверов недоступна', () => {
  assert.deepEqual(autoKeyView({ autoServer: true, servers: [S1] }), { checked: true, disabled: false });
  assert.deepEqual(autoKeyView({ autoServer: false, servers: [S1] }), { checked: false, disabled: false });
  assert.deepEqual(autoKeyView({ autoServer: false, servers: [] }), { checked: false, disabled: true });
  assert.deepEqual(autoKeyView(undefined), { checked: false, disabled: true });
});

test('клавиша «Авто»: сообщения внизу по STYLE.md на двух языках', () => {
  try {
    setLanguage('ru');
    assert.equal(autoKeyToast(true, S1, t), 'Авто включён: Waysplit сам выбирает быстрый сервер');
    assert.equal(autoKeyToast(false, { name: '🇳🇱 Амстердам' }, t), 'Авто выключен: остаётся NL Амстердам', 'имя без флага, перед ним код страны (STYLE.md)');
    setLanguage('en');
    assert.equal(autoKeyToast(true, S1, t), 'Auto is on: Waysplit picks a fast server for you');
    assert.equal(autoKeyToast(false, { name: 'Amsterdam' }, t), 'Auto is off: staying on Amsterdam');
  } finally {
    setLanguage('ru');
  }
});

test('переключатель «Авто»: role=switch, название и подсказка, подпись «Авто» и «выбор сервера»; в классике его нет', () => {
  const html = read('extension/popup/popup.html');
  const key = html.match(/<button class="auto-switch"[^>]*>/)?.[0] || '';
  // Переключатель с подписью (STYLE.md, «Переключатель Авто на корпусе»): бегунок, «Авто», «выбор сервера».
  const block = html.slice(html.indexOf('id="autoKey"'), html.indexOf('</button>', html.indexOf('id="autoKey"')));
  assert.match(block, /class="auto-track"[^>]*><span class="auto-thumb">/);
  assert.match(block, /data-i18n="auto\.key\.name"/);
  assert.match(block, /data-i18n="auto\.key\.sub"/);
  assert.ok(!/auto-led/.test(block), 'лампочки у переключателя нет');
  assert.match(key, /role="switch"/);
  assert.match(key, /aria-checked="false"/);
  assert.match(key, /data-i18n-aria-label="auto\.key\.title"/);
  assert.match(key, /data-i18n-title="auto\.key\.title"/);
  // Справа от клавиши питания, в той же зоне.
  assert.ok(html.indexOf('id="autoKey"') > html.indexOf('id="power"') && html.indexOf('id="autoKey"') < html.indexOf('</div>', html.indexOf('id="autoKey"')) + 10);
  assert.ok(!read('extension/classic/popup.html').includes('autoKey'));
});

test('клавиша «Авто»: тот же путь, что выбор сервера — включает и выключает Авто, сервер остаётся', async () => {
  const x = setup({ local: { settings: { language: 'ru', themeLcd: 'dark' }, siteSetsApplied: true, enabled: false, servers: [S1, S2], currentServerId: 's_2', autoServer: false } });
  await x.c.init();
  await x.c.setAuto(true);
  assert.equal(x.store.local.autoServer, true);
  await x.c.setAuto(false);
  assert.equal(x.store.local.autoServer, false);
  assert.equal(x.store.local.currentServerId, 's_2', 'выключили Авто — сервер остался');
});

test('переключатель «Автовыбор сервера»: подпись и название на двух языках по STYLE.md; размер 40×22; колонки по 88', async () => {
  const { default: ru } = await import('../extension/lib/i18n/ru.js');
  const { default: en } = await import('../extension/lib/i18n/en.js');
  assert.equal(ru.messages['auto.key.name'], 'Автовыбор');
  assert.equal(ru.messages['auto.key.sub'], 'сервера');
  assert.equal(en.messages['auto.key.name'], 'Auto-pick');
  assert.equal(en.messages['auto.key.sub'], 'server');
  assert.equal(ru.messages['auto.key.title'], 'Автовыбор сервера: Waysplit сам выбирает быстрый сервер');
  assert.equal(en.messages['auto.key.title'], 'Auto-pick server: Waysplit picks a fast server for you');
  // Сообщения после нажатия не менялись.
  assert.equal(ru.messages['auto.key.on'], 'Авто включён: Waysplit сам выбирает быстрый сервер');
  const css = read('extension/popup/popup.css');
  assert.match(css, /\.led-box \{ width: 88px;/);
  assert.match(css, /\.auto-box \{ width: 88px;/);
  assert.match(css, /\.auto-track \{[^}]*width: 40px; height: 22px;[^}]*border: 2px solid var\(--body-muted\); border-radius: 11px;/);
  assert.match(css, /\.auto-thumb \{[^}]*background: var\(--body-text\);/);
  assert.match(css, /\.auto-name, \.auto-sub \{ font: 600 13px\/16px var\(--font-body\); color: var\(--body-text\);/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.auto-thumb \{ transition: none; \} \}/);
});
