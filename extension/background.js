// Фоновая часть расширения (service worker). Засыпает, поэтому всё состояние — в chrome.storage,
// а реальность (PAC, ядро, WebRTC, значок) приводит в порядок Controller.reconcile() при каждом
// пробуждении.

import { NativeHost } from './lib/native.js';
import { Controller } from './lib/controller.js';
import { TabDomains } from './lib/tabdomains.js';
import { SiteCollector } from './lib/sitedomains.js';
import { normalize } from './lib/storage.js';
import { PAGES, designOf } from './lib/design.js';

const WATCHDOG = 'watchdog';
const SUBSCRIPTIONS = 'subscriptions';
const WEBRTC = chrome.privacy.network.webRTCIPHandlingPolicy;
const host = new NativeHost();

const controller = new Controller({
  store: {
    get: () => chrome.storage.local.get(null),
    set: (patch) => chrome.storage.local.set(patch),
    getSession: async (key) => (await chrome.storage.session.get(key))[key],
    setSession: (obj) => chrome.storage.session.set(obj),
  },
  proxy: {
    setPac: (data) => chrome.proxy.settings.set({
      value: { mode: 'pac_script', pacScript: { data, mandatory: true } },
      scope: 'regular',
    }),
    clear: () => chrome.proxy.settings.clear({ scope: 'regular' }),
    control: async () => (await chrome.proxy.settings.get({ incognito: false })).levelOfControl,
  },
  // WebRTC: ставим, только если настройкой не управляет другое расширение (иначе set «успешен»,
  // но тут же перекрывается). Ответ: 'on' или почему не вышло.
  privacy: {
    protect: async () => {
      const { levelOfControl } = await WEBRTC.get({});
      if (levelOfControl !== 'controllable_by_this_extension' && levelOfControl !== 'controlled_by_this_extension') {
        return levelOfControl === 'controlled_by_other_extensions' ? 'other' : 'blocked';
      }
      await WEBRTC.set({ value: 'disable_non_proxied_udp' });
      return 'on';
    },
    release: () => WEBRTC.clear({}),
  },
  ui: {
    setIcon: (state, title) => Promise.all([
      chrome.action.setIcon({ path: { 16: `icons/state-${state}-16.png`, 32: `icons/state-${state}-32.png` } }),
      chrome.action.setTitle({ title }),
    ]),
  },
  host,
  // Номер версии и перезапуск — для обновления из магазина (Controller.applyUpdate). Перезапуск — чуть
  // позже, чтобы окно успело получить ответ на «Обновить».
  runtime: {
    version: chrome.runtime.getManifest().version,
    reload: () => setTimeout(() => chrome.runtime.reload(), 100),
  },
  alarms: {
    start: () => chrome.alarms.create(WATCHDOG, { periodInMinutes: 1 }),
    stop: () => chrome.alarms.clear(WATCHDOG),
  },
  // Наборы и списки для «доменов сайта» — файл самого расширения (не из интернета).
  sets: async () => (await fetch(chrome.runtime.getURL('lib/domain-sets.json'))).json(),
});

const tabDomains = new TabDomains({
  getSession: async (key) => (await chrome.storage.session.get(key))[key],
  setSession: (obj) => chrome.storage.session.set(obj),
});

// Автосбор «доменов сайта» (lib/sitedomains.js): пока во вкладке открыт сайт с правилом
// «через VPN», домены, к которым она обращается, привязываются к этому правилу. Из вкладок
// инкогнито (если пользователь разрешил расширению работать в инкогнито) — не привязываются:
// правила хранятся на диске. «Домены этой вкладки» для них работают — это только память сеанса.
const collector = new SiteCollector({
  load: async () => normalize(await chrome.storage.local.get(null)),
  data: controller.siteData(),
  isPrivate: async (tabId) => (await chrome.tabs.get(tabId)).incognito,
  attach: (batch, tabs) => controller.init().then(() => controller.attachSiteDomains(batch, tabs, (tabId) => tabDomains.has(tabId))),
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.rules || changes.settings)) collector.invalidate();
});

// Оформление окна (lib/design.js): значок расширения открывает окно, выбранное в настройках.
// Ставится при каждом запуске фона и при смене настройки.
async function applyDesign() {
  const { settings } = await chrome.storage.local.get('settings');
  await chrome.action.setPopup({ popup: PAGES[designOf(settings)] });
}
applyDesign();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings && designOf(changes.settings.oldValue) !== designOf(changes.settings.newValue)) applyDesign();
});

// Слушатели — сразу при запуске фона (иначе Chrome не разбудит его этими событиями).
chrome.runtime.onStartup.addListener(() => controller.init());
chrome.runtime.onInstalled.addListener((details) => {
  controller.init();
  if (details.reason === 'install') chrome.tabs.create({ url: 'welcome/welcome.html' }); // «Начало работы»
});
// Обновление из магазина (версия 1.3.1). Chrome ставит его, только когда расширение простаивает, а
// соединение с компаньоном держит фон живым, пока работает VPN или правила. Компаньон не нужен —
// перезапуск сразу; нужен — окно предлагает «Обновить» (Controller.updateAvailable).
function onUpdateAvailable(details) {
  return controller.init().then(() => controller.updateAvailable(details?.version));
}
chrome.runtime.onUpdateAvailable.addListener(onUpdateAvailable);
// Для tools/chrome-check.js: настоящего обновления из магазина там нет, обработчик вызывается вручную.
globalThis.waysplitUpdateAvailable = onUpdateAvailable;
// Режим «Авто» для tools/chrome-check.js: укоротить интервалы (числа из lib/auto.js) и посмотреть память.
globalThis.waysplitAuto = {
  tune: (numbers) => controller.auto.tune(numbers),
  state: () => ({ running: controller.auto.running, view: controller.auto.view, mem: structuredClone(controller.auto.mem) }),
};
// Сторож и смена прокси будят фон и в новом сеансе Chrome: сначала init (он выключает VPN при «При
// запуске Chrome: VPN выключен»), потом reconcile. Без init VPN успевал включиться и тут же выключиться.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === WATCHDOG) controller.init().then(() => controller.reconcile());
  if (alarm.name === SUBSCRIPTIONS) controller.init().then(() => controller.updateDueSubscriptions());
});
chrome.proxy.onProxyError.addListener((details) => {
  console.warn('Waysplit: proxy error', details.error, details.details);
  controller.proxyError(details);
});
// Прокси Chrome изменился (например, включили Browsec) — проверить, кто им управляет.
chrome.proxy.settings.onChange.addListener(() => controller.init().then(() => controller.reconcile()));
chrome.tabs.onRemoved.addListener((tabId) => {
  tabDomains.forget(tabId);
  collector.forget(tabId);
  controller.clearSiteNew(tabId);
});

// «Домены этой вкладки» (SPEC 3.3) и автосбор «доменов сайта»: наблюдение за запросами — только
// когда пользователь дал разрешение (webRequest + доступ к сайтам запрашиваются один раз, кнопкой
// в окне). Запросы только читаются, ничего не меняется и не блокируется.
function watchRequests() {
  if (!chrome.webRequest || watchRequests.on) return;
  watchRequests.on = true;
  chrome.webRequest.onBeforeRequest.addListener(async (d) => {
    const seen = await tabDomains.seen(d);
    if (!seen) return;
    if (seen.navigated) controller.clearSiteNew(d.tabId); // новая страница — подсказка «обновите вкладку» не нужна
    else collector.seen(d.tabId, seen.top, seen.host);
  }, { urls: ['<all_urls>'] });
  // Запрос сайта не прошёл — Авто проверит текущий сервер сразу (Controller.requestError).
  chrome.webRequest.onErrorOccurred.addListener((d) => controller.requestError(d), { urls: ['<all_urls>'] });
}
watchRequests();
chrome.permissions.onAdded.addListener(watchRequests);

// Команды от своих страниц (окно, настройки, «Начало работы»).
const commands = {
  toggle: (msg) => controller.toggle(msg.enabled),
  addLinks: (msg) => controller.addLinks(String(msg.text || '')),
  pingCurrent: () => controller.pingCurrent(),
  ping: (msg) => controller.ping(Array.isArray(msg.ids) ? msg.ids : []),
  setFavorite: (msg) => controller.setFavorite(msg.id, msg.on === true),
  fastest: () => controller.fastest(),
  select: (msg) => controller.select(msg.id),
  setAuto: (msg) => controller.setAuto(msg.on === true),
  rename: (msg) => controller.rename(msg.id, msg.name),
  remove: (msg) => controller.remove(msg.id),
  reorder: (msg) => controller.reorder(Array.isArray(msg.ids) ? msg.ids : []),
  addRules: (msg) => controller.addRules(Array.isArray(msg.domains) ? msg.domains : String(msg.text || '').split(/\r?\n/),
    msg.action, msg.serverId ?? null),
  updateRule: (msg) => controller.updateRule(msg.id, msg.patch || {}),
  removeRules: (msg) => controller.removeRules(Array.isArray(msg.ids) ? msg.ids : []),
  restoreRules: (msg) => controller.restoreRules(msg.rules),
  importRules: (msg) => controller.importRules(msg.data),
  removeSiteDomain: (msg) => controller.removeSiteDomain(msg.id, String(msg.domain || '')),
  restoreSiteDomains: (msg) => controller.restoreSiteDomains(msg.id),
  clearSiteNew: (msg) => controller.clearSiteNew(Number(msg.tabId)),
  setSetting: (msg) => controller.setSetting(msg.key, msg.value),
  addSubscription: (msg) => controller.addSubscription(msg.url),
  updateSubscription: (msg) => controller.updateSubscription(msg.id),
  checkSubscription: (msg) => controller.checkSubscription(msg.id, msg.device === true),
  removeSubscription: (msg) => controller.removeSubscription(msg.id),
  renameSubscription: (msg) => controller.renameSubscription(msg.id, msg.name),
  applyUpdate: () => controller.applyUpdate(),
  exportBackup: () => controller.exportBackup(),
  importBackup: (msg) => controller.importBackup(msg.data),
  exitIp: () => controller.exitIp(),
  diagnostics: () => controller.diagnostics(),
  tabDomains: (msg) => tabDomains.list(msg.tabId),
  hello: () => host.request('hello'),
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`)) {
    return false;
  }
  const run = commands[msg?.type];
  if (!run) return false;
  controller.init()
    .then(() => run(msg))
    .then(
      (result) => sendResponse({ ok: true, result }),
      (err) => sendResponse({ ok: false, error: { code: err.code || 'ERROR', message: err.message } }),
    );
  return true; // ответ придёт позже
});

// Фон проснулся по любой причине — привести всё в порядок; подписки — по расписанию.
controller.init();
chrome.alarms.get(SUBSCRIPTIONS).then((a) => a || chrome.alarms.create(SUBSCRIPTIONS, { periodInMinutes: 30, delayInMinutes: 1 }));
