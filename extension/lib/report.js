// Отчёт для отладки: кнопка «Скопировать отчёт для отладки» на экране «Диагностика».
//
// Отчёт прикладывают к вопросу в Issues, то есть показывают всем. Поэтому scrubReport прячет в нём
// всё, по чему можно узнать серверы, подписку, сайты и компьютер человека: ссылки серверов, uuid,
// адреса и порты, домены, IP и путь с именем пользователя Windows. Остаются имена серверов и
// подписок, настройки, версии и журналы: без них по отчёту не понять, что сломалось.

import { PROTOCOLS, fmtDate, pingError, securityText } from './format.js';
import { language, t } from './i18n.js';
import { hostText } from './hostmsg.js';

// serverKind — вид сервера без адреса и порта: «VLESS · tcp · Reality», у серверов Xray — «· Xray».
export function serverKind(s) {
  return [PROTOCOLS[s.protocol] || s.protocol, s.transport, securityText(s.security), s.core === 'xray' && 'Xray'].filter(Boolean).join(' · ');
}

// buildReport — текст отчёта нового окна. st — хранилище (normalize), last — ответ diagnostics,
// env — что знает только окно: { now, version, id, userAgent, uiLanguage }.
export function buildReport(st, last, env) {
  const { hello, core, status, logs, events } = last;
  const coreError = (e) => (e ? hostText(e, e.message) : '');
  const lines = [
    t('report.head'),
    t('report.time', { v: fmtDate(env.now) }),
    t('report.ext', { version: env.version, id: env.id }),
    t('report.browser', { v: env.userAgent }),
    t('report.language', { v: `${language()} (${st.settings.language}), Chrome ${env.uiLanguage}` }),
    t('report.host', { v: hello.error ? t('report.error', { error: hello.error }) : `${hello.hostVersion}, sing-box ${hello.singboxVersion || coreError(hello.singboxError)}, Xray ${hello.xrayVersion || coreError(hello.xrayError) || '—'}` }),
    t('report.core', { v: JSON.stringify(core) }),
    t('report.status', { v: JSON.stringify(status) }),
    t('report.settings', { v: JSON.stringify(st.settings) }),
    t('report.vpn', { enabled: st.enabled, server: st.currentServerId }),
    t('report.auto', { v: JSON.stringify(last.auto ?? { on: st.autoServer }) }),
    t('report.servers', { n: st.servers.length }),
    ...st.servers.map((s) => `  ${[s.id, s.name, serverKind(s), t('report.localPort', { port: s.localPort }), s.subscriptionId && t('report.sub', { id: s.subscriptionId }),
      s.lastPingMs ? t('fmt.ms', { ms: s.lastPingMs }) : pingError(s)].filter(Boolean).join(' · ')}`),
    t('report.subs', { n: st.subscriptions.length }),
    ...st.subscriptions.map((x) => `  ${[x.id, x.name, x.updatedAt ? fmtDate(x.updatedAt) : t('report.sub.never'), x.device && t('report.sub.device'),
      x.lastError && t('report.error', { error: hostText(x.lastErrorMsg, x.lastError) })].filter(Boolean).join(' · ')}`),
    t('report.rules', {
      all: st.rules.length, direct: st.rules.filter((r) => r.action === 'direct').length,
      proxy: st.rules.filter((r) => r.action === 'proxy').length, off: st.rules.filter((r) => !r.enabled).length,
    }),
    t('report.favs', { n: st.favorites.length }),
    t('report.events'),
    ...(events || []).slice(-30).map((e) => `  ${fmtDate(e.at)} ${e.level} ${e.text}`),
    `${t('diag.log.host')}:`,
    logs.host || logs.error || '',
    `${t('diag.log.singbox')}:`,
    logs.singbox || '',
    `${t('diag.log.xray')}:`,
    logs.xray || '',
  ];
  return scrubReport(lines.join('\n'));
}

// Служебные адреса Waysplit: замер, «Мой IP», страница проекта и магазин. Их серверы ничего не
// говорят о человеке, а без них журнал не понять.
const OUR_HOSTS = new Set(['www.gstatic.com', 'api.ipify.org', 'github.com', 'jacks553.github.io', 'chromewebstore.google.com']);
// Известные пути служебных адресов: замер и страницы проекта (репозиторий и сайт). Другой путь на
// тех же серверах («github.com/имя/репозиторий», чужое расширение в магазине) говорит о человеке.
const OUR_PATHS = {
  'www.gstatic.com': /^\/generate_204$/,
  'github.com': /^\/jacks553\/waysplit(?:\/.*)?$/i,
  'jacks553.github.io': /^\/waysplit(?:\/.*)?$/i,
};

// ourRest — путь служебного адреса для отчёта: известный путь (и пустой) остаётся, запрос и якорь
// прячутся («?…», «#…»); любой другой путь — «/…». Знаки препинания после пути — из текста журнала.
function ourRest(host, rest) {
  const [, path, query, hash] = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(rest);
  const bare = path.replace(/[.,:;!)]+$/, '');
  if (bare !== '' && bare !== '/' && !OUR_PATHS[host]?.test(bare)) return '/…';
  return `${path}${query ? '?…' : ''}${hash ? '#…' : ''}`;
}

// Окончания имён файлов: «config.json», «sing-box.exe», «main.go» похожи на домены, но это файлы.
// «sing-box.pid», «host.log.old», «geoip.dat», «geosite-ru.srs» пишут ядра и компаньон.
const FILE_EXT = new Set(['json', 'js', 'exe', 'log', 'txt', 'dll', 'go', 'ps1', 'cmd', 'html', 'zip', 'pid', 'old', 'dat', 'db', 'srs', 'yaml', 'yml']);
// Свои адреса компьютера: локальные порты ядра нужны для отладки и никого не выдают.
const LOCAL = new Set(['127.0.0.1', '0.0.0.0', 'localhost', '::1', '::']);

const LINK_RE = /\b(vless|vmess|trojan|ss|hysteria2|hy2|tuic):\/\/\S+/gi;
// Адрес http(s): схема, «логин:пароль@», сервер (IPv6 в скобках), порт, путь с запросом.
// Кавычки в регулярных выражениях — как \x22 и \x27: так их не путает проверка русского текста в коде.
const URL_RE = /\b(https?):\/\/(?:[^\s/?#@\x22\x27<>]*@)?(\[[0-9a-f:.]+\]|[^\s/?#:\x22\x27<>[\]]+)(:\d{1,5})?([^\s\x22\x27<>«»]*)/gi;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
// C:\Users\<имя>: и с прямыми слешами, и с двойными обратными (путь внутри JSON). Имя (и с пробелом) —
// до слеша, кавычки, двоеточия или конца строки; слеш после имени, если он есть, — вторая группа.
const USER_DIR_RE = /\b[a-z]:(?:\\{1,2}|\/)users(?:\\{1,2}|\/)([^\\/\r\n\x22\x27<>:|*?]+)([\\/])?/giu;
const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
// IPv4 с портом. Перед адресом не буква и не цифра. «Chrome/131.0.0.0», «Edg/131.0.2903.86» — версии
// (слово с большой буквы и «/»), а не адреса; «udp/8.8.8.8» и «//1.2.3.4» — адреса.
const IPV4_RE = new RegExp(`(?<![\\p{L}\\p{N}_.])(?<!\\p{Lu}[\\p{L}\\p{N}_-]*\\/)(${OCTET}(?:\\.${OCTET}){3})(?!\\.?\\d)(:\\d{1,5}(?!\\d))?`, 'gu');
const IPV6_BRACKETS_RE = /\[([0-9a-f.]*:[0-9a-f.]*:[0-9a-f:.]*)\](:\d{1,5}(?!\d))?/gi;
const IPV6_RE = /(?<![\p{L}\p{N}_:.[-])((?:[0-9a-f]{0,4}:){2,7}(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{0,4}))(?![\p{L}\p{N}_:-]|\.\d)/giu;
// Метка домена: буквы, цифры, «-» и «_» («_» бывает в именах серверов и в «_xmpp._tcp»).
const LABEL = '[\\p{L}\\p{N}_](?:[\\p{L}\\p{N}_-]{0,61}[\\p{L}\\p{N}_])?';
// Домен (и с кириллицей): метки через точку, в конце — зона из букв от 2 знаков или punycode.
// Перед доменом не метка и не одиночная точка: домен прячется целиком, а не с середины. Многоточие
// перед ним («Подключение...example.com») — можно. После — не «(»: «main.main()» — функция Go.
const DOMAIN_RE = new RegExp(`(?<![\\p{L}\\p{N}_-])(?<!(?<!\\.)\\.)((?:${LABEL}\\.)+(?:\\p{L}{2,63}|xn--[a-z0-9-]{1,59}))(?![\\p{L}\\p{N}_(-])(:\\d{1,5}(?!\\d))?`, 'giu');

// isIPv6 — похоже ли на адрес IPv6, а не на время «17:53:23»: есть «::», или групп 4 и больше,
// или есть буква a–f.
function isIPv6(v) {
  if (!/[0-9a-f]/i.test(v) || /:::/.test(v)) return false;
  const doubles = (v.match(/::/g) || []).length;
  const parts = v.split(':');
  if (doubles > 1 || (!doubles && parts.some((p) => p === ''))) return false;
  return doubles === 1 || parts.length >= 4 || /[a-f]/i.test(v);
}

// hideUserDir — C:\Users\<имя> → %USERPROFILE%. Где после имени идёт слеш, имя видно целиком, и с
// пробелом. Где путь кончается на имени, за ним может идти и фамилия, и обычный текст: имя, известное
// по другим путям, прячется точно, а незнакомое — до конца строки. Лишнее спрятать лучше, чем фамилию.
function hideUserDir(text) {
  const known = [...new Set([...text.matchAll(USER_DIR_RE)].filter((m) => m[2]).map((m) => m[1]))].sort((a, b) => b.length - a.length);
  return text.replace(USER_DIR_RE, (all, name, slash) => {
    if (slash) return `%USERPROFILE%${slash}`;
    const k = known.find((n) => name.startsWith(n));
    return `%USERPROFILE%${k ? name.slice(k.length) : ''}`;
  });
}

// scrubReport — текст отчёта без того, что выдаёт серверы, подписку, сайты и компьютер. Одинаковое
// значение получает одну и ту же метку ([host1], [ip1], [uuid1]): по журналу всё ещё видно, что
// это один и тот же сайт или сервер. Порт после спрятанного адреса прячется вместе с ним.
export function scrubReport(text) {
  const labels = new Map();
  const counts = { host: 0, ip: 0, uuid: 0 };
  const mark = (kind, value) => {
    const key = `${kind} ${value.toLowerCase()}`;
    if (!labels.has(key)) labels.set(key, `[${kind}${++counts[kind]}]`);
    return labels.get(key);
  };
  const markAddress = (host) => {
    const bare = host.replace(/^\[|\]$/g, '');
    return mark(bare.includes(':') || /^\d+(\.\d+){3}$/.test(bare) ? 'ip' : 'host', bare);
  };
  const text2 = String(text ?? '')
    .replace(LINK_RE, '$1://***')
    // Путь и запрос адреса (там бывает ключ подписки) не показываются. Служебные адреса — с сервером,
    // путь — только известный (ourRest); свои адреса компьютера — как есть.
    .replace(URL_RE, (all, scheme, host, port = '', rest) => {
      const h = host.toLowerCase();
      if (LOCAL.has(h.replace(/^\[|\]$/g, ''))) return `${scheme}://${host}${port}${rest}`;
      if (OUR_HOSTS.has(h)) return `${scheme}://${host}${port}${ourRest(h, rest)}`;
      return `${scheme}://${markAddress(host)}${rest ? '/…' : ''}`;
    })
    .replace(UUID_RE, (u) => mark('uuid', u));
  return hideUserDir(text2)
    .replace(IPV6_BRACKETS_RE, (all, ip) => (LOCAL.has(ip.toLowerCase()) ? all : mark('ip', ip)))
    .replace(IPV6_RE, (all, ip) => (LOCAL.has(ip.toLowerCase()) || !isIPv6(ip) ? all : mark('ip', ip)))
    .replace(IPV4_RE, (all, ip) => (LOCAL.has(ip) ? all : mark('ip', ip)))
    .replace(DOMAIN_RE, (all, host) => {
      const h = host.toLowerCase();
      if (OUR_HOSTS.has(h) || FILE_EXT.has(h.slice(h.lastIndexOf('.') + 1))) return all;
      return mark('host', host);
    });
}
