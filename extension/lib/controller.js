// Главный узел расширения. reconcile() приводит реальность — PAC в Chrome, ядро sing-box
// у компаньона, состояние для окон — к желаемому состоянию из хранилища (SPEC, раздел 4).
// Вызывается при любом изменении и при старте фона; вызовы идут в очередь: пока идёт один,
// следующие сливаются в один повтор.
//
// Зависимости передаются снаружи (в тестах — подделки):
//   store  { get(), set(patch), getSession(key), setSession(obj) } — chrome.storage.local / session
//   proxy  { setPac(data), clear(), control() } — chrome.proxy.settings, control → levelOfControl
//   host   NativeHost (lib/native.js)
//   alarms { start(), stop() } — сторож раз в минуту будит фон, если тот уснул
//   privacy { protect(), release() } — защита WebRTC (chrome.privacy); необязательно
//   ui     { setIcon(state, title) } — значок на панели: off | on | rules | error; необязательно
//   sets   () → содержимое lib/domain-sets.json (наборы и списки для «доменов сайта»); необязательно
//   timers { setTimeout, clearTimeout, setInterval, clearInterval }
//   uiLanguage () → язык интерфейса Chrome ('ru', 'en-US'…) — для настройки языка «как в Chrome»
//
// Сообщения, ошибки и подсказка значка — на языке из настройки language (lib/i18n.js): язык
// выставляется при старте фона и при каждом reconcile, поэтому меняется сразу, без перезапуска.

import { buildPac } from './pac.js';
import { DEFAULT_SETTINGS, PORT_RANGE, freePort, idMaker, newId, normalize } from './storage.js';
import { routingPlan } from './rules.js';
import { normalizeDomain } from './domains.js';
import { dropSubscription, isDue, mergeSubscription, subHost } from './subscriptions.js';
import { cleanName, maskUrl, skippedCount } from './format.js';
import { attachSets, canAttach, cleanSiteDomain, indexRules, siteData, tidySiteDomains } from './sitedomains.js';
import { MIN_HOST_VERSION, olderThan, outdatedMessage } from './companion.js';
import { LANGUAGE_SETTINGS, chromeLanguage, language, resolveLanguage, setLanguage, t } from './i18n.js';
import { NO_ANSWER } from './i18n/legacy.js';
import { hostPhrase, hostSkipped, hostText } from './hostmsg.js';
import { Auto, NOTE_REASONS } from './auto.js';

export const HEARTBEAT_MS = 20000;
// UPDATE_RESTART_MS — сколько после перезапуска ради обновления (applyUpdate) первый запуск фона
// считается его продолжением, а не запуском Chrome.
export const UPDATE_RESTART_MS = 10 * 60 * 1000;
const RECONNECT_DELAYS = [1000, 3000, 10000, 30000];
const PING_URL = 'https://www.gstatic.com/generate_204';
const APPLY_TIMEOUT = 60000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/; // как у компаньона: из таких id собираются теги sing-box
// goodId — id из файла: только строка. ID_RE.test сам приводит к строке, и null, 7 или ["a"]
// проходили бы проверку, а компаньон потом отклонял весь apply.
const goodId = (id) => typeof id === 'string' && ID_RE.test(id);
// MAX_RULES — предел числа правил. Свой список в сотни правил помещается с запасом; больше 10 000
// правил — это уже чужой или собранный программой файл. Предел держит хранилище (10 МБ на всё
// расширение), PAC (Chrome разбирает его заново при каждой смене правил) и список правил в окне.
export const MAX_RULES = 10000;
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// tooMany — причина пропуска правила сверх MAX_RULES.
const tooMany = () => t('skip.tooMany', { max: MAX_RULES.toLocaleString(language()) });

export class Controller {
  // runtime — { version, reload() }: номер версии расширения и перезапуск (chrome.runtime; в тестах — подделка).
  constructor({ store, proxy, host, alarms, privacy = null, ui = null, sets = null, runtime = null, timers = globalThis, now = Date.now, uiLanguage = chromeLanguage }) {
    Object.assign(this, { store, proxy, host, alarms, privacy, ui, sets, runtime, timers, now, uiLanguage });
    this.appliedPac = undefined; // что стоит в Chrome — неизвестно, пока фон не поставил сам
    this.rtc = undefined; // защита WebRTC: 'on' — поставлена нами, 'off' — снята, иначе — почему не вышло
    this.iconKey = '';
    this.readyAt = 0; // когда ядро последний раз поднялось или перезапустилось
    this.events = null; // журнал событий для диагностики (он же в storage.session.events)
    this.wanted = false; // нужно ли сейчас ядро (VPN включён или идёт пинг)
    this.vpnOn = false; // VPN включён и есть сервер
    this.pinging = 0; // сколько проверок пинга идёт: ядро нужно и при выключенном VPN
    this.pingNeed = new Map(); // id сервера → сколько проверок его сейчас меряют (его ядро должно работать)
    this.coreStarted = false;
    this.coreError = null; // почему ядро не поднялось в последний раз
    this.attempt = 0; // попытки переподключения подряд
    this.heartbeat = null;
    this.retryTimer = null;
    this.alarmOn = undefined;
    this.st = null; // последнее состояние для окон (оно же в storage.session.status)
    this.update = ''; // версия из магазина, которая ждёт перезапуска (она же в storage.session.update)
    this.updating = false; // идёт перезапуск ради обновления: больше ничего не поднимать
    this.running = null;
    this.again = false;
    this.writes = Promise.resolve();
    this.hintWrites = Promise.resolve();
    // Режим «Авто» (SPEC-AUTO.md, lib/auto.js): правила и расписание — там, замеры и смена сервера — здесь.
    this.auto = new Auto({ io: this.#autoIo(), timers, now });
    this.autoKind = 'start'; // как начнётся Авто, когда станет нужен: start | pick | resume
    this.autoBad = new Set(); // серверы, которые ядро не запустит (ошибки apply): не кандидаты
    this.lastNeed = new Set(); // серверы, которые уже нужны ядру (их Xray и так работает)
    this.coreKey = ''; // список серверов, с которым запущено ядро
    this.coreAt = 0; // когда ядро запустилось или сменился список серверов (неудачи Авто сразу после — не считаются)
    host.onDisconnect = (err) => this.#hostLost(err);
  }

  // init — первый запуск фона. В начале сессии браузера (storage.session пуст) применяем
  // настройку автоподключения, потом reconcile.
  //
  // Перезапуск ради обновления (applyUpdate) тоже начинает storage.session заново, но это не запуск
  // Chrome: VPN, правила и сервер остаются как были, даже при «При запуске Chrome: VPN выключен».
  // Метка updateRestartAt в storage.local — что перезапуск был наш; обновление после него уже стоит,
  // и ждущая версия в памяти сеанса снова перезапуска не вызовет.
  init() {
    this.initDone ??= (async () => {
      const raw = (await this.store.get()) || {};
      const fresh = Object.keys(raw).length === 0; // новая установка: хранилище пусто
      const afterUpdate = raw.updateRestartAt > 0 && this.now() - raw.updateRestartAt < UPDATE_RESTART_MS;
      if (raw.updateRestartAt) {
        await this.store.set({ updateRestartAt: 0 });
        await this.store.setSession({ update: '' });
      }
      if (!(await this.store.getSession('started'))) {
        await this.store.setSession({ started: true });
        const st = normalize(raw);
        if (!afterUpdate && st.settings.autoConnect === 'off' && st.enabled) await this.store.set({ enabled: false });
      }
      // Ждущее обновление — если фон перезапускался, пока оно ждало. Не новее этой версии — уже стоит.
      const pending = (await this.store.getSession('update')) || '';
      if (pending && olderThan(this.runtime?.version, pending)) this.update = pending;
      else if (pending) await this.store.setSession({ update: '' });
      // Авто (версия 1.4.0): новая установка — включён, у тех, кто обновился, — выключен. Память Авто —
      // из сеанса: фон перезапускался, а сеанс браузера тот же — продолжить, а не выбирать заново.
      const mem = await this.store.getSession('auto');
      this.auto.restore(mem);
      this.autoKind = afterUpdate || mem ? 'resume' : 'start';
      await this.#firstRun(fresh);
      await this.#applySetsOnce();
      await this.reconcile();
    })();
    return this.initDone;
  }

  // #firstRun — то, чего ещё нет в хранилище, один раз и одной записью: фон могут остановить между
  // записями, и тогда новая установка осталась бы, например, без Авто. fresh — хранилище было пусто.
  //   Язык (настройка с версии 1.2.0): у тех, кто обновился с прежней версии (в хранилище уже что-то
  //   есть), остаётся русским, как был; новая установка — «как в Chrome».
  //   Тема нового окна (1.3.0), изначально тёмная: кто раньше сам выбрал светлую тему, у того и новое
  //   окно светлое; во всех остальных случаях («как в системе», тёмная, новая установка) — тёмное.
  //   Тема классического окна не меняется.
  //   Авто (1.4.0): новая установка — включён, у тех, кто обновился, — выключен.
  // Потом — выставить язык сообщений.
  async #firstRun(fresh) {
    await this.#mutate(async (st) => {
      const raw = (await this.store.get()) || {};
      const settings = {};
      if (raw.settings?.language === undefined) settings.language = Object.keys(raw).length ? 'ru' : 'auto';
      if (raw.settings?.themeLcd === undefined) settings.themeLcd = raw.settings?.theme === 'light' ? 'light' : 'dark';
      const patch = Object.keys(settings).length ? { settings: { ...st.settings, ...settings } } : {};
      if (raw.autoServer === undefined) patch.autoServer = fresh;
      return Object.keys(patch).length ? patch : null;
    });
    this.#useLanguage(normalize(await this.store.get()).settings);
  }

  // #useLanguage — язык сообщений фона по настройке language ('auto' — по языку Chrome).
  #useLanguage(settings) {
    setLanguage(resolveLanguage(settings.language, this.uiLanguage()));
  }

  // siteData — наборы и списки для «доменов сайта» (lib/domain-sets.json), читаются один раз.
  siteData() {
    this.siteDataP ??= (async () => {
      try {
        return siteData(await this.sets?.());
      } catch {
        this.siteDataFailed = true; // файл не прочитался: наборов нет, но остальное работает
        return siteData();
      }
    })();
    return this.siteDataP;
  }

  // #applySetsOnce — один раз после обновления с версии без «доменов сайта»: правилам, чей домен —
  // главный домен набора (youtube.com), привязать домены набора (кроме тех, у кого своё правило).
  async #applySetsOnce() {
    if (normalize(await this.store.get()).siteSetsApplied) return;
    const data = await this.siteData();
    if (this.siteDataFailed) return; // попробуем при следующем запуске фона
    await this.#mutate((st) => (st.siteSetsApplied ? null : { rules: attachSets(st.rules, data), siteSetsApplied: true }));
  }

  reconcile() {
    if (this.updating) return Promise.resolve(); // расширение сейчас перезапустится — ничего не поднимать
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          try {
            await this.#step();
          } catch (e) {
            await this.#status({ state: 'error', code: 'INTERNAL', message: t('err.INTERNAL', { error: e.message }) });
          }
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    // Обновление ждёт, а компаньон больше не нужен (VPN выключили, правила не работают) — ставим сразу.
    return this.running.then(() => this.#updateIfIdle());
  }

  async #step() {
    if (this.updating) return;
    const st = normalize(await this.store.get());
    this.#useLanguage(st.settings);
    const plan = routingPlan(st, (await this.siteData()).ruDirect);
    const server = plan.current;
    const want = plan.vpnOn;
    // SPEC 3.4: ядро — только когда нужно: VPN включён, работают правила «через VPN» или идёт пинг.
    const needCore = plan.needCore || this.pinging > 0;
    this.vpnOn = want;
    this.rulesOnly = plan.rulesOnly;
    this.wanted = needCore;
    // blocked — VPN включён, сервера нет, «Не открывать сайт»: PAC блокирует (окну и значку — «сайты не открываются»).
    // hostVersion — версия компаньона из последнего ответа apply: окно по ней советует обновить компаньон
    // (STYLE.md, пункт 25). Пока VPN и правила не работали, её нет.
    const base = { enabled: st.enabled, serverId: server?.id ?? null, conflict: false, control: null, viaVpn: plan.viaVpn, blocked: !!plan.blocked, hostVersion: this.hostVersion ?? null };
    // VPN включён, а сервера нет — ошибка «Нет сервера» (STYLE.md), даже если работают правила «через VPN»
    // со своим сервером (при «Открыть без VPN» план тогда — «только правила»).
    const offState = st.enabled ? 'no_server' : plan.rulesOnly ? 'rules' : 'off';

    // 1. PAC — первым. Включаем: сайты сразу идут на порт сервера и ждут ядро (при «не открывать
    //    сайт» напрямую ничего не утечёт). Выключаем: сразу напрямую, ещё до остановки ядра.
    try {
      await this.#applyPac(plan);
      // Прокси Chrome не наш: им управляет другое расширение или он задан политикой компьютера
      // (not_controllable). PAC тогда не действует, хотя Chrome ставит его без ошибки.
      base.control = await this.proxy.control();
      base.conflict = base.control === 'controlled_by_other_extensions' || base.control === 'not_controllable';
      if (base.conflict && !this.st?.conflict) this.log('error', t(base.control === 'not_controllable' ? 'event.policy' : 'event.conflict'));
    } catch (e) {
      this.appliedPac = undefined;
      await this.#status({ ...base, state: 'error', code: 'PROXY_FAILED', message: t('err.PROXY_FAILED', { error: e.message }) });
      return;
    }

    // WebRTC (SPEC 3.5): пока VPN включён — disable_non_proxied_udp, иначе браузер может выдать
    // настоящий IP мимо прокси; выключили — вернуть как было. VPN включён, а сервера нет
    // (plan.blocked) — защита остаётся, как и блокирующий PAC. В режиме «только правила» — только по
    // вложенной настройке webrtcRules: политика одна на весь Chrome, звонки на сайтах без VPN хуже.
    if (this.privacy) {
      const protect = (want || plan.blocked || (plan.rulesOnly && plan.viaVpn > 0 && st.settings.webrtcRules)) && st.settings.webrtcProtection;
      try {
        if (protect && this.rtc !== 'on') this.rtc = await this.privacy.protect();
        else if (!protect && this.rtc !== 'off') {
          await this.privacy.release();
          this.rtc = 'off';
        }
      } catch (e) {
        this.rtc = 'failed';
        this.log('error', t('event.webrtc', { error: e.message }));
      }
      base.webrtc = this.rtc;
      base.webrtcWant = protect; // окну: защита нужна, а не встала — предупредить
    }

    if (!needCore) {
      this.#autoSync(st, plan);
      this.#watch(false);
      if (this.coreStarted && this.host.connected) {
        try {
          await this.host.request('stop', {}, 10000);
        } catch { /* компаньон уже ушёл — ядро ушло вместе с ним */ }
      }
      this.coreStarted = false;
      await this.#status({ ...base, state: offState, code: '', message: '', pid: null });
      return;
    }

    // 2. Ядро: apply с полным списком серверов. Тот же список компаньон не перезапускает,
    //    поэтому смена текущего сервера — только новый PAC. Список — по id, а не в порядке
    //    показа: перетаскивание серверов в списке тоже не перезапускает ядро.
    this.#watch(true);
    if (want && !(this.st?.state === 'on' && this.st.serverId === server.id)) {
      await this.#status({ ...base, state: 'connecting', code: '', message: '' });
    }
    try {
      // need — серверы, через которые сейчас идут сайты, и те, что пингуются: второе ядро (Xray)
      // компаньон поднимает, только если среди них есть его серверы (SPEC-XRAY.md).
      const need = [...new Set([...plan.need, ...this.pingNeed.keys()])].sort();
      const res = await this.host.request('apply', {
        servers: [...st.servers].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .map(({ id, link, localPort }) => ({ id, link, localPort })),
        logLevel: st.settings.logLevel,
        need,
      }, APPLY_TIMEOUT);
      this.hostVersion = res.hostVersion || null;
      base.hostVersion = this.hostVersion;
      if (olderThan(res.hostVersion, MIN_HOST_VERSION)) {
        // Старый компаньон (SPEC-STORE.md, 1.3): ядро не оставляем, просим обновить. После
        // обновления старый компаньон завершится — #hostLost переподключится уже к новому.
        try {
          await this.host.request('stop', {}, 10000);
        } catch { /* уже ушёл */ }
        throw coded('HOST_OUTDATED', outdatedMessage(res.hostVersion));
      }
      this.coreStarted = res.running;
      if (res.restarted) this.readyAt = this.now();
      const key = JSON.stringify(st.servers.map((s) => [s.id, s.link]).sort());
      if (res.running && (key !== this.coreKey || !this.autoCoreUp)) this.coreAt = this.now();
      this.coreKey = key;
      this.autoCoreUp = res.running;
      this.autoBad = new Set((res.errors || []).map((e) => e.id));
      this.lastNeed = new Set(need);
      this.coreError = res.running ? null : coded('CORE_STOPPED', t('err.CORE_STOPPED'));
      base.pid = res.pid ?? null;
      const bad = want && (res.errors || []).find((e) => e.id === server.id);
      if (!want && (!plan.rulesOnly || res.running)) {
        // VPN выключен: работают только правила или ядро поднято только для пинга.
        this.attempt = 0;
        await this.#status({ ...base, state: offState, code: '', message: '' });
      } else if (!res.running) {
        await this.#status({ ...base, state: 'error', code: 'CORE_STOPPED', message: t('err.CORE_STOPPED') });
      } else if (bad) {
        await this.#status({ ...base, state: 'error', code: 'SERVER_INVALID', message: t('err.SERVER_INVALID', { error: hostText(bad, bad.message) }) });
      } else {
        this.attempt = 0;
        await this.#status({ ...base, state: 'on', code: '', message: '' });
      }
      this.#autoSync(st, plan);
    } catch (e) {
      this.coreStarted = false;
      this.autoCoreUp = false;
      this.coreError = e;
      this.#autoSync(st, plan);
      if (!want && !plan.rulesOnly && !plan.blocked) return; // пинг при выключенном VPN сам скажет об ошибке
      await this.#status({ ...base, state: 'error', code: e.code || 'ERROR', message: e.message });
      // Повтор — при обрыве связи; старый компаньон повтором не исправить: ждём обновления.
      if ((String(e.code).startsWith('HOST_') && e.code !== 'HOST_OUTDATED') || e.code === 'TIMEOUT') {
        if (e.code === 'TIMEOUT') this.host.disconnect(); // компаньон завис — начать заново
        if (!this.retryTimer) this.#retry(); // при обрыве связи #hostLost уже запланировал
      }
    }
  }

  // #applyPac — поставить PAC по плану (routingPlan) или снять, если прокси не нужен вообще.
  async #applyPac(plan) {
    if (plan.pac) {
      const pac = buildPac(plan.pac);
      if (pac !== this.appliedPac) {
        await this.proxy.setPac(pac);
        this.appliedPac = pac;
      }
    } else if (this.appliedPac !== null) {
      await this.proxy.clear();
      this.appliedPac = null;
    }
  }

  // #pacNow — PAC по хранилищу сразу, вне очереди reconcile: шаг, который уже идёт, может ждать
  // ответа компаньона на apply до 60 с. Следующий шаг поставит тот же PAC и покажет ошибку, если
  // прокси не настроился.
  async #pacNow() {
    if (this.updating) return;
    try {
      await this.#applyPac(routingPlan(normalize(await this.store.get()), (await this.siteData()).ruDirect));
    } catch {
      this.appliedPac = undefined;
    }
  }

  // --- обновление из магазина (версия 1.3.1) ---
  //
  // Chrome ставит новую версию расширения, только когда оно простаивает. Открытое соединение с
  // компаньоном держит фон живым, пока работает VPN или правила, и без перезапуска обновление ждало
  // бы полного перезапуска Chrome (developer.chrome.com, «Extension update lifecycle»). Поэтому:
  // компаньон не нужен — перезапуск сразу; нужен — версия ждёт в storage.session.update, окно
  // показывает «Есть версия …» и кнопку «Обновить» (applyUpdate), без спроса VPN не прерываем.

  // updateAvailable — chrome.runtime.onUpdateAvailable: в магазине версия version.
  async updateAvailable(version) {
    const v = String(version || '');
    if (!v || !olderThan(this.runtime?.version, v)) return; // не новее этой — ставить нечего
    this.update = v;
    await this.store.setSession({ update: v });
    await this.reconcile(); // заодно решит, нужен ли сейчас компаньон (#updateIfIdle)
  }

  // #updateIfIdle — обновление ждёт, а компаньон не нужен: ни VPN, ни правила, ни пинг.
  #updateIfIdle() {
    if (this.update && !this.wanted && !this.updating) return this.applyUpdate();
  }

  // applyUpdate — кнопка «Обновить» в окне (или компаньон больше не нужен): поставить обновление.
  // Ядро останавливается, связь с компаньоном закрывается, расширение перезапускается, и Chrome
  // ставит новую версию. Включён ли VPN, сервер и правила в хранилище не меняются: после перезапуска
  // фон поднимет всё сам (init).
  //
  // Прокси и защита WebRTC при «не открывать сайт» остаются: PAC на остановленное ядро сам не пускает
  // сайты мимо VPN, а новый фон в init ставит тот же PAC. Chrome при chrome.runtime.reload() сам снимает
  // настройки расширения на 3–6 мс и возвращает их ещё до старта нового фона (проверено в Chrome 158);
  // снимали бы мы их заранее — напрямую шло бы всё время перезапуска. При «открыть напрямую» всё
  // снимается, как при выключении VPN.
  async applyUpdate() {
    if (!this.update || this.updating) return false;
    this.updating = true; // reconcile больше ничего не поднимает
    this.auto.stop();
    await this.running; // шаг, который уже идёт, — закончить
    this.wanted = false;
    this.#watch(false);
    const keep = normalize(await this.store.get()).settings.onFailure !== 'direct';
    if (!keep && this.appliedPac !== null) {
      try {
        await this.proxy.clear();
      } catch { /* настройку прокси Chrome снимет и сам вместе с расширением */ }
      this.appliedPac = null;
    }
    if (!keep && this.privacy && this.rtc !== 'off') {
      try {
        await this.privacy.release();
      } catch { /* защиту WebRTC Chrome снимет и сам */ }
      this.rtc = 'off';
    }
    if (this.host.connected) {
      try {
        await this.host.request('stop', {}, 10000);
      } catch { /* компаньон уже ушёл — ядро ушло вместе с ним */ }
    }
    this.coreStarted = false;
    this.host.disconnect();
    await this.store.set({ updateRestartAt: this.now() });
    this.runtime?.reload();
    return true;
  }

  // toggle — большая кнопка.
  async toggle(enabled) {
    await this.#mutate(() => ({ enabled: !!enabled }));
    if (enabled) this.autoKind = 'start';
    else await this.#pacNow(); // выключили — сайты сразу без VPN (или только правила), не дожидаясь компаньона
    await this.#autoNote(null); // человек сам включил или выключил VPN — сообщение о смене больше не нужно
    await this.reconcile();
    return this.st;
  }

  // addLinks — вставленные ссылки → компаньон разбирает → новые серверы с постоянным портом.
  // Адреса подписок (http(s)://) добавляются как подписки и сразу скачиваются.
  async addLinks(text) {
    const res = await this.host.request('parse_links', { text }, 30000);
    const skipped = res.errors.map(hostSkipped);
    const subscriptions = [];
    for (const u of res.subscriptions || []) {
      try {
        subscriptions.push(await this.addSubscription(u));
      } catch (e) {
        skipped.push({ text: maskUrl(u), reason: e.message });
      }
    }
    let added = [];
    await this.#mutate((st) => {
      const servers = [...st.servers];
      const keys = new Set(servers.map((s) => s.key));
      for (const s of res.servers) {
        if (keys.has(s.key)) {
          skipped.push({ text: s.name, reason: t('skip.duplicate') });
          continue;
        }
        const localPort = freePort(servers, st.settings.portRangeStart);
        if (localPort === null) {
          skipped.push({ text: s.name, reason: t('skip.noPorts') });
          continue;
        }
        const server = {
          id: newId(servers), name: s.name, link: s.link, protocol: s.protocol, address: s.address, port: s.port,
          transport: s.transport, security: s.security, core: s.core || 'sing-box', localPort, subscriptionId: null, lastPingMs: null, key: s.key,
        };
        servers.push(server);
        keys.add(s.key);
        added.push(server);
      }
      const patch = { servers };
      if (!servers.some((s) => s.id === st.currentServerId) && added.length) patch.currentServerId = added[0].id;
      return patch;
    });
    if (added.length) await this.reconcile(); // VPN включён — новый список уйдёт в ядро
    return { added: added.length, names: added.map((s) => s.name), skipped, subscriptions };
  }

  // ping — пинг серверов (ids; пусто — все) через их локальные порты. При выключенном VPN
  // ядро поднимается на время проверки и потом гасится. Результаты сохраняются у серверов:
  // время ответа или причина (текст на текущем языке и её код — по коду окно покажет причину
  // на своём языке и после смены языка).
  async ping(ids = []) {
    const st = normalize(await this.store.get());
    const list = ids.length ? st.servers.filter((s) => ids.includes(s.id)) : st.servers;
    if (!list.length) return [];
    this.pinging++;
    this.#hold(list.map((s) => s.id));
    try {
      await this.reconcile();
      if (!this.coreStarted) throw this.coreError || coded('CORE_STOPPED', t('err.CORE_NOT_RUNNING'));
      const timeoutMs = 5000;
      const res = await this.host.request('ping', { serverIds: list.map((s) => s.id), url: PING_URL, timeoutMs },
        Math.ceil(list.length / 8) * (timeoutMs + 1000) + 10000); // компаньон меряет до 8 серверов сразу
      const byId = new Map((res.results || []).map((r) => [r.id, r]));
      const at = this.now();
      await this.#mutate((cur) => ({
        servers: cur.servers.map((s) => {
          const r = byId.get(s.id);
          if (!r) return s;
          const fail = r.ms ? null : pingFailure(r);
          return { ...s, lastPingMs: r.ms || null, lastPingError: fail?.text ?? null, lastPingMsg: fail?.phrase ?? null, lastPingAt: at };
        }),
      }));
      return list.map((s) => {
        const r = byId.get(s.id);
        if (r?.ms) return r;
        const { error, reason } = pingFailure(r);
        return { id: s.id, error, reason };
      });
    } finally {
      this.pinging--;
      this.#release(list.map((s) => s.id));
      this.reconcile(); // ядро (или Xray) было нужно только для пинга — погасить
    }
  }

  // #hold / #release — серверы, которые сейчас меряются: их ядро должно работать (need в apply).
  #hold(ids) {
    for (const id of ids) this.pingNeed.set(id, (this.pingNeed.get(id) || 0) + 1);
  }

  #release(ids) {
    for (const id of ids) {
      const n = (this.pingNeed.get(id) || 0) - 1;
      if (n > 0) this.pingNeed.set(id, n);
      else this.pingNeed.delete(id);
    }
  }

  // pingCurrent — быстрый пинг текущего сервера (окно открылось при включённом VPN).
  async pingCurrent() {
    const st = normalize(await this.store.get());
    if (!st.servers.some((s) => s.id === st.currentServerId)) return { error: t('err.NO_SERVER') };
    const r = (await this.ping([st.currentServerId]))[0];
    if (!r?.ms) this.auto.signal(); // окно не дождалось ответа текущего — пусть Авто проверит сам
    return r;
  }

  // fastest — пинг всех и выбор самого быстрого. В режиме Авто (ответ автора 6) — кандидаты Авто,
  // самый быстрый сразу, Авто остаётся включённым.
  async fastest() {
    const st = normalize(await this.store.get());
    if (st.autoServer) {
      await this.#autoNote(null);
      if (this.auto.running) {
        const best = await this.auto.fastest();
        if (!best) throw coded('NO_ANSWER', t('err.NO_ANSWER'));
        return { ...best, auto: true };
      }
      // Авто включён, но ядро ему сейчас не нужно (VPN выключен): пинг кандидатов и выбор.
      const { candidates } = autoCandidates(st, this.autoBad);
      const best = (await this.ping(candidates)).filter((r) => r.ms > 0).sort((a, b) => a.ms - b.ms)[0];
      if (!best) throw coded('NO_ANSWER', t('err.NO_ANSWER'));
      await this.#mutate((cur) => (cur.servers.some((s) => s.id === best.id) ? { currentServerId: best.id } : null));
      await this.reconcile();
      return { ...best, auto: true };
    }
    const best = (await this.ping()).filter((r) => r.ms > 0).sort((a, b) => a.ms - b.ms)[0];
    if (!best) throw coded('NO_ANSWER', t('err.NO_ANSWER'));
    await this.select(best.id);
    return best;
  }

  // select — сделать сервер текущим. Ядро не перезапускается: меняется только PAC. Выбор сервера
  // человеком выключает Авто.
  async select(id) {
    await this.#mutate((st) => {
      if (!st.servers.some((s) => s.id === id)) throw coded('NOT_FOUND', t('err.NOT_FOUND.server'));
      return { currentServerId: id, autoServer: false };
    });
    await this.#autoNote(null);
    await this.reconcile();
    return this.st;
  }

  // setAuto — строка «Авто» в выборе сервера: включить (on) или выключить режим. Включили — Авто
  // сразу берёт самый быстрый (поправка автора 3).
  async setAuto(on) {
    await this.#mutate(() => ({ autoServer: !!on }));
    await this.#autoNote(null);
    if (on) {
      this.autoKind = 'pick';
      this.auto.stop(); // уже работал — начать заново с выбора
    }
    await this.reconcile();
    return this.st;
  }

  // rename — новое имя сервера (ядро и PAC не меняются).
  async rename(id, name) {
    const clean = String(name ?? '').trim().slice(0, 100);
    if (!clean) throw coded('BAD_NAME', t('err.BAD_NAME'));
    // customName — обновление подписки это имя больше не меняет.
    await this.#mutate((st) => ({ servers: st.servers.map((s) => (s.id === id ? { ...s, name: clean, customName: true } : s)) }));
  }

  // remove — удалить сервер. Правила, которые на него ссылались, переходят на «текущий сервер»
  // (SPEC, раздел 4); если удалён текущий — текущим становится первый оставшийся.
  async remove(id) {
    let rulesMoved = 0;
    let gone = null; // удалён текущий сервер в режиме Авто
    await this.#mutate((st) => {
      const cur = st.servers.find((s) => s.id === id);
      if (st.autoServer && st.currentServerId === id && cur) gone = { id, name: cur.name };
      const servers = st.servers.filter((s) => s.id !== id);
      const rules = st.rules.map((r) => {
        if (r.serverId !== id) return r;
        rulesMoved++;
        return { ...r, serverId: null };
      });
      const patch = { servers, rules };
      if (st.currentServerId === id) patch.currentServerId = servers[0]?.id ?? null;
      return patch;
    });
    await this.reconcile(); // список изменился — ядро перезапустится с новым
    if (gone) await this.#autoReplaced(gone, 'user');
    return { rulesMoved };
  }

  // setFavorite — звёздочка «избранное» у сервера (SPEC-POPUP.md). Хранится key сервера: так
  // избранное не теряется при обновлении подписки. Ядро и PAC не меняются.
  async setFavorite(id, on) {
    await this.#mutate((st) => {
      const s = st.servers.find((x) => x.id === id);
      if (!s) throw coded('NOT_FOUND', t('err.NOT_FOUND.server'));
      const rest = st.favorites.filter((k) => k !== s.key);
      return { favorites: on ? [...rest, s.key] : rest };
    });
  }

  // reorder — порядок серверов в списке (ids по порядку; остальные — в конец).
  async reorder(ids) {
    await this.#mutate((st) => {
      const rest = new Map(st.servers.map((s) => [s.id, s]));
      const ordered = [];
      for (const id of ids) {
        const s = rest.get(id);
        if (!s) continue; // неизвестный или повторный id
        ordered.push(s);
        rest.delete(id);
      }
      return { servers: [...ordered, ...rest.values()] };
    });
  }

  // addRules — правила для доменов (адрес или домен, по одному в элементе). Один домен — одно
  // правило: для уже известного домена правило заменяется (его «домены сайта» остаются).
  // serverId — только для 'proxy' (null — текущий сервер). Домен — главный в наборе (youtube.com):
  // остальные домены набора привязываются к правилу как «домены сайта». Домен был привязан
  // к другому правилу — привязка снимается: теперь у него своё правило.
  async addRules(entries, action, serverId = null) {
    if (action !== 'direct' && action !== 'proxy') throw coded('BAD_RULE', t('err.BAD_RULE'));
    const res = { added: 0, updated: 0, skipped: [], domains: [] };
    const data = await this.siteData();
    await this.#mutate((st) => {
      if (action === 'proxy' && serverId && !st.servers.some((s) => s.id === serverId)) throw coded('NOT_FOUND', t('err.NOT_FOUND.server'));
      const rules = [...st.rules];
      const index = new Map(rules.map((r, i) => [r.domain, i]));
      const nextId = idMaker(new Set(rules.map((r) => r.id)), 'r_');
      const seen = new Set();
      let over = false; // уже пропущен домен сверх MAX_RULES
      for (const raw of entries) {
        const text = String(raw ?? '').trim();
        if (!text || text.startsWith('#')) continue;
        const n = normalizeDomain(text);
        if (n.error) {
          res.skipped.push({ text, reason: n.error });
          continue;
        }
        if (seen.has(n.domain)) continue;
        seen.add(n.domain);
        const fields = { action, serverId: action === 'proxy' ? serverId || null : null, enabled: true };
        if (index.has(n.domain)) {
          const i = index.get(n.domain);
          rules[i] = { ...rules[i], ...fields };
          res.updated++;
        } else if (rules.length >= MAX_RULES) {
          // Первый домен сверх предела — по имени, остальные — общим текстом: в сообщении одна
          // строка на них, а не тысячи доменов из файла.
          res.skipped.push({ text: over ? t('skip.rest') : text, reason: tooMany() });
          over = true;
          continue;
        } else {
          rules.push({ id: nextId(), domain: n.domain, ...fields, siteDomains: [], siteDomainsRemoved: [] });
          index.set(n.domain, rules.length - 1);
          res.added++;
        }
        res.domains.push(n.domain);
      }
      const touched = new Set(res.domains.map((d) => rules[index.get(d)].id));
      return { rules: attachSets(tidySiteDomains(rules), data, touched) };
    });
    await this.reconcile();
    return res;
  }

  // updateRule — изменить действие, сервер или включённость правила.
  async updateRule(id, patch = {}) {
    await this.#mutate((st) => {
      const rule = st.rules.find((r) => r.id === id);
      if (!rule) throw coded('NOT_FOUND', t('err.NOT_FOUND.rule'));
      const next = { ...rule };
      if ('enabled' in patch) next.enabled = !!patch.enabled;
      if ('action' in patch) {
        if (patch.action !== 'direct' && patch.action !== 'proxy') throw coded('BAD_RULE', t('err.BAD_RULE'));
        next.action = patch.action;
      }
      if ('serverId' in patch) {
        if (patch.serverId && !st.servers.some((s) => s.id === patch.serverId)) throw coded('NOT_FOUND', t('err.NOT_FOUND.server'));
        next.serverId = patch.serverId || null;
      }
      if (next.action === 'direct') next.serverId = null;
      return { rules: st.rules.map((r) => (r.id === id ? next : r)) };
    });
    await this.reconcile();
  }

  // removeRules — удалить правила по id.
  async removeRules(ids) {
    const drop = new Set(ids);
    await this.#mutate((st) => ({ rules: st.rules.filter((r) => !drop.has(r.id)) }));
    await this.reconcile();
  }

  // restoreRules — вернуть только что удалённые правила такими, какими они были (кнопка «Вернуть»
  // в сообщении об удалении): действие, сервер, включённость и домены сайта. Правило для домена,
  // у которого за это время появилось другое правило, не возвращается. Ответ: { restored }.
  async restoreRules(list) {
    let restored = 0;
    await this.#mutate((st) => {
      const rules = [...st.rules];
      for (const r of Array.isArray(list) ? list : []) {
        const n = normalizeDomain(r?.domain);
        if (n.error || (r.action !== 'direct' && r.action !== 'proxy') || rules.some((x) => x.domain === n.domain)) continue;
        const sameId = typeof r.id === 'string' && /^r_[a-z0-9]{1,16}$/.test(r.id) && !rules.some((x) => x.id === r.id);
        rules.push({
          id: sameId ? r.id : newId(rules, 'r_'), domain: n.domain, action: r.action,
          serverId: r.action === 'proxy' && st.servers.some((s) => s.id === r.serverId) ? r.serverId : null, enabled: r.enabled !== false,
          siteDomains: r.siteDomains, siteDomainsRemoved: r.siteDomainsRemoved,
        });
        restored++;
      }
      return restored ? { rules: tidySiteDomains(rules) } : null;
    });
    await this.reconcile();
    return { restored };
  }

  // --- «домены сайта» (lib/sitedomains.js) ---

  // removeSiteDomain — убрать привязанный домен из правила. Он запоминается как убранный:
  // автосбор и наборы его не вернут.
  async removeSiteDomain(ruleId, domain) {
    await this.#mutate((st) => {
      const rule = st.rules.find((r) => r.id === ruleId);
      if (!rule) throw coded('NOT_FOUND', t('err.NOT_FOUND.rule'));
      if (!rule.siteDomains.includes(domain)) return null;
      const next = {
        ...rule,
        siteDomains: rule.siteDomains.filter((d) => d !== domain),
        siteDomainsRemoved: [...new Set([...rule.siteDomainsRemoved, domain])],
      };
      return { rules: st.rules.map((r) => (r.id === ruleId ? next : r)) };
    });
    await this.reconcile();
  }

  // restoreSiteDomains — забыть убранные домены правила: наборы привяжут свои сразу, автосбор —
  // когда вкладка снова к ним обратится.
  async restoreSiteDomains(ruleId) {
    const data = await this.siteData();
    await this.#mutate((st) => {
      if (!st.rules.some((r) => r.id === ruleId)) throw coded('NOT_FOUND', t('err.NOT_FOUND.rule'));
      const rules = st.rules.map((r) => (r.id === ruleId ? { ...r, siteDomainsRemoved: [] } : r));
      return { rules: attachSets(rules, data, new Set([ruleId])) };
    });
    await this.reconcile();
  }

  // attachSiteDomains — автосбор (SiteCollector): batch — { id правила: [домены] }, tabs —
  // { id вкладки: [домены] }. Каждый домен проверяется заново по свежим правилам: правило всё ещё
  // включено и «через VPN», у домена нет своего правила, он никуда не привязан и не убран.
  // В storage.session.siteNew — что нового у какой вкладки (подсказка «обновите вкладку» в окне).
  // isOpen(id вкладки) — открыта ли она ещё: вкладку могли закрыть, пока домены ждали записи, —
  // такой подсказку не пишем (сами домены правилу остаются).
  async attachSiteDomains(batch, tabs = {}, isOpen = () => true) {
    const added = new Map(); // id правила → домены
    await this.#mutate((st) => {
      if (st.settings.autoSiteDomains === false) return null;
      const rules = st.rules.map((r) => ({ ...r, siteDomains: [...r.siteDomains] }));
      for (const [ruleId, domains] of Object.entries(batch || {})) {
        const rule = rules.find((r) => r.id === ruleId);
        if (!rule || !rule.enabled || rule.action !== 'proxy') continue;
        for (const raw of Array.isArray(domains) ? domains : []) {
          const d = cleanSiteDomain(raw);
          if (!d || !canAttach(indexRules(rules), rule, d)) continue;
          rule.siteDomains.push(d);
          added.set(ruleId, [...(added.get(ruleId) || []), d]);
        }
      }
      return added.size ? { rules } : null;
    });
    if (!added.size) return { added: 0 };
    const all = new Set([...added.values()].flat());
    const st = normalize(await this.store.get());
    for (const [ruleId, domains] of added) {
      const rule = st.rules.find((r) => r.id === ruleId);
      // Только число: список доменов выдавал бы в журнале (и в отчёте для отладки), какие сайты открывались.
      this.log('info', t('event.siteDomains', { domain: rule?.domain ?? ruleId, n: domains.length }));
    }
    await this.#hints((siteNew) => {
      const next = { ...siteNew };
      for (const [tabId, domains] of Object.entries(tabs || {})) {
        const fresh = (Array.isArray(domains) ? domains : []).filter((d) => all.has(d));
        if (fresh.length && isOpen(Number(tabId))) next[tabId] = [...new Set([...(next[tabId] || []), ...fresh])];
      }
      return next;
    });
    await this.reconcile();
    return { added: all.size };
  }

  // clearSiteNew — вкладку обновили, закрыли или открыли в ней другую страницу: подсказка не нужна.
  async clearSiteNew(tabId) {
    await this.#hints((siteNew) => {
      if (!(tabId in siteNew)) return null;
      const { [tabId]: _gone, ...rest } = siteNew;
      return rest;
    });
  }

  // #hints — изменения подсказок «обновите вкладку» (storage.session.siteNew) по одному:
  // прочитать → поправить → записать. Иначе запись автосбора для одной вкладки и снятие подсказки
  // у другой, начатые одновременно, затирают друг друга.
  #hints(fn) {
    const job = this.hintWrites.then(async () => {
      const next = fn((await this.store.getSession('siteNew')) || {});
      if (next) await this.store.setSession({ siteNew: next });
    });
    this.hintWrites = job.catch(() => {});
    return job;
  }

  // importRules — правила из файла резервной копии (exportRules). Сервер ищется по имени;
  // не нашёлся — правило идёт через текущий сервер. «Домены сайта» — из файла; в файлах
  // версии 1.0.0 их нет — тогда правилу привязываются домены его набора (как в addRules).
  async importRules(data) {
    const list = Array.isArray(data?.rules) ? data.rules : null;
    if (data?.type !== 'rules' || !list) throw coded('BAD_FILE', t('err.BAD_FILE.rules'));
    const st = normalize(await this.store.get());
    const groups = new Map(); // «действие|сервер|вкл» → домены: добавляем пачками
    const res = { added: 0, updated: 0, skipped: [], domains: [] };
    const fromFile = new Map(); // домен → «домены сайта» из файла
    // Сверх MAX_RULES правила файла пропускаются сразу, с общим текстом: в сообщении — одна строка,
    // а не тысячи доменов. Предел на все правила вместе (с имеющимися) проверяет addRules.
    const rest = { text: t('skip.rest'), reason: tooMany() };
    for (let i = MAX_RULES; i < list.length; i++) res.skipped.push({ ...rest });
    for (const r of list.slice(0, MAX_RULES)) {
      if (r?.action !== 'direct' && r?.action !== 'proxy') {
        res.skipped.push({ text: String(r?.domain ?? ''), reason: t('skip.badAction') });
        continue;
      }
      const serverId = r.action === 'proxy' && r.server ? st.servers.find((s) => s.name === r.server)?.id ?? null : null;
      const key = `${r.action}|${serverId ?? ''}|${r.enabled !== false}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r.domain);
      const n = normalizeDomain(r.domain);
      if (!n.error && Array.isArray(r.siteDomains)) fromFile.set(n.domain, { siteDomains: r.siteDomains, siteDomainsRemoved: r.siteDomainsRemoved });
    }
    for (const [key, domains] of groups) {
      const [action, serverId, enabled] = key.split('|');
      const part = await this.addRules(domains, action, serverId || null);
      res.added += part.added;
      res.updated += part.updated;
      res.skipped.push(...part.skipped);
      if (enabled === 'false') {
        const off = new Set(part.domains);
        await this.#mutate((cur) => ({ rules: cur.rules.map((x) => (off.has(x.domain) ? { ...x, enabled: false } : x)) }));
      }
    }
    if (fromFile.size) {
      await this.#mutate((cur) => ({ rules: tidySiteDomains(cur.rules.map((x) => (fromFile.has(x.domain) ? { ...x, ...fromFile.get(x.domain) } : x))) }));
    }
    await this.reconcile();
    return res;
  }

  // setSetting — одна настройка (SPEC 3.6). Новый диапазон портов — серверы получают порты
  // из него по порядку (ядро перезапустится).
  async setSetting(key, value) {
    if (!validSetting(key, value)) throw coded('BAD_SETTING', t('err.BAD_SETTING'));
    await this.#mutate((st) => {
      const patch = { settings: { ...st.settings, [key]: value } };
      if (key === 'portRangeStart' && value !== st.settings.portRangeStart) patch.servers = reassignPorts(st.servers, value);
      return patch;
    });
    await this.reconcile();
  }

  // --- подписки ---

  // addSubscription — новая подписка (или уже известная по адресу) и сразу её скачивание.
  async addSubscription(url) {
    url = String(url ?? '').trim();
    if (!/^https?:\/\/[^/\s]+/i.test(url)) throw coded('BAD_URL', t('err.BAD_URL'));
    let sub;
    let created = false;
    await this.#mutate((st) => {
      sub = st.subscriptions.find((s) => s.url === url);
      if (sub) return null;
      created = true;
      sub = { id: newId(st.subscriptions, 'u_'), name: subHost(url), url, intervalHours: st.settings.subscriptionIntervalHours, updatedAt: null, info: null, lastError: null };
      return { subscriptions: [...st.subscriptions, sub] };
    });
    try {
      return await this.updateSubscription(sub.id);
    } catch (e) {
      if (created) await this.#mutate((st) => ({ subscriptions: st.subscriptions.filter((s) => s.id !== sub.id) }));
      throw e;
    }
  }

  // updateSubscription — скачать подписку и слить с серверами (id совпадающих серверов сохраняются).
  // Напрямую не скачалась, а ядро работает — компаньон повторит через текущий сервер.
  async updateSubscription(id) {
    const st = normalize(await this.store.get());
    const sub = st.subscriptions.find((s) => s.id === id);
    if (!sub) throw coded('NOT_FOUND', t('err.NOT_FOUND.sub'));
    let res;
    try {
      // device — подписка уже привязана к компьютеру как устройство (SPEC-SUBS, шаг 2): компаньон
      // сразу отправит идентификатор; иначе сначала без него, а если без него серверов нет — с ним.
      res = await this.host.request('fetch_subscription', {
        url: sub.url,
        userAgent: st.settings.subscriptionUA,
        proxyServerId: this.coreStarted && st.currentServerId ? st.currentServerId : '',
        device: sub.device === true,
      }, 120000); // до двух запросов (без идентификатора и с ним)
    } catch (e) {
      return this.#subFailed(sub, e);
    }
    // Пришло 0 серверов, а у подписки они были: это сбой (панель подписки, кончилась оплата), а не
    // «все серверы удалены». Серверы остаются как были, у подписки — причина; VPN не остаётся без сервера.
    // Строки пришли, но ни одна не стала сервером (провайдер перевёл всё на неизвестный протокол) —
    // в причине то, почему не подошла первая: отчёт с пропущенными строками сюда уже не дойдёт.
    if (!res.servers?.length && normalize(await this.store.get()).servers.some((s) => s.subscriptionId === id)) {
      const bad = res.errors?.[0];
      return this.#subFailed(sub, bad
        ? coded('SUB_NO_FIT', t('err.SUB_NO_FIT', { reason: hostText(bad, bad.reason) }))
        : coded('SUB_EMPTY', t('err.SUB_EMPTY')));
    }
    let report;
    let name = sub.name;
    let gone = null; // текущий сервер пропал из подписки в режиме Авто
    await this.#mutate((cur) => {
      if (!cur.subscriptions.some((x) => x.id === id)) throw coded('NOT_FOUND', t('err.SUB_GONE'));
      const m = mergeSubscription(cur, id, res, this.now());
      const was = cur.servers.find((s) => s.id === cur.currentServerId);
      if (cur.autoServer && was && !m.patch.servers.some((s) => s.id === was.id)) gone = { id: was.id, name: was.name };
      report = m.report;
      name = m.patch.subscriptions.find((x) => x.id === id).name;
      return m.patch;
    });
    if (res.deviceUsed && !sub.device) {
      this.log('info', t('event.sub.device', { name }));
    }
    this.log('info', t(res.viaVpn ? 'event.sub.updatedVpn' : 'event.sub.updated', { name, added: report.added, removed: report.removed, skipped: skippedCount(report.skipped) }));
    await this.reconcile();
    if (gone) await this.#autoReplaced(gone, 'removed');
    return { ...report, id, name, info: res.info ?? null, viaVpn: !!res.viaVpn, device: !!res.deviceUsed, announce: res.announce || '' };
  }

  // #subFailed — подписка не обновилась: причина у подписки (окно покажет её под строкой подписки),
  // время попытки (по расписанию — снова через час), запись в журнал; команда завершается ошибкой.
  async #subFailed(sub, e) {
    await this.#mutate((cur) => ({ subscriptions: cur.subscriptions.map((x) => (x.id === sub.id ? { ...x, lastError: e.message, lastErrorMsg: e.phrase ?? null, lastTryAt: this.now() } : x)) }));
    this.log('error', t('event.sub.failed', { name: sub.name, error: e.message }));
    throw e;
  }

  // checkSubscription — «Проверить подписку» (SPEC-SUBS.md, шаг 1): компаньон скачивает подписку
  // с User-Agent разных клиентов и возвращает отчёт без секретов. device — отправить ли
  // идентификатор устройства: решает человек (провайдер может засчитать ещё одно устройство).
  async checkSubscription(id, device = false) {
    const st = normalize(await this.store.get());
    const sub = st.subscriptions.find((s) => s.id === id);
    if (!sub) throw coded('NOT_FOUND', t('err.NOT_FOUND.sub'));
    const res = await this.host.request('sub_info', {
      url: sub.url,
      device: device === true,
      proxyServerId: this.coreStarted && st.currentServerId ? st.currentServerId : '',
    }, 180000);
    this.log('info', `${t('event.sub.check', { name: sub.name })}${res.device ? ` ${t('sub.check.done.device')}` : ''}${res.viaVpn ? ` (${t('common.throughVpn')})` : ''}`);
    return { id, name: sub.name, report: res.report, device: !!res.device, viaVpn: !!res.viaVpn };
  }

  // removeSubscription — удалить подписку вместе с её серверами.
  async removeSubscription(id) {
    let report;
    await this.#mutate((st) => {
      const m = dropSubscription(st, id);
      report = m.report;
      return m.patch;
    });
    await this.reconcile();
    return report;
  }

  // renameSubscription — своё имя подписки (обновления его больше не меняют).
  async renameSubscription(id, name) {
    const clean = String(name ?? '').trim().slice(0, 100);
    if (!clean) throw coded('BAD_NAME', t('err.BAD_NAME'));
    await this.#mutate((st) => ({ subscriptions: st.subscriptions.map((s) => (s.id === id ? { ...s, name: clean, customName: true } : s)) }));
  }

  // updateDueSubscriptions — автообновление (SPEC 3.1): подписки, у которых прошёл интервал.
  async updateDueSubscriptions() {
    const st = normalize(await this.store.get());
    for (const sub of st.subscriptions.filter((s) => isDue(s, this.now()))) {
      // Не повторять каждые полчаса, если сервер подписки лежит: следующая попытка — через час.
      if (sub.lastTryAt && this.now() - sub.lastTryAt < 3600e3) continue;
      try {
        await this.updateSubscription(sub.id);
      } catch { /* ошибка уже в журнале и у подписки */ }
    }
  }

  // --- резервная копия (SPEC 3.1): в файле секреты (ссылки серверов и адреса подписок) ---

  async exportBackup() {
    const st = normalize(await this.store.get());
    return {
      app: 'Waysplit',
      type: 'backup',
      version: 1,
      exportedAt: new Date(this.now()).toISOString(),
      currentServerId: st.currentServerId,
      autoServer: st.autoServer,
      servers: st.servers.map(({ id, name, link, subscriptionId, customName }) => ({ id, name, link, subscriptionId: subscriptionId ?? null, customName: !!customName })),
      subscriptions: st.subscriptions.map(({ id, name, url, intervalHours, customName, device }) => ({ id, name, url, intervalHours, customName: !!customName, device: !!device })),
      rules: st.rules,
      favorites: st.favorites,
      settings: st.settings,
    };
  }

  // importBackup — заменить серверы, подписки, правила и настройки копией из файла.
  // Включён ли VPN — не меняется. Ссылки заново разбирает компаньон; порты — заново по порядку.
  // Файл может быть чужим или испорченным: непредвиденная ошибка разбора — BAD_FILE (а не сырой
  // TypeError по-английски), данные при этом не меняются.
  async importBackup(data) {
    if (data?.type !== 'backup' || !Array.isArray(data.servers)) throw coded('BAD_FILE', t('err.BAD_FILE.backup'));
    let next;
    try {
      next = await this.#readBackup(data);
    } catch (e) {
      if (e?.code) throw e; // ошибка компаньона — как есть
      throw coded('BAD_FILE', t('err.BAD_FILE.backup'));
    }
    const { patch, skipped } = next;
    await this.#mutate(() => patch);
    const { servers, subscriptions, rules } = patch;
    this.log('info', t('event.restored', { servers: servers.length, subs: subscriptions.length, rules: rules.length }));
    await this.reconcile();
    return { servers: servers.length, skipped, subscriptions: subscriptions.length, rules: rules.length };
  }

  // #readBackup — что importBackup запишет в хранилище: { patch, skipped }. Записи серверов,
  // подписок и правил не того вида пропускаются (серверы — в счёт skipped), повторы id подписок
  // и доменов правил — тоже; имена — до 100 знаков; правил — не больше MAX_RULES.
  async #readBackup(data) {
    // В копиях версий до 1.2.0 настройки языка нет — язык остаётся нынешним. В копиях версий до
    // 1.3.0 нет выбора оформления и темы нового окна — они тоже остаются нынешними.
    const now = normalize(await this.store.get()).settings;
    const settings = { ...DEFAULT_SETTINGS, language: now.language, design: now.design, themeLcd: now.themeLcd };
    for (const [k, v] of Object.entries(isRecord(data.settings) ? data.settings : {})) if (validSetting(k, v)) settings[k] = v;
    const entries = data.servers.filter(isRecord);
    const parsed = entries.length
      ? await this.host.request('parse_links', { text: entries.map((s) => String(s.link ?? '')).join('\n') }, 30000)
      : { servers: [] };
    const byLink = new Map((Array.isArray(parsed?.servers) ? parsed.servers : []).map((s) => [s.link, s]));
    // Интервал подписки — в тех же пределах, что настройка интервала в окне, иначе как в настройке.
    const subscriptions = [];
    const subIds = new Set();
    for (const s of Array.isArray(data.subscriptions) ? data.subscriptions : []) {
      if (!isRecord(s) || typeof s.url !== 'string' || !/^https?:\/\//i.test(s.url) || !goodId(s.id) || subIds.has(s.id)) continue;
      subIds.add(s.id);
      subscriptions.push({
        id: s.id, name: cleanName(s.name) || subHost(s.url), url: s.url,
        intervalHours: validSetting('subscriptionIntervalHours', s.intervalHours) ? s.intervalHours : settings.subscriptionIntervalHours,
        updatedAt: null, info: null, lastError: null, customName: !!s.customName, device: s.device === true,
      });
    }
    const servers = [];
    const ids = new Set();
    const nextId = idMaker(ids);
    let skipped = data.servers.length - entries.length;
    for (const b of entries) {
      const p = byLink.get(String(b.link ?? '').trim());
      const localPort = p ? freePort(servers, settings.portRangeStart) : null;
      if (!p || localPort === null) {
        skipped++;
        continue;
      }
      const id = goodId(b.id) && !ids.has(b.id) ? b.id : nextId();
      ids.add(id);
      servers.push({
        id, name: cleanName(b.name) || cleanName(p.name), link: p.link, protocol: p.protocol, address: p.address, port: p.port, transport: p.transport,
        security: p.security, core: p.core || 'sing-box', localPort, subscriptionId: subIds.has(b.subscriptionId) ? b.subscriptionId : null, customName: !!b.customName,
        lastPingMs: null, key: p.key,
      });
    }
    const serverIds = new Set(servers.map((s) => s.id));
    // «Домены сайта» — из копии; в копиях версии 1.0.0 их нет — тогда по наборам.
    let rules = [];
    const domains = new Set();
    const nextRuleId = idMaker(new Set(), 'r_');
    const old = new Set(); // id правил из копии без «доменов сайта»
    for (const r of Array.isArray(data.rules) ? data.rules : []) {
      if (rules.length >= MAX_RULES) break;
      const n = normalizeDomain(isRecord(r) ? r.domain : '');
      if (n.error || (r.action !== 'direct' && r.action !== 'proxy') || domains.has(n.domain)) continue;
      domains.add(n.domain);
      const id = nextRuleId();
      if (!Array.isArray(r.siteDomains)) old.add(id);
      rules.push({
        id, domain: n.domain, action: r.action, serverId: r.action === 'proxy' && serverIds.has(r.serverId) ? r.serverId : null, enabled: r.enabled !== false,
        siteDomains: r.siteDomains, siteDomainsRemoved: r.siteDomainsRemoved,
      });
    }
    rules = attachSets(tidySiteDomains(rules), await this.siteData(), old);
    const currentServerId = serverIds.has(data.currentServerId) ? data.currentServerId : servers[0]?.id ?? null;
    // Избранное — по key: ключи из копии, у которых сервер восстановился (старые копии — без избранного).
    const keys = new Set(servers.map((s) => s.key));
    const favorites = [...new Set((Array.isArray(data.favorites) ? data.favorites : []).filter((k) => keys.has(k)))];
    // Авто — как в копии; в копиях версий до 1.4.0 поля нет — ручной выбор, как и было.
    const patch = { servers, subscriptions, rules, settings, currentServerId, favorites, siteSetsApplied: true, autoServer: data.autoServer === true };
    return { patch, skipped };
  }

  // --- диагностика (SPEC 3.6) ---

  // exitIp — «Мой IP сейчас»: внешний IP через текущий сервер (ядро — на время проверки, если нужно).
  async exitIp() {
    const st = normalize(await this.store.get());
    const server = st.servers.find((s) => s.id === st.currentServerId);
    if (!server) throw coded('NO_SERVER', t('err.NO_SERVER'));
    this.pinging++;
    this.#hold([server.id]);
    try {
      await this.reconcile();
      if (!this.coreStarted) throw this.coreError || coded('CORE_STOPPED', t('err.CORE_NOT_RUNNING'));
      const r = await this.host.request('exit_ip', { serverId: server.id }, 20000);
      return { ip: r.ip, server: server.name };
    } finally {
      this.pinging--;
      this.#release([server.id]);
      this.reconcile();
    }
  }

  // diagnostics — версии, ядро, журналы компаньона (уже без секретов) и события расширения.
  async diagnostics() {
    const ask = (cmd, params, ms) => this.host.request(cmd, params, ms).catch((e) => ({ error: e.message, code: e.code }));
    return {
      hello: await ask('hello', {}, 15000),
      core: await ask('status', {}, 5000),
      logs: await ask('logs', { lines: 60 }, 15000),
      status: this.st,
      events: (await this.store.getSession('events')) || [],
      auto: await this.#autoReport(),
    };
  }

  // log — событие в журнал расширения (последние 100, в storage.session). Журнал из хранилища
  // загружается один раз: две записи подряд до загрузки не должны затереть друг друга. Текст —
  // на языке, который стоял в момент события: после смены языка прежние записи не переводятся.
  async log(level, text) {
    this.eventsLoading ??= this.store.getSession('events').then((e) => { this.events ??= e || []; });
    await this.eventsLoading;
    this.events.push({ at: this.now(), level, text });
    if (this.events.length > 100) this.events.splice(0, this.events.length - 100);
    await this.store.setSession({ events: this.events });
  }

  // proxyError — Chrome не смог пройти через прокси (например, ядро упало). Запись в журнал,
  // красный значок на 15 с; не чаще раза в 5 с проверяем, всё ли в порядке.
  //
  // Ошибки идут потоком, по одной на каждый запрос сайта. В памяти (по ней значок) — каждая; в
  // storage.session для окон — не чаще раза в секунду (пропущенную запишет следующая запись
  // состояния: в ней всё this.st); таймер значка — один.
  proxyError(details) {
    const at = this.now();
    if (at - (this.lastProxyLog || 0) > 5000) {
      this.lastProxyLog = at;
      this.log('error', `${t('event.proxyError', { error: details?.error || '' })}${details?.details ? ` (${details.details})` : ''}`);
    }
    const proxyError = { error: details?.error || '', fatal: !!details?.fatal, at };
    if (at - (this.lastProxySave || 0) >= 1000) {
      this.lastProxySave = at;
      this.#status({ proxyError });
    } else {
      this.st = { ...(this.st || {}), proxyError };
      this.#icon();
    }
    this.#iconAfterProxyError();
    this.auto.signal();
    if ((this.vpnOn || this.rulesOnly) && at - (this.lastKick || 0) > 5000) {
      this.lastKick = at;
      this.reconcile();
    }
  }

  // #iconAfterProxyError — значок снова обычный через 15 с после последней ошибки прокси. Таймер один:
  // пока он ждёт, новые ошибки его не множат, а сработав, он переставляет себя на последнюю из них.
  #iconAfterProxyError() {
    if (this.proxyIconTimer) return;
    const due = () => (this.st?.proxyError?.at ?? 0) + 15500 - this.now();
    this.proxyIconTimer = this.timers.setTimeout(() => {
      this.proxyIconTimer = null;
      this.#icon();
      if (due() > 0) this.#iconAfterProxyError();
    }, Math.max(due(), 0));
  }

  // --- режим «Авто» (SPEC-AUTO.md): связь lib/auto.js с хранилищем, компаньоном и окнами ---

  #autoIo() {
    return {
      state: () => this.#autoState(),
      measure: (ids, onResult) => this.#autoMeasure(ids, onResult),
      choose: (id, info) => this.#autoChoose(id, info),
      save: (mem, view) => this.#autoSave(mem, view),
      event: (kind) => {
        if (kind === 'nobody') this.log('error', t('event.auto.nobody'));
      },
    };
  }

  async #autoState() {
    const st = normalize(await this.store.get());
    if (!st.autoServer || !st.servers.length) return null;
    const { candidates, others } = autoCandidates(st, this.autoBad);
    return {
      currentId: st.currentServerId,
      servers: st.servers.map(({ id, name, lastPingMs, lastPingAt }) => ({ id, name, lastPingMs, lastPingAt })),
      candidates,
      others,
      readyAt: this.coreAt,
    };
  }

  // #autoMeasure — замер для Авто: тот же пинг компаньона, по одному серверу в запросе (компаньон
  // отвечает на запросы одновременно), не больше batch сразу; ответы по мере прихода. Серверы Xray,
  // которые ядру сейчас не нужны, держатся на время замера, как при пинге из окна. Замер не вышел не
  // по вине сервера (ядра нет, компаньон молчит, сервера нет в ядре) — { skip: true }.
  async #autoMeasure(ids, onResult) {
    const out = new Map();
    const st = normalize(await this.store.get());
    const byId = new Map(st.servers.map((s) => [s.id, s]));
    ids = ids.filter((id) => byId.has(id));
    if (!ids.length) return out;
    const n = this.auto.n;
    const xray = ids.filter((id) => byId.get(id).core === 'xray' && !this.lastNeed.has(id));
    this.pinging++;
    if (xray.length) {
      this.#hold(xray);
      await this.reconcile();
    }
    try {
      if (!this.coreStarted || this.updating) {
        for (const id of ids) out.set(id, { skip: true });
        return out;
      }
      let next = 0;
      const worker = async () => {
        while (next < ids.length) {
          const id = ids[next++];
          let r;
          try {
            const res = await this.host.request('ping', { serverIds: [id], url: n.url, timeoutMs: n.timeoutMs }, n.timeoutMs + 5000);
            const x = res?.results?.[0];
            r = x?.ms > 0 ? { ms: x.ms } : AUTO_SKIP.has(x?.msg) ? { skip: true } : { ms: 0, x };
          } catch {
            r = { skip: true };
          }
          out.set(id, r);
          onResult?.(id, r);
        }
      };
      await Promise.all(Array.from({ length: Math.min(n.batch, ids.length) }, worker));
      await this.#autoPings(out);
      return out;
    } finally {
      this.pinging--;
      if (xray.length) this.#release(xray);
      // Всегда: пока шёл замер, VPN могли выключить — тогда ядро больше не нужно, и ждать сторожа
      // (до минуты) незачем. Ядро нужно — тот же список, компаньон его не перезапустит.
      this.reconcile();
    }
  }

  // #autoPings — последний пинг у серверов (его видно в списке), не чаще раза в 5 минут на сервер.
  async #autoPings(out) {
    const at = this.now();
    if (![...out.values()].some((r) => !r.skip)) return;
    await this.#mutate((cur) => {
      let changed = false;
      const servers = cur.servers.map((s) => {
        const r = out.get(s.id);
        if (!r || r.skip || at - (s.lastPingAt || 0) < 5 * 60e3) return s;
        changed = true;
        const fail = r.ms > 0 ? null : pingFailure(r.x);
        return { ...s, lastPingMs: r.ms || null, lastPingError: fail?.text ?? null, lastPingMsg: fail?.phrase ?? null, lastPingAt: at };
      });
      return changed ? { servers } : null;
    });
  }

  // #autoChoose — Авто делает сервер текущим. Сообщение на Главной — для причин из NOTE_REASONS.
  async #autoChoose(id, { reason, from, ms }) {
    let to = null;
    await this.#mutate((st) => {
      if (!st.autoServer) return null; // человек успел выключить Авто
      to = st.servers.find((s) => s.id === id) || null;
      return to && st.currentServerId !== id ? { currentServerId: id } : null;
    });
    if (!to) return;
    const noted = NOTE_REASONS.has(reason);
    const text = noted ? t(`auto.note.${reason}`, { to: to.name, from: from?.name || '' }) : t('event.auto.chose', { to: to.name });
    this.log('info', ms ? `${text} (${t('fmt.ms', { ms })})` : text);
    if (noted) await this.#autoNote({ at: this.now(), reason, from: from?.name || '', to: to.name });
    await this.reconcile();
  }

  async #autoSave(mem, view) {
    await this.store.setSession({ auto: mem });
    if (JSON.stringify(view ?? null) !== JSON.stringify(this.st?.auto ?? null)) await this.#status({ auto: view ?? null });
  }

  // #autoNote — сообщение о смене сервера для Главной (null — убрать).
  async #autoNote(note) {
    if (JSON.stringify(this.st?.autoNote ?? null) !== JSON.stringify(note)) await this.#status({ autoNote: note });
  }

  // #autoSync — Авто работает, когда он включён, ядро поднято и текущий сервер чем-то занят: VPN
  // включён или при выключенном VPN работает правило «через VPN» без своего сервера.
  #autoSync(st, plan) {
    const follows = plan.vpnOn || (plan.rulesOnly && st.rules.some((r) => r.enabled && r.action === 'proxy' && !st.servers.some((s) => s.id === r.serverId)));
    const want = st.autoServer && !!plan.current && this.coreStarted && follows && !this.updating;
    if (want && !this.auto.running) {
      const kind = this.autoKind;
      this.autoKind = 'resume'; // дальше — продолжение, пока человек сам не включит VPN или Авто
      this.auto.start(kind);
    } else if (!want && this.auto.running) {
      this.auto.stop();
    }
  }

  // #autoReplaced — текущий сервер пропал (из подписки или его удалили) в режиме Авто.
  async #autoReplaced(gone, reason) {
    if (this.auto.running) {
      this.auto.replaced(gone, reason).catch(() => {});
      return;
    }
    // Авто включён, но сейчас не работает (VPN выключен): лучший кандидат по прошлым пингам, без замеров.
    const st = normalize(await this.store.get());
    if (!st.autoServer) return;
    const { candidates } = autoCandidates(st, this.autoBad);
    const best = st.servers.filter((s) => candidates.includes(s.id) && s.lastPingMs > 0).sort((a, b) => a.lastPingMs - b.lastPingMs)[0];
    if (best && best.id !== st.currentServerId) {
      await this.#mutate(() => ({ currentServerId: best.id }));
      await this.reconcile();
    }
  }

  // #autoReport — для отчёта «Сообщить об ошибке»: что сейчас с Авто (без адресов и ссылок).
  async #autoReport() {
    const st = normalize(await this.store.get());
    const { candidates, others } = autoCandidates(st, this.autoBad);
    const m = this.auto.mem;
    return {
      on: st.autoServer,
      running: this.auto.running,
      phase: m.phase,
      mode: m.mode,
      ms: m.ms || null,
      candidates: candidates.length,
      favorites: others.length > 0,
      fails: m.fails,
      lastSwitch: m.lastSwitch || null,
      switchesLastHour: m.quality.length,
    };
  }

  // requestError — запрос сайта не прошёл (webRequest.onErrorOccurred: есть, только если человек дал
  // разрешение видеть запросы вкладок). Когда за живым ядром пропал сервер, chrome.proxy.onProxyError
  // не приходит (проверено, SPEC-AUTO.md 5.9), а ошибка соединения у запроса приходит: Авто проверит
  // текущий сервер сразу. Чаще раза в signalGapMs внеочередной проверки нет.
  requestError(d) {
    if (this.auto.running && REQUEST_ERRORS.has(d?.error)) this.auto.signal();
  }

  // #mutate — изменения хранилища по одному: прочитать → поправить → записать.
  #mutate(fn) {
    const job = this.writes.then(async () => {
      const patch = await fn(normalize(await this.store.get()));
      if (patch) await this.store.set(patch);
    });
    this.writes = job.catch(() => {});
    return job;
  }

  async #status(patch) {
    if ((patch.state === 'on' || patch.state === 'rules') && this.st?.state !== patch.state) this.readyAt = this.now();
    this.st = { ...(this.st || {}), ...patch, at: this.now() };
    await this.store.setSession({ status: this.st });
    this.#icon();
  }

  // #icon — значок на панели (SPEC 3.5): серый — выключено, зелёный — VPN включён, жёлтый —
  // работают только правила, красный «!» — ошибка (в том числе ошибка прокси за последние 15 с).
  #icon() {
    if (!this.ui || !this.st) return;
    const s = this.st;
    // Ошибки в первые 3 с после запуска ядра — ожидаемые: PAC ставится раньше ядра (защита от утечки).
    const proxyErr = s.proxyError?.fatal && this.now() - s.proxyError.at < 15000 && s.proxyError.at > this.readyAt + 3000
      && (s.state === 'on' || s.state === 'rules');
    let state = 'off';
    let title = t('icon.off');
    if (s.conflict) [state, title] = ['error', t(s.control === 'not_controllable' ? 'icon.policy' : 'icon.conflict')];
    else if (s.state === 'error') [state, title] = ['error', t('icon.error', { error: s.message })];
    else if (proxyErr) [state, title] = ['error', t('icon.proxyError', { error: s.proxyError.error })];
    else if (s.state === 'on' || s.state === 'connecting') [state, title] = ['on', t(s.state === 'on' ? 'icon.on' : 'icon.connecting')];
    else if (s.state === 'rules') [state, title] = ['rules', t('icon.rules')];
    // VPN включён, а сервера нет — ошибка, значок красный при любой настройке «Если сервер недоступен».
    else if (s.state === 'no_server') [state, title] = ['error', t(s.blocked ? 'icon.noServer' : 'icon.noServer.direct')];
    if (state + title === this.iconKey) return;
    this.iconKey = state + title;
    Promise.resolve(this.ui.setIcon(state, title)).catch(() => {});
  }

  // #watch — пока ядро нужно: держать компаньон, проверять его каждые 20 с, будить фон сторожем.
  #watch(on) {
    if (on) {
      this.host.setKeepAlive(true);
      this.heartbeat ??= this.timers.setInterval(() => this.#beat(), HEARTBEAT_MS);
      if (this.alarmOn !== true) {
        this.alarmOn = true;
        this.alarms.start();
      }
      return;
    }
    this.host.setKeepAlive(false);
    if (this.heartbeat) this.timers.clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.attempt = 0;
    if (this.alarmOn !== false) {
      this.alarmOn = false;
      this.alarms.stop();
    }
  }

  // #beat — heartbeat: компаньон завис (не ответил за 5 с) или ядро упало — восстановить.
  async #beat() {
    if (!this.wanted || this.running) return;
    try {
      const st = await this.host.request('status', {}, 5000);
      if (!st.running) this.reconcile();
    } catch (e) {
      if (e.code === 'TIMEOUT') this.host.disconnect();
      this.reconcile();
    }
  }

  #hostLost(err) {
    this.coreStarted = false;
    if (!this.wanted) return;
    const restarting = err.code === 'HOST_EXITED' || err.code === 'HOST_DISCONNECTED';
    if (this.vpnOn || this.rulesOnly) this.#status(restarting
      ? { state: 'connecting', code: err.code, message: t('status.hostRestarting') }
      : { state: 'error', code: err.code, message: err.message });
    this.#retry();
  }

  // #retry — переподключение с паузой: 1, 3, 10, потом каждые 30 с.
  #retry() {
    this.timers.clearTimeout(this.retryTimer);
    const delay = RECONNECT_DELAYS[Math.min(this.attempt, RECONNECT_DELAYS.length - 1)];
    this.attempt++;
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      if (this.wanted) this.reconcile();
    }, delay);
  }
}

// autoCandidates — кандидаты Авто: избранные (если есть) или все, без серверов, которые ядро не
// запустит; others — остальные серверы (к ним Авто идёт, только если кандидаты молчат).
export function autoCandidates(st, bad = new Set()) {
  const usable = st.servers.filter((s) => !bad.has(s.id));
  const fav = new Set(st.favorites);
  const favs = usable.filter((s) => fav.has(s.key)).map((s) => s.id);
  const all = usable.map((s) => s.id);
  return favs.length ? { candidates: favs, others: all.filter((id) => !favs.includes(id)) } : { candidates: all, others: [] };
}

// Ошибки соединения у запросов сайтов, по которым Авто проверяет сервер сразу (requestError).
const REQUEST_ERRORS = new Set(['net::ERR_SOCKS_CONNECTION_FAILED', 'net::ERR_EMPTY_RESPONSE', 'net::ERR_CONNECTION_RESET',
  'net::ERR_CONNECTION_CLOSED', 'net::ERR_CONNECTION_FAILED', 'net::ERR_TIMED_OUT', 'net::ERR_CONNECTION_TIMED_OUT',
  'net::ERR_PROXY_CONNECTION_FAILED', 'net::ERR_TUNNEL_CONNECTION_FAILED']);

// Пинг не вышел не по вине сервера: его нет в ядре или до самого ядра не достучались.
const AUTO_SKIP = new Set(['ping_not_in_core', 'ping_core_port']);

function coded(code, message) {
  return Object.assign(new Error(message), { code });
}

// pingFailure — почему сервер не ответил на пинг:
//   error  — причина на языке окна;
//   reason — код фразы компаньона (ping_no_response, ping_no_response_udp…) или null;
//   text, phrase — что записать в хранилище: текст компаньона как есть (его покажут и прежние
//            версии расширения) и фразу (по ней причина видна на любом языке, lib/hostmsg.js).
// Компаньон ничего не сказал — «нет ответа» (как записывало расширение до 1.2.0).
function pingFailure(r) {
  if (!r?.error) return { error: t('common.noAnswer'), reason: null, text: NO_ANSWER, phrase: null };
  const phrase = hostPhrase(r, r.error);
  return { error: hostText(r, r.error), reason: phrase?.msg ?? null, text: r.error, phrase };
}

// Допустимые значения настроек (SPEC 3.6).
const SETTING_CHECKS = {
  rulesWhenOff: (v) => typeof v === 'boolean',
  autoSiteDomains: (v) => typeof v === 'boolean',
  siteDomainsAsked: (v) => typeof v === 'boolean',
  ruDirect: (v) => typeof v === 'boolean',
  onFailure: (v) => v === 'block' || v === 'direct',
  webrtcProtection: (v) => typeof v === 'boolean',
  webrtcRules: (v) => typeof v === 'boolean',
  autoConnect: (v) => v === 'restore' || v === 'off',
  portRangeStart: (v) => Number.isInteger(v) && v >= 1024 && v + PORT_RANGE - 1 <= 65535,
  subscriptionUA: (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200,
  subscriptionIntervalHours: (v) => Number.isInteger(v) && v >= 1 && v <= 168,
  logLevel: (v) => ['trace', 'debug', 'info', 'warn', 'error'].includes(v),
  design: (v) => v === 'lcd' || v === 'classic',
  theme: (v) => v === 'system' || v === 'light' || v === 'dark',
  themeLcd: (v) => v === 'system' || v === 'light' || v === 'dark',
  language: (v) => LANGUAGE_SETTINGS.includes(v),
};

export function validSetting(key, value) {
  return Object.hasOwn(SETTING_CHECKS, key) && SETTING_CHECKS[key](value);
}

// reassignPorts — серверам по порядку порты из нового диапазона.
function reassignPorts(servers, start) {
  const out = [];
  for (const s of servers) {
    const localPort = freePort(out, start);
    if (localPort === null) throw coded('NO_PORTS', t('err.NO_PORTS'));
    out.push({ ...s, localPort });
  }
  return out;
}
