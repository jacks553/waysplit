// Подписи для окна и настроек: протокол, защита, адрес, пинг. Тексты — из словаря (lib/i18n.js).

import { t } from './i18n.js';
import { NO_ANSWER } from './i18n/legacy.js';
import { toUnicode } from './domains.js';
import { hostPhrase, hostText } from './hostmsg.js';

export const PROTOCOLS = { vless: 'VLESS', hysteria2: 'HY2' };
const SECURITY = { tls: 'TLS', reality: 'Reality' };

// securityText — «TLS», «Reality», «без TLS».
export const securityText = (security) => (security === 'none' ? t('fmt.noTls') : SECURITY[security] || security);

// hostPort — «адрес:порт», IPv6 в квадратных скобках.
export function hostPort(s) {
  return s.address.includes(':') ? `[${s.address}]:${s.port}` : `${s.address}:${s.port}`;
}

// serverMeta — «VLESS · Reality · nl1.example.com:443». У серверов, которые запускает Xray
// (XHTTP, VLESS Encryption — SPEC-XRAY.md), в конце — «Xray».
export function serverMeta(s) {
  const parts = [PROTOCOLS[s.protocol] || s.protocol, securityText(s.security), hostPort(s)];
  if (s.core === 'xray') parts.push('Xray');
  return parts.join(' · ');
}

// pingReason — код фразы, почему сервер не ответил на пинг (ping_no_response…): записанной
// вместе с ошибкой (lastPingMsg) или узнанной по тексту старого компаньона; незнакома — пусто.
export const pingReason = (s) => (s?.lastPingError ? hostPhrase(s.lastPingMsg, s.lastPingError)?.msg || '' : '');

// pingError — почему сервер не ответил, на языке окна: по фразе, а если она незнакома — текст,
// как он записан.
export function pingError(s) {
  if (!s?.lastPingError) return '';
  if (!s.lastPingMsg && s.lastPingError === NO_ANSWER) return t('common.noAnswer');
  return hostText(s.lastPingMsg, s.lastPingError);
}

// subError — почему подписка не скачалась, на языке окна ('' — скачалась).
export const subError = (sub) => (sub?.lastError ? hostText(sub.lastErrorMsg, sub.lastError) : '');

// pingBars — полоски задержки в окне (SPEC-POPUP.md): n от 1 до 4 (больше — лучше), 0 — нет ответа,
// -1 — ещё не меряли. Пинг меряется запросом через сам сервер (соединение, TLS, ответ сайта),
// поэтому 400–800 мс — обычное дело: до 600 мс — 4 полоски, до 1000 — 3, до 1600 — 2, дольше — 1.
export function pingBars(s) {
  if (s?.lastPingMs > 0) {
    const ms = s.lastPingMs;
    return { n: ms < 600 ? 4 : ms < 1000 ? 3 : ms < 1600 ? 2 : 1, title: t('fmt.ms', { ms }) };
  }
  if (s?.lastPingError) return { n: 0, title: t('fmt.ping.failed', { error: pingError(s) }) };
  return { n: -1, title: t('fmt.ping.never') };
}

// splitFlag — флаг страны из имени сервера: «🇳🇱 Амстердам» → { flag: '🇳🇱', name: 'Амстердам' }.
// Флаг в середине имени остаётся в имени; нет флага — flag пустой.
export function splitFlag(name) {
  const text = String(name ?? '');
  const lead = /^\s*(\p{Regional_Indicator}{2})\s*/u.exec(text);
  if (lead) return { flag: lead[1], name: text.slice(lead[0].length).trim() || text.trim() };
  const any = /\p{Regional_Indicator}{2}/u.exec(text);
  return { flag: any ? any[0] : '', name: text.trim() };
}

// countryCode — две буквы страны из флага-эмодзи в имени сервера: «🇳🇱 Амстердам» → «NL»; флага нет — ''.
export function countryCode(name) {
  const { flag } = splitFlag(name);
  return flag ? [...flag].map((ch) => String.fromCharCode(ch.codePointAt(0) - 0x1f1e6 + 65)).join('') : '';
}

// shownName — имя сервера, как оно пишется в тексте, метках, выпадающих списках и сообщениях: без
// флага, перед именем — код страны буквами («NL Амстердам»). Флага нет — имя как есть.
export function shownName(name) {
  const code = countryCode(name);
  return code ? `${code} ${splitFlag(name).name}` : String(name ?? '').trim();
}

// noFlags — любой текст без флагов-эмодзи: каждый флаг заменён кодом страны. Для текстов, которые
// приходят готовыми (сообщения фона, журнал событий): в них имя сервера стоит как записано.
export function noFlags(text) {
  return String(text ?? '').replace(/(\p{Regional_Indicator}{2})[ \t]*/gu, (_all, flag) => `${countryCode(flag)} `);
}

// PING_FRESH_MS — сколько пинг сервера считается свежим: моложе — окно расширения не меряет его
// заново при каждом открытии (меньше запросов через сервер; число в статусе — не старше минуты).
export const PING_FRESH_MS = 60_000;

// freshPing — последний пинг сервера, если он моложе PING_FRESH_MS: { ms } или { error }; иначе null.
export function freshPing(s, now = Date.now()) {
  if (!s?.lastPingAt || now - s.lastPingAt >= PING_FRESH_MS || now < s.lastPingAt) return null;
  if (s.lastPingMs > 0) return { ms: s.lastPingMs, error: '' };
  if (s.lastPingError) return { ms: null, error: pingError(s) };
  return null;
}

// webrtcWarnShown — показать ли на Главной «Защита WebRTC не включилась»: фон хотел поставить защиту
// (status.webrtcWant: VPN включён, работают правила «через VPN» или VPN включён без сервера), а ею
// управляет другое расширение или политика компьютера.
// autoKeyView — клавиша «Авто» на корпусе (STYLE.md): включена, пока Авто включён; без серверов
// недоступна.
export const autoKeyView = (view) => ({ checked: !!view?.autoServer, disabled: !(view?.servers?.length > 0) });

// autoKeyToast — сообщение внизу после нажатия клавиши «Авто»: включил — что делает Авто; выключил —
// какой сервер остаётся (без флага).
export function autoKeyToast(on, server, t) {
  if (on) return t('auto.key.on');
  return server ? t('auto.key.off', { server: shownName(server.name) }) : t('auto.key.offNone');
}

export const webrtcWarnShown = (st) => !!st?.webrtcWant && (st.webrtc === 'other' || st.webrtc === 'blocked');

// matches — поиск по имени и адресу без учёта регистра.
export function matches(s, query) {
  const q = query.trim().toLowerCase();
  return !q || s.name.toLowerCase().includes(q) || s.address.toLowerCase().includes(q);
}

// send — команда фоновой части. Ошибки приходят в виде { ok: false, error: { code, message } }.
export async function send(msg) {
  try {
    return await chrome.runtime.sendMessage(msg);
  } catch (e) {
    return { ok: false, error: { code: 'NO_BACKGROUND', message: t('err.NO_BACKGROUND', { error: e.message }) } };
  }
}

// Действие правила в выпадающем списке: 'direct', 'proxy:' (текущий сервер), 'proxy:<id сервера>'.
export const parseAction = (v) => (v === 'direct' ? { action: 'direct', serverId: null } : { action: 'proxy', serverId: v.slice(6) || null });

// fillActions — варианты «Без VPN», «Через VPN — текущий сервер», «Через VPN — <сервер>».
// nameOf — как показать имя сервера: по умолчанию как записано (с флагом — классическое окно);
// новое окно передаёт shownName: код страны буквами.
export function fillActions(select, servers, value, nameOf = (name) => name) {
  const opt = (v, text) => Object.assign(document.createElement('option'), { value: v, textContent: text });
  select.replaceChildren(
    opt('direct', t('action.direct')),
    opt('proxy:', t('action.proxyCurrent')),
    ...servers.map((s) => opt(`proxy:${s.id}`, t('action.proxyServer', { server: nameOf(s.name) }))),
  );
  select.value = [...select.options].some((o) => o.value === value) ? value : 'proxy:';
}

// urlHost — сервер из адреса подписки без секретов: «sub.example.com», '' — не http(s) или не адрес.
// Разбор через URL отбрасывает «логин:пароль@», путь, запрос и якорь. Имя сервера обрезается
// на первом знаке, которого не бывает в имени сервера: «sub.example.com;ключ» → «sub.example.com»
// («_» в имени бывает, его не режем). URL отдаёт кириллицу в punycode, а человек вводил
// «пример.рф»: показываем буквами, как в правилах. Режем после декодирования: «com;ключ» URL
// превращает в одну метку punycode, и обрезанная до декодирования она стала бы мусором.
export function urlHost(u) {
  let url;
  try {
    url = new URL(String(u ?? ''));
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  if (url.hostname.startsWith('[')) return url.hostname;
  return /^[\p{L}\p{N}\p{M}_.-]*/u.exec(toUnicode(url.hostname))[0];
}

// maskUrl — адрес подписки без секретной части: https://sub.example.com/… (сервер — urlHost).
export function maskUrl(u) {
  const host = urlHost(u);
  if (!host) return '***';
  const url = new URL(String(u));
  return `${url.protocol}//${host}${url.port ? `:${url.port}` : ''}/…`;
}

// NAME_BREAKS — переводы строки: \t \n \v \f \r, NEL, U+2028, U+2029; в имени они становятся пробелом.
// NAME_JUNK — остальные управляющие символы (C0, DEL, C1) и знаки направления текста: ALM, LRM,
// RLM, U+202A–U+202E, U+2066–U+2069; они убираются. Как CleanName у компаньона (hostlog).
const NAME_BREAKS = /[\t-\r\x85\u2028\u2029]/g;
const NAME_JUNK = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

// cleanName — имя из чужих данных (резервная копия, название подписки от провайдера): строка
// без управляющих символов и знаков направления текста, до 100 знаков, как при переименовании.
// Перевод строки в имени подделал бы строку журнала, знаки направления разворачивают текст в окне.
// Не строка — ''. Знаки считаются по символам: обрезка не рвёт эмодзи пополам.
export function cleanName(v) {
  if (typeof v !== 'string') return '';
  return [...v.replace(NAME_BREAKS, ' ').replace(NAME_JUNK, '').trim()].slice(0, 100).join('').trim();
}

// MAX_FILE_BYTES — предел файла резервной копии и файла правил. Своя копия весит килобайты;
// файл в сотни мегабайт окно читало бы целиком в память и разбирало бы минутами.
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

// readJsonFile — файл копии или правил из <input type="file">: { data } или { error } с текстом
// сообщения. Файл больше MAX_FILE_BYTES не читается.
export async function readJsonFile(file) {
  if (file.size > MAX_FILE_BYTES) return { error: t('file.tooBig') };
  try {
    return { data: JSON.parse(await file.text()) };
  } catch {
    return { error: t('file.notJson') };
  }
}

// fmtBytes — «12,3 ГБ» / «512 МБ».
export function fmtBytes(n) {
  if (n >= 1 << 30) return t('fmt.gb', { n: (n / (1 << 30)).toFixed(1).replace('.', t('fmt.decimal')) });
  return t('fmt.mb', { n: Math.round(n / (1 << 20)) });
}

// fmtUptime — сколько работает ядро (секунды от компаньона): «меньше минуты», «12 мин», «3 ч 5 мин»;
// нет числа — «—».
export function fmtUptime(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '—';
  if (sec < 60) return t('fmt.uptime.lessMinute');
  const min = Math.floor(sec / 60);
  return min < 60 ? t('fmt.uptime.min', { min }) : t('fmt.uptime.hours', { h: Math.floor(min / 60), min: min % 60 });
}

// coreText — состояние ядра для диагностики; idle — что сказать, если оно не запущено и ошибки нет.
// Компаньон отдаёт uptime в секундах и ports — локальные порты серверов этого ядра; чего нет — «—».
export function coreText(c, idle = t('fmt.core.idle')) {
  if (!c) return '—';
  if (c.running) return t('fmt.core.running', { pid: c.pid ?? '—', uptime: fmtUptime(c.uptime), ports: Array.isArray(c.ports) ? c.ports.length : '—' });
  return c.lastError ? t('fmt.core.failed', { error: hostText(c.lastErrorMsg, c.lastError) }) : idle;
}

// fmtDate — «07.11.2026 14:20» (или без времени); порядок частей — из словаря.
export function fmtDate(ms, withTime = true) {
  const d = new Date(ms);
  const p = (x) => String(x).padStart(2, '0');
  return t(withTime ? 'fmt.dateTime' : 'fmt.date', {
    dd: p(d.getDate()), mm: p(d.getMonth() + 1), yyyy: d.getFullYear(), hh: p(d.getHours()), min: p(d.getMinutes()),
  });
}

// skippedCount — сколько строк пропущено: запись с count стоит за count строк, остальные — за одну.
export const skippedCount = (skipped) => skipped.reduce((n, s) => n + (s.count > 1 ? s.count : 1), 0);

// addSummary — итог добавления ссылок: «Добавлено 2, пропущено 1: …; подписка «X»: новых 34, …».
export function addSummary({ added, skipped, subscriptions = [] }) {
  const reasons = [...new Set(skipped.map((s) => s.reason))];
  const parts = [];
  if (added || skipped.length || !subscriptions.length) parts.push(`${t('add.summary', { added, skipped: skippedCount(skipped) })}${reasons.length ? `: ${reasons.join('; ')}` : ''}`);
  for (const s of subscriptions) {
    const why = [...new Set(s.skipped.map((x) => x.reason))];
    parts.push(`${t('add.sub', { name: s.name, servers: s.added + s.kept, added: s.added, skipped: skippedCount(s.skipped) })}${why.length ? ` (${why.join('; ')})` : ''}` +
      (s.device ? `; ${t('add.sub.device')}` : ''));
  }
  return parts.join('. ');
}
