// Отчёт «Сообщить об ошибке» (экран «Диагностика»): его прикладывают к вопросу в Issues, поэтому
// адресов серверов и подписок, доменов сайтов и имени пользователя Windows в нём нет (аудит 1.4.0, № 7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReport, scrubReport, serverKind } from '../extension/lib/report.js';
import { normalize } from '../extension/lib/storage.js';
import { LANGS, t } from '../extension/lib/i18n.js';
import { setup, S1 } from './fakes.js';

const BS = '\\';

test('scrubReport: ссылки, uuid, адреса, порты, домены и путь с именем пользователя', () => {
  // uuid из частей: в исходнике он не похож на секрет (проверка публичной копии его не покажет).
  const uuid = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-');
  const text = [
    `link vless://${uuid}@203.0.113.7:443?security=reality#NL`,
    `id ${uuid}`,
    'outbound connection to www.youtube.com:443',
    'again WWW.YouTube.com:80 and rr3---sn-x.googlevideo.com',
    'сайт пример.рф и xn--e1afmkfd.xn--p1ai',
    `exe C:${BS}Users${BS}Иван Петров${BS}AppData${BS}Local${BS}Waysplit${BS}bin${BS}xray.exe`,
    `json "C:${BS}${BS}Users${BS}${BS}ivan.petrov${BS}${BS}AppData"`,
    'slash C:/Users/ivan/AppData/Local',
    'read tcp 192.168.1.5:61000->203.0.113.7:443: wsarecv',
    'local 127.0.0.1:27101 and 0.0.0.0:0, [::1]:27101',
    'ipv6 [2001:db8::1]:443 and 2001:db8:0:0:0:0:0:2, fe80::1.',
    'time 2026/12/03 17:53:23.123 and 17:53',
    'files config.json sing-box.exe main.go:123 host.log waysplit.ps1 install.cmd help.html out.zip x.dll a.txt app.js',
    'ours https://www.gstatic.com/generate_204 api.ipify.org github.com jacks553.github.io chromewebstore.google.com',
    'sub https://user:pass@sub.example.com:8443/api/TOKEN123?x=1',
    'versions Chrome/131.0.0.0 Safari/537.36 sing-box 1.11.4 v2rayN/7.0',
  ].join('\n');
  const out = scrubReport(text);
  for (const leak of [uuid, '203.0.113.7', 'youtube', 'googlevideo', 'пример.рф', 'xn--e1afmkfd', 'Иван', 'ivan', '192.168.1.5', '2001:db8', 'fe80', 'sub.example.com', 'TOKEN123', 'pass', ':443', ':8443', ':61000']) {
    assert.ok(!out.toLowerCase().includes(leak.toLowerCase()), `в отчёте осталось «${leak}»:\n${out}`);
  }
  for (const keep of ['vless://***', '127.0.0.1:27101', '0.0.0.0:0', '[::1]:27101', '17:53:23.123', '17:53', 'config.json', 'sing-box.exe', 'main.go:123', 'host.log', 'waysplit.ps1',
    'install.cmd', 'help.html', 'out.zip', 'x.dll', 'a.txt', 'app.js', 'https://www.gstatic.com/generate_204', 'api.ipify.org', 'github.com', 'jacks553.github.io', 'chromewebstore.google.com',
    'Chrome/131.0.0.0', 'Safari/537.36', 'sing-box 1.11.4', 'v2rayN/7.0']) {
    assert.ok(out.includes(keep), `пропало «${keep}»:\n${out}`);
  }
  assert.ok(out.includes(`%USERPROFILE%${BS}AppData${BS}Local${BS}Waysplit${BS}bin${BS}xray.exe`), out);
  assert.ok(out.includes(`"%USERPROFILE%${BS}${BS}AppData"`), out);
  assert.ok(out.includes('%USERPROFILE%/AppData/Local'), out);
  // Одинаковое значение — одна метка: журнал остаётся понятным.
  const line = (start) => out.split('\n').find((l) => l.startsWith(start));
  const yt = /to (\[host\d+\])/.exec(line('outbound'))[1];
  assert.ok(line('again').startsWith(`again ${yt} and [host`), line('again'));
  assert.notEqual(/and (\[host\d+\])/.exec(line('again'))[1], yt, 'разные домены — разные метки');
  const ip = /->(\[ip\d+\])/.exec(line('read tcp'))[1];
  assert.ok(line('read tcp').startsWith('read tcp [ip'), line('read tcp'));
  assert.notEqual(/tcp (\[ip\d+\])/.exec(line('read tcp'))[1], ip);
  assert.match(line('link'), /^link vless:\/\/\*\*\*$/);
  assert.match(line('sub'), /^sub https:\/\/\[host\d+\]\/…$/);
});

// Правки по проверке: «_» в имени сервера, многоточие перед доменом, адрес после «/», имя
// пользователя с пробелом в конце строки — прячутся; имена файлов ядра и функции Go — остаются.
test('scrubReport: редкие формы адресов прячутся, файлы и функции Go остаются', () => {
  const text = [
    'outbound connection to my_host.example.com:443',
    'lookup _xmpp._tcp.example.org',
    'Подключение...example.net',
    'dns udp/8.8.8.8:53',
    'accepted //1.2.3.4:443',
    `home C:${BS}Users${BS}Иван Петров`,
    `dir C:${BS}Users${BS}Анна Сидорова${BS}AppData`,
    `profile C:${BS}Users${BS}Анна Сидорова, затем ошибка`,
    'files sing-box.pid xray.pid host.log.old geoip.dat cache.db geosite-ru.srs config.yaml',
    'stack main.main() runtime.goexit()',
    'field outbounds[0].tls.reality',
    'ua Chrome/131.0.0.0 Edg/131.0.2903.86',
  ].join('\n');
  const out = scrubReport(text);
  for (const leak of ['my_host', 'example.com', '_xmpp', 'example.org', 'example.net', '8.8.8.8', '1.2.3.4', ':443', ':53', 'Иван', 'Петров', 'Анна', 'Сидорова']) {
    assert.ok(!out.includes(leak), `в отчёте осталось «${leak}»:\n${out}`);
  }
  for (const keep of ['sing-box.pid', 'xray.pid', 'host.log.old', 'geoip.dat', 'cache.db', 'geosite-ru.srs', 'config.yaml', 'main.main()', 'runtime.goexit()',
    'tls.reality', 'Chrome/131.0.0.0', 'Edg/131.0.2903.86']) {
    assert.ok(out.includes(keep), `пропало «${keep}»:\n${out}`);
  }
  const line = (start) => out.split('\n').find((l) => l.startsWith(start));
  assert.equal(line('home'), 'home %USERPROFILE%');
  assert.equal(line('dir'), `dir %USERPROFILE%${BS}AppData`);
  // Имя с пробелом известно по пути со слешем: дальше строки не пропадают.
  assert.equal(line('profile'), 'profile %USERPROFILE%, затем ошибка');
});

// Служебные адреса (замер, «Мой IP», GitHub, магазин): сервер остаётся, а путь и запрос прячутся.
// «github.com/имя/репозиторий» и страница чужого расширения в магазине говорят о человеке, в запросе
// бывает что угодно. Остаются известные пути: замер /generate_204 и страницы проекта jacks553/waysplit.
test('№ 7: служебные адреса — без пути и запроса, кроме замера и страниц проекта', () => {
  const cases = {
    'https://www.gstatic.com/generate_204': 'https://www.gstatic.com/generate_204',
    'Get \x22https://www.gstatic.com/generate_204\x22: EOF': 'Get \x22https://www.gstatic.com/generate_204\x22: EOF',
    'https://www.gstatic.com/generate_204?x=SECRET1': 'https://www.gstatic.com/generate_204?…',
    'https://github.com/jacks553/waysplit': 'https://github.com/jacks553/waysplit',
    'https://github.com/jacks553/waysplit/releases/latest/download/Waysplit-companion.zip': 'https://github.com/jacks553/waysplit/releases/latest/download/Waysplit-companion.zip',
    'https://github.com/jacks553/waysplit/issues?q=SECRET2#SECRET3': 'https://github.com/jacks553/waysplit/issues?…#…',
    'https://jacks553.github.io/waysplit/ru/help.html': 'https://jacks553.github.io/waysplit/ru/help.html',
    'https://github.com/SECRET4/private-repo': 'https://github.com/…',
    'https://github.com/jacks553/waysplit-SECRET5/x': 'https://github.com/…',
    'https://github.com/SECRET6/jacks553/waysplit': 'https://github.com/…',
    'https://jacks553.github.io/SECRET7/page.html': 'https://jacks553.github.io/…',
    'https://api.ipify.org/?format=json&SECRET8=1': 'https://api.ipify.org/?…',
    'https://api.ipify.org': 'https://api.ipify.org',
    'https://chromewebstore.google.com/detail/SECRET9/abcdefghijklmnop': 'https://chromewebstore.google.com/…',
    'https://www.gstatic.com/SECRET10/generate_204': 'https://www.gstatic.com/…',
    'https://github.com/waysplit/SECRET11': 'https://github.com/…',
    'https://jacks553.github.io/jacks553/waysplit/SECRET12': 'https://jacks553.github.io/…',
    'see https://github.com/jacks553/waysplit/issues.': 'see https://github.com/jacks553/waysplit/issues.',
    'https://jacks553.github.io/waysplit/ru/help.html#SECRET13': 'https://jacks553.github.io/waysplit/ru/help.html#…',
  };
  for (const [input, want] of Object.entries(cases)) {
    const out = scrubReport(input);
    assert.equal(out, want, input);
    assert.doesNotMatch(out, /SECRET/, input);
  }
});

test('вид сервера без адреса и порта: протокол, транспорт, защита', () => {
  assert.equal(serverKind({ protocol: 'vless', transport: 'tcp', security: 'reality', address: 'nl.example.com', port: 443 }), 'VLESS · tcp · Reality');
  assert.equal(serverKind({ protocol: 'vless', transport: 'xhttp', security: 'tls', core: 'xray', address: '203.0.113.9', port: 8443 }), 'VLESS · xhttp · TLS · Xray');
  assert.equal(serverKind({ protocol: 'hysteria2', security: 'none', address: 'hy.example.com', port: 443 }), 'HY2 · без TLS');
});

test('отчёт из хранилища: ни адресов серверов, ни хоста подписки, ни доменов сайтов, ни имени пользователя', async () => {
  const servers = [
    { ...S1, id: 's_1', name: 'Амстердам', address: 'nl.example.com', port: 443, protocol: 'vless', transport: 'tcp', security: 'reality', subscriptionId: 'u_1', lastPingMs: 120 },
    { id: 's_2', name: 'Франкфурт', link: 'vless://secret@198.51.100.20:8443', address: '198.51.100.20', port: 8443, protocol: 'vless', transport: 'ws', security: 'tls', localPort: 27102, key: 'k2' },
  ];
  const subs = [{ id: 'u_1', name: 'sub.provider.example', url: 'https://sub.provider.example/api/v1/client/SECRET?token=abc', updatedAt: 1000, lastError: null }];
  const x = setup({ local: { servers, subscriptions: subs, currentServerId: 's_1', settings: { language: 'ru' }, siteSetsApplied: true } });
  await x.c.init();
  // Событие «домены сайта»: только число, без списка доменов.
  await x.c.log('info', t('event.siteDomains', { domain: 'youtube.com', n: 3 }));
  const st = normalize(x.store.local);
  const user = `C:${BS}Users${BS}Мария${BS}AppData${BS}Local${BS}Waysplit`;
  const last = {
    hello: { hostVersion: '1.4.0', singboxVersion: '1.11.4', xrayVersion: '25.1.1' },
    core: { running: true, path: `${user}${BS}bin${BS}sing-box.exe` },
    status: { running: true, servers: { s_1: 27101, s_2: 27102 } },
    events: x.store.session.events || [],
    logs: {
      host: `2026/12/03 17:53:23 apply ok, config ${user}${BS}run${BS}config.json\nsubscription https://sub.provider.example/api/v1/client/SECRET: 200`,
      singbox: 'INFO[0012] inbound/socks[socks-in]: inbound connection from 127.0.0.1:61000\nINFO[0012] outbound/vless[s_1]: outbound connection to rr3---sn-abc.googlevideo.com:443\nERROR dial tcp 198.51.100.20:8443: i/o timeout; lookup nl.example.com',
      xray: `2026/12/03 17:53:24 from tcp:127.0.0.1:61001 accepted tcp:instagram.com:443 [socks-in -> s_2]\nopen C:/Users/Мария/AppData/Local/Waysplit/bin/xray.exe`,
    },
  };
  const text = buildReport(st, last, { now: 1_800_000_000_000, version: '1.4.0', id: 'abcdefghijklmnopabcdefghijklmnop', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36', uiLanguage: 'ru' });
  for (const leak of ['nl.example.com', '198.51.100.20', ':8443', 'sub.provider.example', 'SECRET', 'token=abc', 'googlevideo', 'instagram', 'youtube', 'Мария', 'vless://secret']) {
    assert.ok(!text.includes(leak), `в отчёте осталось «${leak}»:\n${text}`);
  }
  for (const keep of ['1.4.0', '1.11.4', '25.1.1', 'Chrome/131.0.0.0', '127.0.0.1:61000', '127.0.0.1:61001', 'Амстердам', 'Франкфурт', 'VLESS · tcp · Reality', 'VLESS · ws · TLS',
    t('report.localPort', { port: 27101 }), '%USERPROFILE%', 'config.json', 'sing-box.exe', 'xray.exe', '17:53:23', 's_1', 'u_1']) {
    assert.ok(text.includes(keep), `пропало «${keep}»:\n${text}`);
  }
  assert.match(text, /Домены сайта \[host\d+\]: добавлено 3$/m);
});

test('событие «домены сайта» — число без списка; подпись под кнопкой говорит, что скрыто и что осталось', () => {
  for (const [lang, d] of Object.entries(LANGS)) {
    const m = d.messages;
    assert.doesNotMatch(m['event.siteDomains'], /\{list\}/, lang);
    const note = m['diag.copy.note'];
    for (const word of lang === 'ru' ? ['адрес', 'домен', 'имя пользователя', 'имена серверов', 'журнал'] : ['address', 'domain', 'user name', 'server', 'log']) {
      assert.ok(note.toLowerCase().includes(word), `${lang}: «${word}» в «${note}»`);
    }
    assert.doesNotMatch(note, /—|\(/, `${lang}: без длинного тире и скобок`);
  }
});

test('оба окна собирают отчёт через lib/report.js: без адреса сервера и адреса подписки', () => {
  const popup = readFileSync(new URL('../extension/popup/diag.js', import.meta.url), 'utf8');
  assert.match(popup, /buildReport\(/);
  const classic = readFileSync(new URL('../extension/classic/diag.js', import.meta.url), 'utf8');
  const body = classic.slice(classic.indexOf('async function report('), classic.indexOf('export function'));
  assert.match(body, /scrubReport\(/, 'классика прячет адреса тем же scrubReport');
  assert.match(body, /serverKind\(s\)/);
  assert.doesNotMatch(body, /serverMeta\(|maskUrl\(/);
});
