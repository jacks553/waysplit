// Тесты extension/lib/format.js: подписи серверов и пинга.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PING_FRESH_MS, freshPing, hostPort, maskUrl, matches, serverMeta } from '../extension/lib/format.js';

test('адрес и подпись сервера', () => {
  assert.equal(hostPort({ address: 'nl.example.com', port: 443 }), 'nl.example.com:443');
  assert.equal(hostPort({ address: '2001:db8::1', port: 8443 }), '[2001:db8::1]:8443');
  assert.equal(serverMeta({ protocol: 'vless', security: 'reality', address: 'nl.example.com', port: 443 }), 'VLESS · Reality · nl.example.com:443');
  assert.equal(serverMeta({ protocol: 'hysteria2', security: 'tls', address: 'hy.example.com', port: 443 }), 'HY2 · TLS · hy.example.com:443');
  assert.equal(serverMeta({ protocol: 'vless', security: 'none', address: '198.51.100.7', port: 80 }), 'VLESS · без TLS · 198.51.100.7:80');
});

test('свежий пинг — моложе минуты; старше, будущий или не меряли — нет', () => {
  const now = 1_000_000;
  assert.deepEqual(freshPing({ lastPingMs: 48, lastPingAt: now - 10_000 }, now), { ms: 48, error: '' });
  assert.deepEqual(freshPing({ lastPingMs: null, lastPingError: 'нет ответа', lastPingAt: now - 59_000 }, now), { ms: null, error: 'нет ответа' });
  assert.equal(freshPing({ lastPingMs: 48, lastPingAt: now - PING_FRESH_MS }, now), null, 'ровно минута — уже не свежий');
  assert.equal(freshPing({ lastPingMs: 48, lastPingAt: now + 5_000 }, now), null, 'время из будущего (часы перевели) — не верим');
  assert.equal(freshPing({ lastPingMs: 48 }, now), null, 'когда мерили — неизвестно');
  assert.equal(freshPing({ lastPingAt: now - 1_000 }, now), null, 'ни времени, ни ошибки');
  assert.equal(freshPing(null, now), null);
});

test('поиск по имени и адресу без учёта регистра', () => {
  const s = { name: '🇳🇱 Амстердам', address: 'NL1.example.com' };
  assert.ok(matches(s, 'амстер'));
  assert.ok(matches(s, 'nl1'));
  assert.ok(matches(s, '  '));
  assert.ok(!matches(s, 'берлин'));
});

// Аудит № 8: адрес подписки на экране и в отчёте — только протокол и сервер. Логин и пароль
// перед «@», путь, запрос, якорь и всё, что прилипло к имени сервера, не показываются.
test('адрес подписки без секретов: maskUrl', () => {
  const cases = {
    'https://sub.example.com/api/sub/SECRETTOKEN': 'https://sub.example.com/…',
    'https://sub.example.com?token=SECRETTOKEN': 'https://sub.example.com/…',
    'https://sub.example.com#SECRETTOKEN': 'https://sub.example.com/…',
    'https://user:SECRETPASS@sub.example.com/x': 'https://sub.example.com/…',
    'https://SECRETTOKEN@sub.example.com/x': 'https://sub.example.com/…',
    'https://sub.example.com:8443/SECRETTOKEN': 'https://sub.example.com:8443/…',
    'HTTPS://SUB.example.com/SECRETTOKEN': 'https://sub.example.com/…',
    'https://sub.example.com\\SECRETTOKEN': 'https://sub.example.com/…',
    'https://sub.example.com;SECRETTOKEN': 'https://sub.example.com/…',
    'https://sub.example.com': 'https://sub.example.com/…',
    ' https://sub.example.com/SECRETTOKEN': 'https://sub.example.com/…',
    'http://[2001:db8::1]:8080/SECRETTOKEN': 'http://[2001:db8::1]:8080/…',
    'https://пример.рф/SECRETTOKEN': 'https://пример.рф/…',
    'https://xn--e1afmkfd.xn--p1ai/SECRETTOKEN': 'https://пример.рф/…',
    'https://my_sub.example.com/SECRETTOKEN': 'https://my_sub.example.com/…',
    'ftp://x/SECRET': '***',
    'не адрес SECRET': '***',
    '': '***',
  };
  for (const [input, want] of Object.entries(cases)) {
    assert.equal(maskUrl(input), want, input);
    assert.ok(!/secret/i.test(maskUrl(input)), input);
  }
  assert.equal(maskUrl(null), '***');
  assert.equal(maskUrl(undefined), '***');
  // Ключ буквами после «;»: в URL метка «com;ключ» становится punycode целиком — режем после декодирования.
  assert.equal(maskUrl('https://sub.example.com;ключ/SECRETTOKEN'), 'https://sub.example.com/…');
  assert.equal(maskUrl('https://пример.рф;ключ'), 'https://пример.рф/…');
});
