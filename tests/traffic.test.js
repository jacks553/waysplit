// Трафик мимо VPN и надёжность фона (аудит перед 1.4.0): что стоит в Chrome, пока VPN включается,
// выключается, обновляется, и при гонках фона. Подделки chrome.* и компаньона — tests/fakes.js;
// для проверок самого background.js — подделка chrome целиком (fakeChrome ниже).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { S1, S2, SETS, setup } from './fakes.js';
import { normalize } from '../extension/lib/storage.js';
import { routingPlan } from '../extension/lib/rules.js';
import { webrtcWarnShown } from '../extension/lib/format.js';

const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const base = { settings: { language: 'ru', themeLcd: 'dark' }, siteSetsApplied: true };

// fakeChrome — chrome.* для background.js: хранилище, прокси, WebRTC, сторож, компаньон (connectNative).
// events — общий порядок действий: pac, clear, rtc-on, rtc-off, и команды компаньону (apply, stop…).
function fakeChrome({ local = {}, session = {} } = {}) {
  const events = [];
  const listeners = {};
  const ev = (name) => ({ addListener: (fn) => (listeners[name] ??= []).push(fn) });
  const area = (data) => ({
    data,
    // Как настоящее хранилище — ответ не сразу, а следующей задачей (между ними успевают события).
    get: async (key) => {
      await wait(1);
      if (key === null || key === undefined) return structuredClone(data);
      const keys = Array.isArray(key) ? key : [key];
      return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
    },
    set: async (obj) => {
      await wait(1);
      Object.assign(data, structuredClone(obj));
    },
  });
  const ports = [];
  const answers = {
    apply: (p) => ({ hostVersion: '9.9.9', running: true, restarted: true, errors: [], servers: Object.fromEntries(p.servers.map((s) => [s.id, s.localPort])) }),
    stop: () => ({ running: false }),
    status: () => ({ running: true }),
  };
  const connectNative = () => {
    const onMessage = [];
    const onDisconnect = [];
    const port = {
      onMessage: { addListener: (fn) => onMessage.push(fn) },
      onDisconnect: { addListener: (fn) => onDisconnect.push(fn) },
      postMessage: (msg) => {
        events.push(msg.cmd);
        const f = answers[msg.cmd];
        setTimeout(() => onMessage.forEach((fn) => fn(f ? { id: msg.id, ok: true, result: f(msg) } : { id: msg.id, ok: false, error: { code: 'UNKNOWN_CMD', message: msg.cmd } })), 0);
      },
      disconnect: () => {},
      drop: () => onDisconnect.forEach((fn) => fn()), // компаньон ушёл — NativeHost забывает порт и таймеры
    };
    ports.push(port);
    return port;
  };
  const proxy = { value: null };
  const chrome = {
    runtime: {
      id: 'test', lastError: undefined, getManifest: () => ({ version: '1.4.0' }), getURL: (p) => `chrome-extension://test/${p}`,
      onStartup: ev('onStartup'), onInstalled: ev('onInstalled'), onUpdateAvailable: ev('onUpdateAvailable'), onMessage: ev('onMessage'),
      connectNative, reload: () => events.push('reload'),
    },
    storage: { local: area(structuredClone(local)), session: area(structuredClone(session)), onChanged: ev('storage.onChanged') },
    proxy: {
      settings: {
        set: async ({ value }) => { events.push('pac'); proxy.value = value; },
        clear: async () => { events.push('clear'); proxy.value = null; },
        get: async () => ({ levelOfControl: 'controlled_by_this_extension', value: proxy.value }),
        onChange: ev('proxy.onChange'),
      },
      onProxyError: ev('onProxyError'),
    },
    privacy: { network: { webRTCIPHandlingPolicy: {
      get: async () => ({ levelOfControl: 'controllable_by_this_extension' }),
      set: async () => { events.push('rtc-on'); },
      clear: async () => { events.push('rtc-off'); },
    } } },
    action: { setPopup: async () => {}, setIcon: async () => {}, setTitle: async () => {} },
    alarms: { create: async () => {}, clear: async () => {}, get: async () => ({}), onAlarm: ev('onAlarm') },
    tabs: { onRemoved: ev('tabs.onRemoved'), create: async () => {}, get: async () => ({}) },
    permissions: { onAdded: ev('permissions.onAdded') },
  };
  const fire = (name, ...args) => (listeners[name] || []).map((fn) => fn(...args));
  // settled — фон закончил: состояние для окон записано, и 100 мс ничего не происходит. Следующий
  // тест подменит chrome, а background.js берёт его при каждом вызове: прежний фон должен затихнуть.
  const settled = async () => {
    for (let i = 0, n = -1, since = Date.now(); i < 1000; i++) {
      await wait(10);
      if (events.length !== n) [n, since] = [events.length, Date.now()];
      else if (chrome.storage.session.data.status && Date.now() - since > 100) return;
    }
  };
  return { chrome, events, fire, ports, proxy, settled };
}

let loads = 0;
// loadBackground — запустить background.js как при пробуждении фона: верхний уровень (init) и сразу
// событие, которое разбудило фон. Свой экземпляр модуля на каждый запуск (?n=).
async function loadBackground(fake) {
  globalThis.chrome = fake.chrome;
  globalThis.fetch = async () => ({ json: async () => SETS }); // lib/domain-sets.json расширения
  await import(`../extension/background.js?n=${++loads}`);
}

// Фон засыпает и просыпается по событиям. Проснулся от сторожа или смены прокси в новом сеансе Chrome:
// сначала init (он выключает VPN при «При запуске Chrome: VPN выключен»), потом reconcile. Иначе VPN
// успевал включиться — PAC и ядро — и тут же выключиться.
for (const [what, wake] of [
  ['сторож', (f) => f.fire('onAlarm', { name: 'watchdog' })],
  ['смена прокси', (f) => f.fire('proxy.onChange', {})],
]) {
  test(`№ 16: старт Chrome с «VPN выключен», фон разбудил ${what}: init раньше reconcile, VPN не включался`, async () => {
    const fake = fakeChrome({ local: { ...base, settings: { ...base.settings, autoConnect: 'off' }, enabled: true, servers: [S1], currentServerId: 's_1', autoServer: false } });
    await loadBackground(fake);
    wake(fake);
    await fake.settled();
    fake.ports.forEach((p) => p.drop());
    assert.equal(fake.chrome.storage.local.data.enabled, false, 'VPN выключен при запуске Chrome');
    assert.deepEqual(fake.events.filter((e) => e === 'pac' || e === 'apply'), [], `ни PAC, ни ядра: ${fake.events.join(',')}`);
    assert.equal(fake.proxy.value, null);
  });
}

// Новая установка: язык, тема нового окна и Авто — одной записью. Фон могут остановить между
// записями, и тогда новая установка осталась бы без Авто (он у неё включён).
test('сомнение аудита: новая установка — autoServer той же записью, что язык и тема', async () => {
  const x = setup({ chromeLang: 'en' });
  const patches = [];
  const set = x.store.set;
  x.store.set = async (patch) => { patches.push(structuredClone(patch)); return set(patch); };
  await x.c.init();
  const first = patches.find((p) => 'autoServer' in p || p.settings?.language !== undefined || p.settings?.themeLcd !== undefined);
  assert.ok(first, 'что-то записано');
  assert.deepEqual([first.autoServer, first.settings?.language, first.settings?.themeLcd], [true, 'auto', 'dark'], `одной записью: ${JSON.stringify(patches)}`);
  assert.equal(x.store.local.autoServer, true);
  // У тех, кто обновился: язык — русский, Авто выключен; что уже есть — не трогается.
  const y = setup({ local: { enabled: false, servers: [S1], currentServerId: 's_1', settings: { themeLcd: 'light' } } });
  await y.c.init();
  assert.deepEqual([y.store.local.autoServer, y.store.local.settings.language, y.store.local.settings.themeLcd], [false, 'ru', 'light']);
});

// Авто меряет серверы, а VPN выключили: замер держит ядро (pinging), и после замера ядро должно
// остановиться сразу, а не через минуту по сторожу. Серверы — sing-box: Xray держать не нужно.
test('№ 24: VPN выключили во время замера Авто — после замера ядро останавливается сразу', async () => {
  let hold;
  const gate = new Promise((r) => { hold = r; });
  let gated = false;
  const ping = async (p) => {
    if (gated) await gate;
    return { results: p.serverIds.map((id) => ({ id, ms: 100 })) };
  };
  const x = setup({ extras: true, local: { ...base, enabled: true, servers: [S1, S2], currentServerId: 's_1', autoServer: true }, host: { ping } });
  await x.c.init();
  await x.c.auto.queue;
  await wait();
  gated = true;
  x.clock.t = 5_000_000;
  x.c.auto.signal(); // внеочередная проверка: замер висит
  await wait();
  await wait();
  assert.ok(x.c.pinging > 0, 'замер идёт');
  await x.c.toggle(false);
  x.events.length = 0;
  hold();
  for (let i = 0; i < 20 && !x.events.includes('stop'); i++) await wait();
  assert.equal(x.c.pinging, 0, 'замер закончился');
  assert.ok(x.events.includes('stop'), `ядро остановлено: ${x.events.join(',')}`);
  assert.equal(x.c.wanted, false);
  assert.equal(x.host.keepAlive, false, 'компаньон отпущен');
  assert.equal(x.alarms.on, false, 'сторож не нужен');
});

// Ошибки прокси идут потоком — по одной на каждый запрос сайта. Каждая писала состояние в
// storage.session и ставила свой таймер значка: 1000 ошибок — 1000 записей и 1000 таймеров.
test('№ 23: 1000 ошибок прокси за секунду — несколько записей в storage.session и один таймер значка', async () => {
  let started = false; // как настоящий компаньон: тот же список — ядро не перезапускается
  const apply = (p) => {
    const restarted = !started;
    started = true;
    return { hostVersion: '9.9.9', running: true, restarted, servers: Object.fromEntries(p.servers.map((s) => [s.id, s.localPort])), errors: [] };
  };
  const x = setup({ extras: true, local: { ...base, enabled: true, servers: [S1], currentServerId: 's_1', autoServer: false }, host: { apply } });
  await x.c.init();
  let writes = 0;
  const setSession = x.store.setSession;
  x.store.setSession = async (o) => {
    if (o.status) writes++;
    return setSession(o);
  };
  const before = x.timers.list.length;
  x.clock.t += 10000; // ядро поднялось давно: ошибка — настоящая, значок красный
  for (let i = 0; i < 1000; i++) {
    x.clock.t += 1;
    x.c.proxyError({ error: 'net::ERR_SOCKS_CONNECTION_FAILED', fatal: true });
  }
  await x.c.running;
  await wait();
  assert.ok(writes <= 3, `записей status: ${writes}`);
  assert.equal(x.timers.list.length - before, 1, 'таймер значка — один');
  assert.equal(x.ui.icons.at(-1).state, 'error', 'значок красный');
  assert.equal(x.c.st.proxyError.at, x.clock.t, 'в памяти — последняя ошибка');
  // Через 15 с после последней ошибки значок снова обычный; новых ошибок не было — таймер не нужен.
  x.clock.t += 15500;
  await x.timers.fire('timeout');
  assert.equal(x.ui.icons.at(-1).state, 'on');
  assert.equal(x.timers.list.length - before, 0);
  // Ошибки после срабатывания: таймер переставляется на последнюю из них.
  x.c.proxyError({ error: 'net::ERR_SOCKS_CONNECTION_FAILED', fatal: true });
  x.clock.t += 10000;
  x.c.proxyError({ error: 'net::ERR_SOCKS_CONNECTION_FAILED', fatal: true });
  x.clock.t += 6000;
  await x.timers.fire('timeout');
  assert.equal(x.ui.icons.at(-1).state, 'error', 'последняя ошибка 6 с назад — ещё красный');
  x.clock.t += 10000;
  await x.timers.fire('timeout');
  assert.equal(x.ui.icons.at(-1).state, 'on');
});

// VPN выключили, пока шаг reconcile ждёт ответа компаньона на apply (до 60 с): прокси должен
// смениться сразу, а не после ответа — иначе сайты всё это время идут через VPN или не открываются.
const DEFAULT_RE = /var DEFAULT = "([^"]*)";/;
for (const [what, rules, expect] of [
  ['правил нет — PAC снят', [], (pac) => assert.equal(pac, null)],
  ['правило «через VPN» — PAC только с правилами', [{ id: 'r_1', domain: 'video.example.com', action: 'proxy', serverId: null, enabled: true }], (pac) => {
    assert.equal(DEFAULT_RE.exec(pac)?.[1], 'DIRECT');
    assert.match(pac, /"video\.example\.com":"SOCKS5 127\.0\.0\.1:27101"/);
  }],
]) {
  test(`№ 15: выключение VPN, пока apply ждёт компаньона: ${what} сразу`, async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const x = setup({ local: { ...base, enabled: false, servers: [S1], currentServerId: 's_1', autoServer: false, rules: [] },
      host: { apply: async (p) => {
        await gate;
        return { hostVersion: '9.9.9', running: true, restarted: true, errors: [], servers: Object.fromEntries(p.servers.map((s) => [s.id, s.localPort])) };
      } } });
    await x.c.init();
    x.store.local.rules = rules;
    const on = x.c.toggle(true);
    for (let i = 0; i < 20 && !x.host.calls.some((c) => c.cmd === 'apply'); i++) await wait();
    assert.equal(DEFAULT_RE.exec(x.proxy.pac)?.[1], 'SOCKS5 127.0.0.1:27101', 'VPN включается: PAC стоит, apply ждёт');
    const off = x.c.toggle(false);
    for (let i = 0; i < 5; i++) await wait();
    expect(x.proxy.pac);
    release();
    await Promise.all([on, off]);
    expect(x.proxy.pac);
    assert.equal(x.store.local.enabled, false);
  });
}

// Защита WebRTC в режиме «только правила» — по вложенной настройке webrtcRules («И когда работают
// только правила»), изначально выключенной: политика WebRTC одна на весь Chrome, и звонки на сайтах
// без VPN с ней работают хуже. Включили — сайт из правила «через VPN» не узнает настоящий IP. Нет
// правил «через VPN» в работе — защита снята; общая настройка защиты выключена — не ставится.
test('№ 6: защита WebRTC при выключенном VPN — только по настройке «И когда работают только правила»', async () => {
  const rule = { id: 'r_1', domain: 'example.com', action: 'proxy', serverId: null, enabled: true };
  const x = setup({ extras: true, local: { ...base, enabled: false, servers: [S1], currentServerId: 's_1', autoServer: false, rules: [rule] } });
  await x.c.init();
  assert.equal(x.store.session.status.state, 'rules');
  assert.equal(x.store.session.status.webrtc, 'off', 'изначально в режиме «только правила» защиты нет');
  await x.c.setSetting('webrtcRules', true);
  assert.equal(x.store.session.status.webrtc, 'on', `только правила, настройка включена: ${x.events.join(',')}`);
  assert.match(x.proxy.pac, /"example\.com":"SOCKS5 127\.0\.0\.1:27101"/);
  // Правило «без VPN» при выключенном VPN ничего не меняет: защиты нет.
  await x.c.updateRule('r_1', { action: 'direct' });
  assert.equal(x.store.session.status.state, 'off');
  assert.equal(x.store.session.status.webrtc, 'off');
  await x.c.updateRule('r_1', { action: 'proxy' });
  assert.equal(x.store.session.status.webrtc, 'on');
  // Правила при выключенном VPN отключили — защита снята.
  await x.c.setSetting('rulesWhenOff', false);
  assert.equal(x.store.session.status.webrtc, 'off');
  await x.c.setSetting('rulesWhenOff', true);
  assert.equal(x.store.session.status.webrtc, 'on');
  // Настройка защиты выключена — не ставится.
  await x.c.setSetting('webrtcProtection', false);
  assert.equal(x.store.session.status.webrtc, 'off');
});

// Предупреждение «Защита WebRTC не включилась» на Главной: фон хотел поставить защиту (VPN включён,
// работают правила «через VPN» или VPN включён без сервера), а ею управляет другое расширение или
// политика. Раньше окно смотрело только на «VPN включён» и молчало в режиме «только правила».
test('№ 6: предупреждение о WebRTC — всегда, когда фон хотел поставить защиту, а она не встала', async () => {
  const rule = { id: 'r_1', domain: 'example.com', action: 'proxy', serverId: null, enabled: true };
  const x = setup({ extras: true, rtc: 'other', local: { ...base, enabled: false, servers: [S1], currentServerId: 's_1', autoServer: false, rules: [rule] } });
  await x.c.init();
  const st = () => x.store.session.status;
  assert.equal(st().state, 'rules');
  assert.equal(st().webrtcWant, false, 'только правила, вложенная настройка выключена: защита не нужна');
  assert.equal(webrtcWarnShown(st()), false);
  await x.c.setSetting('webrtcRules', true);
  assert.equal(st().webrtcWant, true, 'только правила «через VPN», настройка включена: защита нужна');
  assert.equal(webrtcWarnShown(st()), true, 'только правила: предупреждение видно');
  // Правило «без VPN» при выключенном VPN: защита не нужна — и предупреждения нет.
  await x.c.updateRule('r_1', { action: 'direct' });
  assert.equal(st().webrtcWant, false);
  assert.equal(webrtcWarnShown(st()), false);
  await x.c.updateRule('r_1', { action: 'proxy' });
  assert.equal(webrtcWarnShown(st()), true);
  // Настройка защиты выключена — предупреждать не о чем.
  await x.c.setSetting('webrtcProtection', false);
  assert.equal(webrtcWarnShown(st()), false);

  // VPN включён, а сервера нет (blocked): защита остаётся, запрет политикой — предупреждение.
  const y = setup({ extras: true, rtc: 'blocked', local: { ...base, enabled: true, servers: [], currentServerId: null, autoServer: false } });
  await y.c.init();
  assert.equal(y.store.session.status.state, 'no_server');
  assert.equal(webrtcWarnShown(y.store.session.status), true, 'VPN включён без сервера');
  // VPN включён — как и раньше.
  const z = setup({ extras: true, rtc: 'other', local: { ...base, enabled: true, servers: [S1], currentServerId: 's_1', autoServer: false } });
  await z.c.init();
  assert.equal(webrtcWarnShown(z.store.session.status), true, 'VPN включён');
  await z.c.toggle(false);
  assert.equal(webrtcWarnShown(z.store.session.status), false, 'VPN выключен, правил нет');
  // Защита встала — предупреждения нет; состояния ещё нет — тоже.
  assert.equal(webrtcWarnShown({ webrtcWant: true, webrtc: 'on' }), false);
  assert.equal(webrtcWarnShown(undefined), false);
});

// Прокси Chrome задан политикой компьютера (levelOfControl not_controllable): PAC не действует, хотя
// Chrome ставит его без ошибки. Это конфликт, как с другим расширением, но со своим текстом.
test('№ 17: прокси задан политикой компьютера — конфликт со своим текстом: значок, журнал, Главная', async () => {
  const x = setup({ extras: true, control: 'not_controllable', local: { ...base, enabled: true, servers: [S1], currentServerId: 's_1', autoServer: false } });
  await x.c.init();
  await wait();
  const st = x.store.session.status;
  assert.equal(st.conflict, true, 'конфликт');
  assert.equal(st.control, 'not_controllable');
  assert.deepEqual(x.ui.icons.at(-1), { state: 'error', title: 'Waysplit: прокси Chrome задан политикой компьютера' });
  assert.deepEqual(x.store.session.events.map((e) => e.text), ['Прокси Chrome задан политикой компьютера']);
  // Другое расширение — по-прежнему свой текст.
  x.proxy.level = 'controlled_by_other_extensions';
  await x.c.reconcile();
  assert.equal(x.ui.icons.at(-1).title, 'Waysplit — прокси Chrome управляет другое расширение');
  // Главная: у политики своя рамка, у другого расширения — своя.
  const { readFileSync } = await import('node:fs');
  const read = (f) => readFileSync(new URL(`../extension/${f}`, import.meta.url), 'utf8');
  const html = read('popup/popup.html');
  assert.match(html, /class="lcd-alert" id="policy" role="alert" hidden>\s*<strong data-i18n="home\.policy\.title"><\/strong>\s*<span data-i18n="home\.policy\.text"><\/span>/);
  const home = read('popup/home.js');
  assert.ok(home.includes("$('policy').hidden = !(st?.conflict && policy)") && home.includes("$('conflict').hidden = !st?.conflict || policy"), 'Главная выбирает рамку по st.control');
});

// № 2, часть 1. Подписка ответила пустым списком без ошибки (сбой панели, кончилась оплата). Раньше
// обновление по расписанию удаляло все её серверы, VPN оставался без сервера. Теперь это ошибка:
// серверы остаются, у подписки видна причина, в журнале запись, команда завершается ошибкой.
const SUB = { id: 'u_1', name: 'sub', url: 'https://sub.example/x', intervalHours: 12, updatedAt: 1 };
const fromSub = (s) => ({ ...s, subscriptionId: 'u_1' });
for (const [what, run] of [
  ['обновление по расписанию', (c) => c.updateDueSubscriptions()],
  ['кнопка «Обновить»', (c) => c.updateSubscription('u_1')],
  ['адрес подписки добавили ещё раз', (c) => c.addSubscription(SUB.url)],
]) {
  test(`№ 2: подписка прислала 0 серверов, а раньше были (${what}) — серверы остаются, у подписки причина`, async () => {
    const x = setup({ extras: true, now: 100 * 3600e3, local: { ...base, settings: { ...base.settings, onFailure: 'block' }, enabled: true, autoServer: false,
      servers: [fromSub(S1), fromSub(S2)], currentServerId: 's_1', subscriptions: [SUB] }, host: { fetch_subscription: () => ({ servers: [], errors: [] }) } });
    await x.c.init();
    const pac = x.proxy.pac;
    let error = null;
    await Promise.resolve(run(x.c)).catch((e) => { error = e; });
    await wait();
    assert.deepEqual(x.store.local.servers.map((s) => s.id), ['s_1', 's_2'], 'серверы на месте');
    assert.equal(x.store.local.currentServerId, 's_1');
    assert.equal(x.proxy.pac, pac, 'PAC прежний: VPN работает через тот же сервер');
    const sub = x.store.local.subscriptions[0];
    assert.equal(sub.lastError, 'Пришёл пустой список серверов. Прежние серверы остались');
    assert.equal(sub.lastTryAt, x.clock.t, 'следующая попытка по расписанию — через час');
    assert.equal(sub.updatedAt, 1, 'подписка не считается обновлённой');
    assert.ok(x.store.session.events.some((e) => e.level === 'error' && e.text === 'Подписка «sub» не обновилась: Пришёл пустой список серверов. Прежние серверы остались'));
    if (what !== 'обновление по расписанию') assert.equal(error?.code, 'SUB_EMPTY');
    if (what !== 'обновление по расписанию') assert.equal(error?.message, 'Пришёл пустой список серверов. Прежние серверы остались');
  });
}

// Пустой список, но со строками, которые не стали серверами (провайдер перевёл все серверы на
// протокол, которого нет): в причине — почему не подошла первая строка, а не «пустой список».
test('№ 2: подписка прислала только нераспознанные строки, а серверы были — причина первой строки, серверы остаются', async () => {
  const x = setup({ extras: true, now: 100 * 3600e3, local: { ...base, enabled: true, autoServer: false,
    servers: [fromSub(S1), fromSub(S2)], currentServerId: 's_1', subscriptions: [SUB] },
  host: { fetch_subscription: () => ({ servers: [], errors: [{ line: 1, text: 'tuic://…', reason: 'ссылка не распознана', msg: 'link_unknown' }] }) } });
  await x.c.init();
  const error = await x.c.updateSubscription('u_1').then(() => null, (e) => e);
  assert.deepEqual(x.store.local.servers.map((s) => s.id), ['s_1', 's_2'], 'серверы на месте');
  assert.equal(error?.code, 'SUB_NO_FIT');
  assert.equal(error?.message, 'Ни один сервер подписки не подошёл: ссылка не распознана. Прежние серверы остались');
  assert.equal(x.store.local.subscriptions[0].lastError, error?.message);
});

test('№ 2: новая подписка без серверов — не ошибка, как раньше; серверов не было — нечего терять', async () => {
  const x = setup({ local: { ...base, enabled: false, servers: [S1], currentServerId: 's_1', autoServer: false }, host: { fetch_subscription: () => ({ servers: [], errors: [] }) } });
  await x.c.init();
  const res = await x.c.addSubscription('https://sub.example/new');
  assert.equal(res.added, 0);
  assert.equal(x.store.local.subscriptions.length, 1);
  assert.equal(x.store.local.subscriptions[0].lastError, null);
});

// № 2, часть 2. VPN включён, а текущего сервера нет (удалили последний, подписка опустела) и стоит
// «Не открывать сайт»: PAC не снимается, а блокирует — всё, что не попало в правила, идёт на порт, где
// ядра заведомо нет (сразу за диапазоном портов серверов). Правила работают как обычно.
const BLOCK = 'SOCKS5 127.0.0.1:27300';
test('№ 2: routingPlan — VPN включён, сервера нет, «не открывать сайт»: PAC блокирует, правила работают', () => {
  const rules = [
    { id: 'r_1', domain: 'direct.test', action: 'direct', serverId: null, enabled: true },
    { id: 'r_2', domain: 'own.test', action: 'proxy', serverId: 's_2', enabled: true },
    { id: 'r_3', domain: 'current.test', action: 'proxy', serverId: null, enabled: true },
  ];
  // Серверов нет совсем: ядро не нужно.
  let plan = routingPlan(normalize({ enabled: true, servers: [], currentServerId: null, rules: rules.slice(0, 1) }));
  assert.deepEqual([plan.pac?.defaultProxy, plan.pac?.rules, plan.needCore, plan.vpnOn, plan.rulesOnly, plan.blocked], [BLOCK, { 'direct.test': 'DIRECT' }, false, false, false, true]);
  // Текущего нет, а у правила свой сервер: правило — через него, ядро нужно только для него.
  plan = routingPlan(normalize({ enabled: true, servers: [S2], currentServerId: null, rules, settings: { rulesWhenOff: false } }));
  assert.equal(plan.pac.defaultProxy, BLOCK);
  assert.deepEqual(plan.pac.rules, { 'direct.test': 'DIRECT', 'own.test': 'SOCKS5 127.0.0.1:27102' }, 'правило без своего сервера — как всё остальное: не откроется');
  assert.deepEqual([plan.needCore, plan.need], [true, ['s_2']]);
  // Порт за диапазоном выходит за 65535 — порт перед диапазоном.
  plan = routingPlan(normalize({ enabled: true, servers: [], currentServerId: null, settings: { portRangeStart: 65400 } }));
  assert.equal(plan.pac.defaultProxy, 'SOCKS5 127.0.0.1:65399');
  // «Открыть напрямую» и выключенный VPN — как раньше: прокси не нужен.
  assert.equal(routingPlan(normalize({ enabled: true, servers: [], currentServerId: null, settings: { onFailure: 'direct' } })).pac, null);
  assert.equal(routingPlan(normalize({ enabled: false, servers: [], currentServerId: null })).pac, null);
});

test('№ 2: удалили последний сервер при включённом VPN — PAC блокирует, ядро остановлено, «нет сервера»', async () => {
  const x = setup({ extras: true, local: { ...base, enabled: true, servers: [S1], currentServerId: 's_1', autoServer: false } });
  await x.c.init();
  x.events.length = 0;
  await x.c.remove('s_1');
  assert.equal(DEFAULT_RE.exec(x.proxy.pac)?.[1], BLOCK, `сайты не открываются: ${x.events.join(',')}`);
  assert.ok(!x.events.includes('clear'), 'PAC не снимался ни на миг');
  assert.ok(x.events.includes('stop'), 'ядро не нужно');
  assert.equal(x.store.session.status.state, 'no_server');
  assert.equal(x.store.session.status.webrtc, 'on', 'VPN включён — защита WebRTC остаётся');
  assert.equal(x.host.keepAlive, false);
  // Сервер добавили — VPN работает через него; выключили VPN — PAC снят.
  x.store.local.servers = [S2];
  x.store.local.currentServerId = 's_2';
  await x.c.reconcile();
  assert.equal(DEFAULT_RE.exec(x.proxy.pac)?.[1], 'SOCKS5 127.0.0.1:27102');
  x.store.local.servers = [];
  x.store.local.currentServerId = null;
  await x.c.reconcile();
  await x.c.toggle(false);
  assert.equal(x.proxy.pac, null);
  assert.equal(x.store.session.status.state, 'off');
  // «Открыть напрямую»: как раньше — PAC снят.
  const y = setup({ local: { ...base, settings: { ...base.settings, onFailure: 'direct' }, enabled: true, servers: [S1], currentServerId: 's_1', autoServer: false } });
  await y.c.init();
  await y.c.remove('s_1');
  assert.equal(y.proxy.pac, null);
  assert.equal(y.store.session.status.state, 'no_server');
});

test('№ 2: старт Chrome — VPN был включён, серверов нет: PAC блокирует сразу', async () => {
  const x = setup({ local: { ...base, enabled: true, servers: [], currentServerId: null, autoServer: true } });
  await x.c.init();
  assert.equal(DEFAULT_RE.exec(x.proxy.pac)?.[1], BLOCK);
  assert.deepEqual(x.events, ['pac'], 'ядро не поднималось');
  assert.equal(x.store.session.status.state, 'no_server');
});

test('№ 2: Авто включён, удалили последний сервер — Авто стоит, PAC блокирует; добавили сервер — VPN через него', async () => {
  const ping = (p) => ({ results: p.serverIds.map((id) => ({ id, ms: 100 })) });
  const parse_links = () => ({ servers: [{ name: 'DE', link: S2.link, protocol: 'vless', address: 'de.example.com', port: 443, key: 'k2' }], errors: [], subscriptions: [] });
  const x = setup({ extras: true, local: { ...base, enabled: true, servers: [S1], currentServerId: 's_1', autoServer: true }, host: { ping, parse_links } });
  await x.c.init();
  await x.c.auto.queue;
  await wait();
  assert.equal(x.c.auto.running, true);
  await x.c.remove('s_1');
  await wait();
  assert.equal(x.c.auto.running, false, 'Авто нечего выбирать');
  assert.equal(DEFAULT_RE.exec(x.proxy.pac)?.[1], BLOCK);
  assert.equal(x.store.session.status.state, 'no_server');
  await x.c.addLinks(S2.link);
  await x.c.auto.queue;
  await wait();
  const cur = x.store.local.servers.find((s) => s.id === x.store.local.currentServerId);
  assert.equal(cur?.name, 'DE', 'новый сервер стал текущим');
  assert.equal(DEFAULT_RE.exec(x.proxy.pac)?.[1], `SOCKS5 127.0.0.1:${cur.localPort}`);
  assert.equal(x.store.session.status.state, 'on');
});

// Тексты помощи и окна должны говорить то, что делает код (проверка после аудита).
// № 3: при «Не открывать сайт» PAC на время перезапуска ради обновления остаётся, сайты не открываются,
// а не идут без VPN. № 6: защита WebRTC — одна настройка на весь Chrome: при правилах «через VPN» она
// действует и на сайты без VPN, звонки там не идут через VPN.
test('проверка № 3, 6: помощь и подпись настройки WebRTC — как в коде', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const update = (f) => read(f).split('<h2 id="update">')[1].split('<h2')[0];
  assert.ok(!update('docs/ru/help.html').includes('сайты идут без VPN, потом'), 'ru: при «Не открывать сайт» сайты не идут без VPN');
  assert.ok(update('docs/ru/help.html').includes('Если в настройках стоит "Не открывать сайт", пару секунд сайты не открываются. Если стоит "Открыть без VPN", это время они идут без VPN.'));
  // Окно в несколько миллисекунд при перезапуске держит сам Chrome (опыт в Chrome 158), и об этом сказано честно.
  assert.ok(update('docs/ru/help.html').includes('Chrome на несколько миллисекунд снимает настройку прокси. Запрос, попавший в этот миг, может уйти без VPN.'));
  assert.ok(update('docs/ru/help.html').includes('новая версия поставится сама при следующем запуске Chrome.'));
  assert.ok(update('docs/en/help.html').includes('Chrome drops the proxy setting for a few milliseconds. A request made at that moment may go without the VPN.'));
  assert.ok(update('docs/en/help.html').includes('the new version installs itself the next time Chrome starts.'));
  assert.ok(!update('docs/en/help.html').includes('sites go without the VPN, then'), 'en: то же');
  assert.ok(update('docs/en/help.html').includes(`If the settings say "Don't open the site", sites do not open for a few seconds. If they say "Open without VPN", sites go without the VPN during that time.`));
  const { default: ru } = await import('../extension/lib/i18n/ru.js');
  const { default: en } = await import('../extension/lib/i18n/en.js');
  // № 6 после решения автора: общая подпись — как в 1.3.0 (защита пока VPN включён), про правила и
  // звонки — у вложенной галочки.
  assert.match(ru.messages['settings.webrtc.note'], /^Пока VPN включён, сайты не узнают настоящий IP через WebRTC/);
  assert.match(en.messages['settings.webrtc.note'], /^While the VPN is on, sites cannot learn your real IP through WebRTC/);
  assert.equal(ru.messages['settings.webrtcRules'], 'И когда работают только правила');
  assert.equal(en.messages['settings.webrtcRules'], 'Also when only rules work');
  assert.match(ru.messages['settings.webrtcRules.note'], /Звонки на остальных сайтах могут работать\sхуже/);
  assert.match(en.messages['settings.webrtcRules.note'], /Calls on other sites may work worse/);
  assert.ok(read('docs/ru/usage.html').includes('защиту включает галочка "И когда работают только правила" под "Защитой WebRTC". Изначально она выключена'));
  assert.ok(read('docs/en/usage.html').includes('the "Also when only rules work" checkbox under "WebRTC leak protection" turns the protection on. It is off at first'));
});

// № 6: вложенная настройка входит в резервную копию; в копиях без неё она выключена.
test('№ 6: «И когда работают только правила» — в резервной копии; в старой копии выключена', async () => {
  const x = setup({ extras: true, host: { parse_links: async () => ({ servers: [], errors: [] }) }, local: { ...base, enabled: false, servers: [], currentServerId: null, autoServer: false } });
  await x.c.init();
  assert.equal(normalize(x.store.local).settings.webrtcRules, false, 'изначально выключена');
  await x.c.setSetting('webrtcRules', true);
  const copy = await x.c.exportBackup();
  assert.equal(copy.settings.webrtcRules, true, 'в копии есть');
  await x.c.setSetting('webrtcRules', false);
  await x.c.importBackup(copy);
  assert.equal(x.store.local.settings.webrtcRules, true, 'из копии вернулась');
  const old = { ...copy, settings: { ...copy.settings } };
  delete old.settings.webrtcRules;
  await x.c.importBackup(old);
  assert.equal(x.store.local.settings.webrtcRules, false, 'копия без настройки: выключена');
  await assert.rejects(x.c.setSetting('webrtcRules', 'yes'));
});

// № 2 после решения автора: VPN включён, сервера нет, «Не открывать сайт» — значок красный, как при
// ошибке, с подсказкой «сайты не открываются»; окну — признак blocked. При «Открыть без VPN» — как было.
test('№ 2: VPN включён без сервера при «Не открывать сайт» — значок красный, status.blocked', async () => {
  const x = setup({ extras: true, local: { ...base, enabled: true, servers: [], currentServerId: null, autoServer: false } });
  await x.c.init();
  assert.equal(x.store.session.status.state, 'no_server');
  assert.equal(x.store.session.status.blocked, true);
  assert.deepEqual(x.ui.icons.at(-1), { state: 'error', title: 'Waysplit: нет сервера, сайты не открываются' });
  await x.c.setSetting('onFailure', 'direct');
  assert.equal(x.store.session.status.blocked, false);
  // «Открыть без VPN» (STYLE.md): тоже ошибка — значок красный, сайты открываются без VPN.
  assert.deepEqual(x.ui.icons.at(-1), { state: 'error', title: 'Waysplit: нет сервера, сайты открываются без VPN' });
});

// STYLE.md, «Состояния Главной»: VPN включён, а сервера нет — «Этот сайт» показывает путь, как при
// включённом VPN (новое окно). Классическое окно зовёт routeFor без параметра — как раньше.
test('№ 2: «Этот сайт» без сервера при включённом VPN — путь через VPN; классика как раньше', async () => {
  const { routeFor } = await import('../extension/lib/rules.js');
  const proxyRule = { id: 'r_1', domain: 'video.example.com', action: 'proxy', serverId: null, enabled: true, siteDomains: [], siteDomainsRemoved: [] };
  const directRule = { id: 'r_2', domain: 'bank.example.net', action: 'direct', serverId: null, enabled: true, siteDomains: [], siteDomainsRemoved: [] };
  const st = { ...normalize({ ...base, enabled: true, servers: [S1], currentServerId: null, rules: [proxyRule, directRule] }) };
  assert.deepEqual(routeFor(st, 'shop.example.org', [], { noServerAsVpn: true }), { kind: 'vpn', server: null, rule: null });
  const viaRule = routeFor(st, 'video.example.com', [], { noServerAsVpn: true });
  assert.equal(viaRule.kind, 'vpn');
  assert.equal(viaRule.rule.id, 'r_1');
  assert.equal(routeFor(st, 'bank.example.net', [], { noServerAsVpn: true }).kind, 'direct');
  assert.equal(routeFor(st, 'shop.example.org').kind, 'direct', 'классика: как раньше');
  // VPN выключен — параметр ничего не меняет.
  assert.equal(routeFor({ ...st, enabled: false }, 'shop.example.org', [], { noServerAsVpn: true }).kind, 'direct');
});

// № 5 и № 4 решения автора: при запрете политикой компьютера окна пишут про политику, а не про
// «другое расширение» (и классика, вид которой не меняется).
test('политика компьютера: окна берут свои тексты, а не «другое расширение»', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  for (const f of ['extension/popup/home.js', 'extension/classic/home.js']) {
    assert.match(read(f), /st\?\.webrtc === 'blocked' \? 'home\.webrtc\.policy' : 'home\.webrtc\.text'/, f);
  }
  assert.match(read('extension/classic/home.js'), /policy \? 'home\.policy\.title' : 'home\.conflict\.title'/);
  const { default: ru } = await import('../extension/lib/i18n/ru.js');
  assert.match(ru.messages['home.webrtc.policy'], /политика компьютера/);
  assert.doesNotMatch(ru.messages['home.webrtc.policy'], /другое расширение/);
});

// STYLE.md: VPN включён, а сервера нет — ошибка «Нет сервера» и при «Открыть без VPN», даже когда
// работает правило «через VPN» со своим сервером (раньше окно показывало «VPN выключен, работают правила»).
test('№ 2: VPN включён без сервера при «Открыть без VPN» и правиле со своим сервером — «Нет сервера», не «правила»', async () => {
  const rule = { id: 'r_1', domain: 'example.com', action: 'proxy', serverId: 's_1', enabled: true };
  const x = setup({ extras: true, local: { ...base, settings: { ...base.settings, onFailure: 'direct' }, enabled: true, servers: [S1], currentServerId: null, autoServer: false, rules: [rule] } });
  await x.c.init();
  assert.equal(x.store.session.status.state, 'no_server');
  assert.equal(x.store.session.status.blocked, false);
  assert.match(x.proxy.pac, /"example\.com":"SOCKS5 127\.0\.0\.1:27101; DIRECT"/, 'правило со своим сервером работает');
  assert.deepEqual(x.ui.icons.at(-1), { state: 'error', title: 'Waysplit: нет сервера, сайты открываются без VPN' });
});
