// Обновление из магазина без переустановки (версия 1.3.1): Controller.updateAvailable и applyUpdate
// с подделкой chrome.runtime ({ version, reload }). Chrome ставит новую версию, только когда
// расширение простаивает, а соединение с компаньоном держит фон живым, пока работает VPN или правила.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UPDATE_RESTART_MS } from '../extension/lib/controller.js';
import { S1, S2, setup } from './fakes.js';

const PROXY_RULE = { id: 'r_1', domain: 'video.example.com', action: 'proxy', serverId: null, enabled: true, siteDomains: [], siteDomainsRemoved: [] };
const read = (file) => readFileSync(new URL(`../extension/${file}`, import.meta.url), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 0));

test('обновление при выключенном VPN, когда правила не работают: компаньон не нужен — перезапуск сразу', async () => {
  const { c, store, host, runtime, events } = setup({ local: { servers: [S1], currentServerId: 's_1', enabled: false } });
  await c.init();
  assert.equal(host.keepAlive, false);
  events.length = 0;
  await c.updateAvailable('1.3.2');
  assert.equal(runtime.reloads, 1, 'расширение перезапустилось');
  assert.equal(store.session.update, '1.3.2');
  assert.equal(store.local.updateRestartAt, 1000, 'метка: перезапуск ради обновления');
  assert.equal(store.local.enabled, false, 'включён ли VPN — не меняется');
  assert.equal(events.at(-1), 'reload', 'перезапуск — последним');
  // Расширение сейчас перезапустится: ничего больше не поднимается.
  await c.toggle(true);
  assert.equal(host.calls.filter((x) => x.cmd === 'apply').length, 0, 'после перезапуска ядро не поднималось');
  assert.equal(runtime.reloads, 1, 'перезапуск — один раз');
});

test('обновление при включённом VPN: без спроса не перезапускаемся, версия ждёт в storage.session', async () => {
  const { c, store, host, proxy, runtime } = setup({ local: { servers: [S1, S2], currentServerId: 's_2', enabled: true }, extras: true });
  await c.init();
  assert.ok(proxy.pac && host.keepAlive);
  await c.updateAvailable('1.3.2');
  assert.equal(runtime.reloads, 0, 'VPN не прерван');
  assert.equal(store.session.update, '1.3.2', 'окно покажет «Есть версия 1.3.2»');
  assert.ok(proxy.pac, 'прокси на месте');
  assert.equal(host.keepAlive, true, 'компаньон держится');
  // Правила при выключенном VPN тоже держат компаньон: тоже ждём.
  const rules = setup({ local: { servers: [S1], currentServerId: 's_1', enabled: false, rules: [PROXY_RULE] } });
  await rules.c.init();
  assert.equal(rules.host.keepAlive, true, 'правила «через VPN» работают при выключенном VPN');
  await rules.c.updateAvailable('1.3.2');
  assert.equal(rules.runtime.reloads, 0);
  assert.equal(rules.store.session.update, '1.3.2');
});

test('кнопка «Обновить»: ядро останавливается, хранилище не меняется, потом перезапуск; «не открывать сайт» — PAC и WebRTC остаются', async () => {
  const { c, store, host, proxy, runtime, events, alarms } = setup({ local: { servers: [S1, S2], currentServerId: 's_2', enabled: true, rules: [PROXY_RULE] }, extras: true });
  await c.init();
  await c.updateAvailable('1.3.2');
  const before = structuredClone(store.local);
  const pac = proxy.pac;
  events.length = 0;
  assert.equal(await c.applyUpdate(), true);
  // «Не открывать сайт» (по умолчанию): прокси и защиту WebRTC не снимаем (аудит № 3). PAC на
  // остановленное ядро сам не пускает сайты мимо VPN; Chrome при перезапуске снимает их сам на 3–6 мс.
  assert.deepEqual(events, ['stop', 'disconnect', 'reload']);
  assert.equal(proxy.pac, pac, 'PAC на месте: напрямую ничего не уходит, пока идёт перезапуск');
  assert.equal(host.connected, false);
  assert.equal(host.keepAlive, false, 'компаньон отпущен');
  assert.equal(alarms.on, false, 'сторож остановлен');
  assert.equal(runtime.reloads, 1);
  const { updateRestartAt, ...after } = store.local;
  assert.equal(updateRestartAt, 1000);
  assert.deepEqual(after, before, 'VPN, сервер и правила в хранилище — как были');
  // Пока расширение перезапускается, ничего не поднимается заново; второе нажатие ничего не делает.
  await c.reconcile();
  assert.equal(await c.applyUpdate(), false);
  assert.deepEqual(events, ['stop', 'disconnect', 'reload']);
  // «Открыть напрямую»: всё снимается как при выключении VPN — прокси, защита WebRTC, ядро.
  const direct = setup({ local: { servers: [S1], currentServerId: 's_1', enabled: true, settings: { onFailure: 'direct' } }, extras: true });
  await direct.c.init();
  await direct.c.updateAvailable('1.3.2');
  direct.events.length = 0;
  assert.equal(await direct.c.applyUpdate(), true);
  assert.deepEqual(direct.events, ['clear', 'rtc-off', 'stop', 'disconnect', 'reload']);
  assert.equal(direct.proxy.pac, null);
  // Без ждущего обновления кнопке делать нечего.
  const idle = setup({ local: { servers: [S1], currentServerId: 's_1', enabled: true } });
  await idle.c.init();
  assert.equal(await idle.c.applyUpdate(), false);
  assert.equal(idle.runtime.reloads, 0);
});

test('VPN выключили, а обновление ждёт: перезапуск сразу; правила ещё работают — ждём, пока не перестанут', async () => {
  const off = setup({ local: { servers: [S1], currentServerId: 's_1', enabled: true } });
  await off.c.init();
  await off.c.updateAvailable('1.3.2');
  assert.equal(off.runtime.reloads, 0);
  await off.c.toggle(false);
  assert.equal(off.runtime.reloads, 1, 'VPN выключили — компаньон не нужен');
  assert.equal(off.store.local.enabled, false);

  const rules = setup({ local: { servers: [S1], currentServerId: 's_1', enabled: true, rules: [PROXY_RULE] } });
  await rules.c.init();
  await rules.c.updateAvailable('1.3.2');
  await rules.c.toggle(false);
  assert.equal(rules.runtime.reloads, 0, 'правила «через VPN» работают при выключенном VPN — компаньон нужен');
  await rules.c.setSetting('rulesWhenOff', false);
  assert.equal(rules.runtime.reloads, 1, 'правила при выключенном VPN отключили — компаньон не нужен');
});

test('пинг при выключенном VPN держит компаньон: обновление ставится после пинга', async () => {
  let release;
  const { c, runtime } = setup({
    local: { servers: [S1], currentServerId: 's_1', enabled: false },
    host: { ping: () => new Promise((r) => { release = () => r({ results: [{ id: 's_1', ms: 400 }] }); }) },
  });
  await c.init();
  const ping = c.ping([]);
  for (let i = 0; i < 100 && !release; i++) await tick(); // пинг дошёл до компаньона
  assert.ok(release, 'пинг идёт');
  await c.updateAvailable('1.3.2');
  assert.equal(runtime.reloads, 0, 'идёт пинг — ядро нужно');
  release();
  await ping;
  for (let i = 0; i < 100 && !runtime.reloads; i++) await tick();
  assert.equal(runtime.reloads, 1, 'пинг закончился — перезапуск');
});

test('после перезапуска ради обновления VPN, правила и сервер возвращаются сами, даже при «VPN выключен» при запуске Chrome', async () => {
  // Перезапуск очистил storage.session; в storage.local — метка перезапуска.
  const local = { servers: [S1, S2], currentServerId: 's_2', enabled: true, rules: [PROXY_RULE], settings: { autoConnect: 'off' }, updateRestartAt: 1000 };
  const after = setup({ local, now: 4000 });
  await after.c.init();
  assert.equal(after.store.local.enabled, true, 'это не запуск Chrome: VPN остаётся включённым');
  assert.equal(after.store.local.currentServerId, 's_2');
  assert.equal(after.store.local.updateRestartAt, 0, 'метка снята');
  const apply = after.host.calls.find((x) => x.cmd === 'apply');
  assert.deepEqual(apply.params.need, ['s_2'], 'ядро поднято для того же сервера');
  assert.ok(after.proxy.pac.includes('video.example.com'), 'правило снова в PAC');
  assert.equal(after.host.keepAlive, true);
  assert.equal(after.runtime.reloads, 0, 'второй раз не перезапускается');

  // Настоящий запуск Chrome (метки нет или она старая): настройка «VPN выключен» действует как раньше.
  const chrome = setup({ local: { ...local, updateRestartAt: 1000 }, now: 1000 + UPDATE_RESTART_MS + 1 });
  await chrome.c.init();
  assert.equal(chrome.store.local.enabled, false);
  const plain = setup({ local: { ...local, updateRestartAt: undefined } });
  await plain.c.init();
  assert.equal(plain.store.local.enabled, false);
});

test('ждущая версия: только новее этой; переживает перезапуск фона; после перезапуска ради обновления снимается', async () => {
  const same = setup({ local: { servers: [S1], currentServerId: 's_1', enabled: false } });
  await same.c.init();
  for (const v of ['1.3.1', '1.3.0', '', undefined]) await same.c.updateAvailable(v);
  assert.equal(same.runtime.reloads, 0);
  assert.equal(same.store.session.update, undefined);

  // Фон перезапустился, пока версия ждала (VPN включён): она снова ждёт, окно её покажет.
  const woke = setup({ local: { servers: [S1], currentServerId: 's_1', enabled: true }, session: { started: true, update: '1.3.2' } });
  await woke.c.init();
  assert.equal(woke.store.session.update, '1.3.2');
  assert.equal(await woke.c.applyUpdate(), true);
  // Та же версия уже стоит (Chrome поставил её сам) — не ждёт.
  const done = setup({ local: { servers: [S1], currentServerId: 's_1', enabled: false }, session: { started: true, update: '1.3.1' } });
  await done.c.init();
  assert.equal(done.store.session.update, '');
  assert.equal(done.runtime.reloads, 0);
  // Если память сеанса после перезапуска почему-то не очистилась, обновление не перезапускает снова.
  const stale = setup({ local: { servers: [S1], currentServerId: 's_1', enabled: false, updateRestartAt: 1000 }, session: { started: true, update: '1.3.2' }, now: 2000 });
  await stale.c.init();
  assert.equal(stale.store.session.update, '');
  assert.equal(stale.runtime.reloads, 0, 'без петли перезапусков');
});

test('фон и окна: обработчик onUpdateAvailable, команда applyUpdate, строка «Вышла версия» в обоих окнах', () => {
  const bg = read('background.js');
  assert.ok(/\nchrome\.runtime\.onUpdateAvailable\.addListener\(onUpdateAvailable\);/.test(bg), 'слушатель — сразу при запуске фона');
  assert.ok(bg.includes('controller.updateAvailable(details?.version)'));
  assert.ok(bg.includes('applyUpdate: () => controller.applyUpdate()'), 'кнопка в окне — команда applyUpdate');
  assert.ok(bg.includes("reload: () => setTimeout(() => chrome.runtime.reload(), 100)"), 'перезапуск — после ответа окну');
  for (const dir of ['popup', 'classic']) {
    const html = read(`${dir}/popup.html`);
    assert.ok(/id="update"[^>]*hidden/.test(html) && html.includes('id="updateText"') && /id="updateBtn"[^>]*data-i18n="home\.update\.button"/.test(html), `${dir}: строка и кнопка в разметке`);
    assert.ok(/id="update"[\s\S]*?data-i18n="home\.update\.note"[\s\S]*?id="updateBtn"/.test(html), `${dir}: вторая строка — о паре секунд без VPN`);
    assert.ok(read(`${dir}/state.js`).includes("'update'"), `${dir}: окно читает ждущую версию из storage.session`);
    const home = read(`${dir}/home.js`);
    assert.ok(home.includes("t('home.update.text', { version: S.update })") && home.includes("send({ type: 'applyUpdate' })"), `${dir}: текст и кнопка`);
    assert.ok(home.includes("t('home.update.restarting')") && home.includes("$('updateBtn').disabled = restarting"), `${dir}: после нажатия — «Перезапускаюсь…», кнопка недоступна`);
  }
  // Новое окно — по STYLE.md, пункт 24: не беда (без «!»), рамка пунктиром, кнопка контурная.
  const html = read('popup/popup.html');
  assert.ok(/class="update-line" id="update"/.test(html) && /class="ghost" id="updateBtn"/.test(html));
  assert.ok(/\.update-line \{[^}]*border: 2px dotted var\(--ink\)/.test(read('popup/popup.css')));
  const dict = { ru: read('lib/i18n/ru.js'), en: read('lib/i18n/en.js') };
  assert.ok(dict.ru.includes("'home.update.text': 'Вышла версия {version}'") && dict.ru.includes("'home.update.note': 'VPN прервётся на пару секунд'") && dict.ru.includes("'home.update.restarting': 'Перезапускаюсь…'"));
  assert.ok(dict.en.includes("'home.update.text': 'Version {version} is available'") && dict.en.includes("'home.update.note': 'VPN pauses for a few seconds'") && dict.en.includes("'home.update.restarting': 'Restarting…'"));
});
