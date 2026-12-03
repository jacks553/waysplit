// Модель данных в chrome.storage.local (SPEC, раздел 4). Секреты (ссылки серверов) — только
// в local, не в sync. Пишет в хранилище только фоновая часть; окна читают и шлют ей команды.

const SCHEMA_VERSION = 1;
export const PORT_RANGE = 199; // 27101–27299 при начале по умолчанию

export const DEFAULT_SETTINGS = {
  rulesWhenOff: true,
  // «Домены сайта» (lib/sitedomains.js): автосбор для правил «через VPN» и спрашивали ли уже
  // разрешение Chrome видеть запросы вкладок (спрашиваем один раз).
  autoSiteDomains: true,
  siteDomainsAsked: false,
  // «Российские сайты — без VPN»: домены набора «Российские сайты без VPN» (lib/domain-sets.json)
  // идут напрямую, даже когда VPN включён. Это настройка, а не правила: правила пользователя важнее.
  ruDirect: false,
  onFailure: 'block', // сервер недоступен: 'block' — не открывать сайт, 'direct' — напрямую
  webrtcProtection: true,
  // Защита WebRTC и в режиме «только правила» (VPN выключен, работают правила «через VPN»). Политика
  // WebRTC одна на весь Chrome: звонки на остальных сайтах тогда могут работать хуже, поэтому по
  // желанию и изначально выключена. В копиях без этой настройки — выключена.
  webrtcRules: false,
  autoConnect: 'restore', // при запуске Chrome: 'restore' — как было, 'off' — выключено
  portRangeStart: 27101,
  subscriptionUA: 'v2rayN/7.0',
  subscriptionIntervalHours: 12, // как часто обновлять подписки (если сервер подписки не сказал сам)
  logLevel: 'warn',
  // Оформление окна (lib/design.js): 'lcd' — новое, «кнопочный телефон»; 'classic' — окно версии 1.2.1.
  design: 'lcd',
  // Тема у каждого оформления своя. theme — классического окна (изначально как в системе),
  // themeLcd — нового окна и страницы «Начало работы» (изначально тёмная; у тех, кто раньше сам
  // выбрал светлую, — светлая: это решает Controller.init).
  theme: 'system',
  themeLcd: 'dark',
  // Язык окна и сообщений (lib/i18n.js): 'auto' — как в Chrome (русский при русском Chrome, иначе
  // английский) или код языка: 'ru', 'en'. У тех, кто обновился с версии без этой настройки,
  // остаётся русский — это решает Controller.init.
  language: 'auto',
};

// normalize дополняет сохранённое значениями по умолчанию (новые поля не ломают старые данные).
export function normalize(raw = {}) {
  return {
    schemaVersion: raw.schemaVersion ?? SCHEMA_VERSION,
    enabled: raw.enabled === true,
    currentServerId: raw.currentServerId ?? null,
    // autoServer — режим «Авто» (SPEC-AUTO.md): текущий сервер выбирает Waysplit. Нет поля — выключен
    // (у тех, кто обновился); новая установка получает true (Controller.init).
    autoServer: raw.autoServer === true,
    servers: Array.isArray(raw.servers) ? raw.servers : [],
    subscriptions: Array.isArray(raw.subscriptions) ? raw.subscriptions : [],
    // У правил из версии 1.0.0 «доменов сайта» нет — пустые списки.
    rules: (Array.isArray(raw.rules) ? raw.rules : []).map((r) => ({
      ...r,
      siteDomains: Array.isArray(r.siteDomains) ? r.siteDomains : [],
      siteDomainsRemoved: Array.isArray(r.siteDomainsRemoved) ? r.siteDomainsRemoved : [],
    })),
    // siteSetsApplied — правилам из прежней версии уже привязаны домены их наборов (один раз,
    // Controller.init).
    siteSetsApplied: raw.siteSetsApplied === true,
    // favorites — избранные серверы (звёздочки в окне, SPEC-POPUP.md): по key сервера, а не по id —
    // key не меняется при обновлении подписки и при повторном добавлении той же ссылки.
    favorites: Array.isArray(raw.favorites) ? raw.favorites.filter((k) => typeof k === 'string') : [],
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) },
  };
}

// freePort — первый свободный локальный порт из диапазона; null — диапазон занят целиком.
export function freePort(servers, start = DEFAULT_SETTINGS.portRangeStart) {
  const used = new Set(servers.map((s) => s.localPort));
  for (let p = start; p < start + PORT_RANGE && p <= 65535; p++) {
    if (!used.has(p)) return p;
  }
  return null;
}

// newId — короткий id вида s_ab12 (сервер) или r_ab12 (правило), не совпадающий с имеющимися.
export function newId(items, prefix = 's_', random = Math.random) {
  return idMaker(new Set(items.map((x) => x.id)), prefix, random)();
}

// idMaker — newId для пачки: used — занятые id (Set), выданный id сразу добавляется в него.
// При импорте тысяч правил newId на каждое собирал бы занятые заново: время росло бы как квадрат.
export function idMaker(used, prefix = 's_', random = Math.random) {
  return () => {
    for (;;) {
      const id = prefix + Math.floor(random() * 36 ** 4).toString(36).padStart(4, '0');
      if (!used.has(id)) {
        used.add(id);
        return id;
      }
    }
  };
}
