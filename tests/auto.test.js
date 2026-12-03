// Режим «Авто» (SPEC-AUTO.md): правила lib/auto.js на виртуальном времени и связь с Controller.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTO, Auto, baselineOf, keepPrevious, noticeablyBetter, scoreOf, shortName, suspicious, unstableOf } from '../extension/lib/auto.js';
import { autoCandidates } from '../extension/lib/controller.js';
import { normalize } from '../extension/lib/storage.js';
import { S1, S2, setup } from './fakes.js';

const SEC = 1000;
const MIN = 60 * SEC;
const T0 = 1_800_000_000_000; // «сейчас» — как настоящее Date.now()

// harness — Авто с виртуальным временем. ping: id → мс (ответил через столько), 0 (не ответил: таймаут
// 5 с), 'skip' или функция (время) → одно из этого. Ответы приходят по виртуальному времени.
function harness({ servers = ['a', 'b', 'c', 'd'], candidates = null, others = [], current = 'a', ping = {}, numbers = {}, readyAt = 0 } = {}) {
  const clock = { t: T0 };
  let seq = 0;
  const q = [];
  const timers = {
    setTimeout(fn, ms) {
      const h = { at: clock.t + Math.max(0, ms), fn, seq: seq++ };
      q.push(h);
      return h;
    },
    clearTimeout(h) {
      const i = q.indexOf(h);
      if (i >= 0) q.splice(i, 1);
    },
  };
  const flush = async () => {
    for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  };
  async function advance(ms) {
    const end = clock.t + ms;
    for (;;) {
      await flush();
      q.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const h = q[0];
      if (!h || h.at > end) break;
      q.shift();
      clock.t = Math.max(clock.t, h.at);
      h.fn();
    }
    clock.t = end;
    await flush();
  }
  const st = {
    currentId: current,
    servers: servers.map((id) => ({ id, name: `Сервер ${id.toUpperCase()}` })),
    candidates: candidates ?? servers.filter((id) => !others.includes(id)),
    others,
    readyAt,
  };
  const chosen = [];
  const measured = [];
  const events = [];
  let view = null;
  const value = (id) => {
    const v = ping[id];
    return typeof v === 'function' ? v(clock.t) : v ?? 0;
  };
  const io = {
    state: async () => ({ ...st, servers: st.servers.map((s) => ({ ...s })) }),
    measure: (ids, onResult) => {
      measured.push({ at: clock.t, ids: [...ids] });
      const out = new Map();
      return Promise.all(ids.map((id) => new Promise((done) => {
        const v = value(id);
        const r = v === 'skip' ? { skip: true } : v > 0 ? { ms: v } : { ms: 0 };
        timers.setTimeout(() => {
          out.set(id, r);
          onResult?.(id, r);
          done();
        }, r.skip ? 0 : r.ms > 0 ? r.ms : AUTO.timeoutMs);
      }))).then(() => out);
    },
    choose: async (id, info) => {
      chosen.push({ at: clock.t, id, ...info });
      st.currentId = id;
    },
    save: async (mem, v) => { view = v; },
    event: (kind) => events.push(kind),
  };
  const auto = new Auto({ io, timers, now: () => clock.t, numbers });
  return { auto, clock, advance, st, chosen, measured, events, ping, get view() { return view; }, get mem() { return auto.mem; } };
}

// «a» молчит с этого момента (функция для ping).
const deadFrom = (t, ms) => (now) => (now >= t ? 0 : ms);

// --- чистые правила ---

test('числа и правила: заметно лучше, прошлый выбор при старте, подозрение, оценка, перебои, имя', () => {
  assert.equal(noticeablyBetter(400, 250), true, '400 и 250: на 37% и на 150 мс лучше');
  assert.equal(noticeablyBetter(200, 120), false, '200 и 120: разница меньше 150 мс');
  assert.equal(noticeablyBetter(400, 281), false, '400 и 281: хуже 70%');
  assert.equal(noticeablyBetter(1000, 700), true);
  assert.equal(keepPrevious(120, 100), true, 'медленнее на 20 мс — остаётся');
  assert.equal(keepPrevious(280, 240), true, 'на 40 мс — меньше 50 мс');
  assert.equal(keepPrevious(300, 240), false, 'на 60 мс и на 25%');
  assert.equal(keepPrevious(1150, 1000), true, 'на 15% — меньше 20%');
  assert.equal(keepPrevious(0, 100), false, 'не ответил — не остаётся');
  assert.equal(suspicious(900, 100), true);
  assert.equal(suspicious(350, 100), false, 'хуже в 3,5 раза, но только на 250 мс');
  assert.equal(scoreOf([[1, 100], [2, 0], [3, 200]]), (100 + AUTO.failAsMs + 200) / 3);
  assert.equal(scoreOf([]), null);
  const h = (list) => list.map((ms, i) => [T0 - (list.length - i) * MIN, ms]);
  assert.equal(baselineOf(h([100, 110, 90, 120, 100]), T0), 100);
  assert.equal(baselineOf(h([100, 110, 90, 120]), T0), null, 'меньше 5 замеров');
  assert.equal(unstableOf(h([100, 0, 100, 0, 100, 0, 100])), true, '3 неудачи из 10');
  assert.equal(unstableOf(h([100, 100, 0, 0, 0])), false, '3 подряд — это «пропал», не перебои');
  assert.equal(unstableOf(h([100, 0, 100, 100, 0])), false, '2 неудачи');
  assert.equal(shortName('Амстердам'), 'Амстердам');
  assert.equal(shortName('Нидерланды Амстердам-2'), 'Нидерланды …'.replace(' …', '…'));
  assert.equal([...shortName('Нидерланды Амстердам-2')].length, 11, 'пробел перед многоточием убран');
  assert.equal([...shortName('Очень-длинное-имя')].length, 12);
});

// --- старт ---

test('старт: прошлый выбор остаётся, если почти не хуже самого быстрого (меньше 20% или 50 мс)', async () => {
  const x = harness({ ping: { a: 130, b: 100, c: 300, d: 500 } });
  x.auto.start('start');
  await x.advance(3 * SEC);
  assert.equal(x.chosen.length, 0, 'a медленнее b на 30 мс — остаётся');
  assert.equal(x.view.phase, 'watch');
  assert.equal(x.view.ms, 130);
});

test('старт: прошлый выбор заметно медленнее — самый быстрый; выбор «Авто» — самый быстрый сразу', async () => {
  const x = harness({ ping: { a: 200, b: 100, c: 300, d: 500 } });
  x.auto.start('start');
  await x.advance(3 * SEC);
  assert.deepEqual(x.chosen.map((c) => [c.id, c.reason]), [['b', 'start']]);
  const y = harness({ ping: { a: 110, b: 100, c: 300, d: 500 } });
  y.auto.start('pick');
  await y.advance(3 * SEC);
  assert.deepEqual(y.chosen.map((c) => [c.id, c.reason]), [['b', 'pick']], 'выбор «Авто»: без правила 20% и 50 мс');
});

test('старт: ждём первую восьмёрку до 2 с; за 2 с никто — первый ответивший до 5 с; пока выбираем — «choosing»', async () => {
  const x = harness({ ping: { a: 0, b: 3000, c: 4000, d: 0 } });
  x.auto.start('start');
  await x.advance(100);
  assert.equal(x.view.phase, 'choosing');
  await x.advance(3000);
  assert.deepEqual(x.chosen.map((c) => c.id), ['b'], 'b ответил первым на 3-й секунде');
  assert.ok(x.chosen[0].at - T0 < 3200);
});

test('старт: молчат все кандидаты — запасной круг; не ответил никто — «ни один сервер не ответил»', async () => {
  const x = harness({ servers: ['a', 'b', 'c'], candidates: ['a', 'b'], others: ['c'], ping: { a: 0, b: 0, c: 150 } });
  x.auto.start('start');
  await x.advance(15 * SEC);
  assert.deepEqual(x.chosen.map((c) => [c.id, c.reason]), [['c', 'favorites']]);
  const y = harness({ ping: { a: 0, b: 0, c: 0, d: 0 } });
  y.auto.start('start');
  await y.advance(15 * SEC);
  assert.equal(y.chosen.length, 0);
  assert.equal(y.view.phase, 'nobody');
  assert.deepEqual(y.events, ['nobody']);
});

test('старт: остальные кандидаты домеряются следом; заметно лучший в первые 2 минуты — переход без сообщения', async () => {
  const servers = Array.from({ length: 10 }, (_, i) => `s${i}`);
  const ping = Object.fromEntries(servers.map((id) => [id, 300]));
  ping.s9 = 90; // десятый — не в первой восьмёрке
  const x = harness({ servers, current: 's0', ping });
  x.auto.start('start');
  await x.advance(10 * SEC);
  assert.deepEqual(x.chosen.map((c) => [c.id, c.reason]), [['s9', 'start']]);
  assert.ok(x.measured.length >= 2, 'второй заход — остальные');
});

test('продолжение (перезапуск ради обновления, перезапуск фона): без выбора заново, сервер тот же', async () => {
  const x = harness({ ping: { a: 300, b: 100, c: 100, d: 100 } });
  x.auto.start('resume');
  await x.advance(2 * MIN);
  assert.equal(x.chosen.length, 0, 'a отвечает — остаётся, хоть b и быстрее');
});

// --- пропал ---

test('пропал: 3 засчитанные неудачи подряд — переход на самого быстрого из ответивших, причина gone', async () => {
  const dead = T0 + 5 * MIN;
  const x = harness({ ping: { a: deadFrom(dead, 100), b: 120, c: 150, d: 200 } });
  x.auto.start('resume');
  await x.advance(4 * MIN);
  assert.equal(x.chosen.length, 0);
  await x.advance(3 * MIN);
  assert.deepEqual(x.chosen.map((c) => [c.id, c.reason]), [['b', 'gone']]);
  const after = x.chosen[0].at - dead;
  assert.ok(after <= 95 * SEC, `переход через ${after / 1000} с после начала беды`);
  assert.ok(x.mem.left.a, 'a брошен: 10 минут на него не возвращаться');
  assert.equal(x.view.phase, 'watch');
});

test('пока Авто убеждается — «searching»; одна неудача — тревога снимается', async () => {
  let blip = false;
  const x = harness({ ping: { a: () => (blip ? 0 : 100), b: 120, c: 150 } });
  x.auto.start('resume');
  await x.advance(2 * MIN);
  blip = true;
  // одиночная проверка не ответила, перепроверка с запасными — тоже: «Авто ищет другой»
  for (let i = 0; i < 90 && x.view.phase !== 'searching'; i++) await x.advance(SEC);
  assert.equal(x.view.phase, 'searching');
  assert.equal(x.mem.fails, 1);
  blip = false;
  await x.advance(30 * SEC);
  assert.equal(x.view.phase, 'watch');
  assert.equal(x.chosen.length, 0);
});

test('сеть компьютера: молчат все — неудачи не засчитываются, сервер не брошен, после обрыва Авто остаётся', async () => {
  const down = [T0 + 3 * MIN, T0 + 5 * MIN];
  const off = (ms) => (t) => (t >= down[0] && t < down[1] ? 0 : ms);
  const x = harness({ ping: { a: off(100), b: off(120), c: off(150), d: off(200) } });
  x.auto.start('resume');
  await x.advance(4 * MIN);
  assert.equal(x.view.phase, 'nobody', '«Ни один сервер не ответил»');
  await x.advance(4 * MIN);
  assert.equal(x.chosen.length, 0, 'с хорошего сервера Авто не ушёл');
  assert.equal(x.view.phase, 'watch');
  assert.ok(!(x.mem.hist.a || []).some(([, ms]) => ms === 0), 'неудач в истории нет');
  assert.deepEqual(Object.keys(x.mem.left), [], 'никто не брошен');
});

test('избранные молчат, а другие отвечают — переход с причиной favorites; на запасном Авто остаётся', async () => {
  const dead = T0 + 2 * MIN;
  const x = harness({ servers: ['a', 'b', 'c'], candidates: ['a', 'b'], others: ['c'], ping: { a: deadFrom(dead, 100), b: 0, c: 300 } });
  x.auto.start('resume');
  await x.advance(4 * MIN);
  assert.deepEqual(x.chosen.map((c) => [c.id, c.reason]), [['c', 'favorites']]);
  x.ping.a = 50; // избранный ожил и намного быстрее
  x.ping.b = 50;
  await x.advance(70 * MIN);
  assert.equal(x.chosen.length, 1, 'с запасного без причины не уходит (ответ автора 1)');
});

test('брошенный сервер: 10 минут на него не возвращаться, кроме случая, когда больше никто не отвечает', async () => {
  const dead = T0 + 2 * MIN;
  const x = harness({ servers: ['a', 'b'], ping: { a: deadFrom(dead, 100), b: 200 } });
  x.auto.start('resume');
  await x.advance(4 * MIN);
  assert.deepEqual(x.chosen.map((c) => c.id), ['b']);
  x.ping.a = 50; // a ожил
  x.ping.b = (t) => (t >= T0 + 6 * MIN ? 0 : 200); // а b пропал
  await x.advance(4 * MIN);
  assert.deepEqual(x.chosen.map((c) => [c.id, c.reason]), [['b', 'gone'], ['a', 'gone']], 'больше никто не отвечает — можно и на брошенный');
});

// --- лагает и перебои ---

test('лагает: подозрение, 3 сравнения подряд с перевесом — переход slow; потом пауза 10 минут', async () => {
  const slow = T0 + 20 * MIN;
  const x = harness({ ping: { a: (t) => (t >= slow ? 900 : 100), b: 200, c: 250, d: 400 } });
  x.auto.start('resume');
  await x.advance(19 * MIN);
  assert.equal(x.chosen.length, 0);
  await x.advance(6 * MIN);
  assert.deepEqual(x.chosen.map((c) => [c.id, c.reason]), [['b', 'slow']]);
  assert.ok(x.chosen[0].at - slow <= 5 * MIN, 'за несколько минут');
  // b тоже стал медленным, c быстрее — но 10 минут пауза
  x.ping.b = 900;
  await x.advance(8 * MIN);
  assert.equal(x.chosen.length, 1, 'пауза после перехода');
  await x.advance(10 * MIN);
  assert.equal(x.chosen.length, 2, 'после паузы — снова переход');
  assert.equal(x.chosen[1].reason, 'slow');
  assert.notEqual(x.chosen[1].id, 'a', 'на брошенный a — нет');
});

test('лагает чуть-чуть (200 против 120) — не переключаться', async () => {
  const x = harness({ ping: { a: 200, b: 120, c: 130 } , servers: ['a', 'b', 'c'] });
  x.auto.start('resume');
  await x.advance(90 * MIN);
  assert.equal(x.chosen.length, 0);
});

test('перебои: текущий то отвечает, то нет при живых запасных — переход unstable', async () => {
  let n = 0;
  const x = harness({ servers: ['a', 'b', 'c'], ping: { a: () => (n++ % 2 ? 0 : 150), b: 200, c: 220 } });
  x.auto.start('resume');
  await x.advance(30 * MIN);
  assert.equal(x.chosen.length, 1);
  assert.ok(['unstable', 'gone'].includes(x.chosen[0].reason), x.chosen[0].reason);
  assert.equal(x.chosen[0].reason, 'unstable');
});

test('одиночная неудача — перехода нет', async () => {
  let once = true;
  const x = harness({ servers: ['a', 'b', 'c'], ping: { a: () => { if (once) { once = false; return 0; } return 150; }, b: 140, c: 160 } });
  x.auto.start('resume');
  await x.advance(60 * MIN);
  assert.equal(x.chosen.length, 0);
});

test('не больше 3 переходов из-за качества в час', async () => {
  // Сервера по очереди становятся медленными: текущий всегда медленный, остальные быстрые.
  const servers = ['a', 'b', 'c', 'd', 'e', 'f'];
  const x = harness({ servers, ping: {} });
  for (const id of servers) x.ping[id] = () => (x.st.currentId === id ? 1200 : 150);
  x.auto.start('resume');
  await x.advance(59 * MIN);
  const quality = x.chosen.filter((c) => c.reason === 'slow' || c.reason === 'unstable');
  assert.ok(quality.length <= 3, `${quality.length} перехода`);
  assert.ok(quality.length >= 2);
});

// --- прочее ---

test('сразу после запуска ядра неудачи не считаются', async () => {
  const x = harness({ ping: { a: 0, b: 100, c: 100 }, servers: ['a', 'b', 'c'], readyAt: T0 });
  x.auto.start('resume');
  await x.advance(14 * SEC);
  assert.equal(x.chosen.length, 0);
  assert.equal(x.mem.fails, 0);
});

test('сон компьютера: таймер опоздал — 30 с без засчитанных неудач, без перехода', async () => {
  const x = harness({ ping: { a: 100, b: 120 }, servers: ['a', 'b'] });
  x.auto.start('resume');
  await x.advance(2 * MIN);
  // «сон»: время прыгнуло на 20 минут, таймер срабатывает поздно; сеть ещё 20 с не встала
  const wake = x.clock.t + 20 * MIN;
  x.ping.a = (t) => (t < wake + 20 * SEC ? 0 : 100);
  x.ping.b = (t) => (t < wake + 20 * SEC ? 0 : 120);
  x.clock.t = wake;
  await x.advance(2 * MIN);
  assert.equal(x.chosen.length, 0);
  assert.equal(x.mem.fails, 0);
});

test('сигнал (ошибка прокси, окно не дождалось пинга): проверка сразу, не чаще раза в 15 с', async () => {
  const x = harness({ ping: { a: 100, b: 120 }, servers: ['a', 'b'] });
  x.auto.start('resume');
  await x.advance(10 * SEC);
  const before = x.measured.length;
  x.auto.signal();
  await x.advance(1 * SEC);
  x.auto.signal();
  await x.advance(1 * SEC);
  assert.equal(x.measured.length, before + 1);
  await x.advance(15 * SEC);
  x.auto.signal();
  await x.advance(1 * SEC);
  assert.equal(x.measured.length, before + 2);
});

test('«Самый быстрый» в режиме Авто: все кандидаты, самый быстрый сразу; пропавший текущий — выбор заново с сообщением', async () => {
  const x = harness({ ping: { a: 200, b: 190, c: 90, d: 300 } });
  x.auto.start('resume');
  await x.advance(2 * MIN);
  const best = x.auto.fastest();
  await x.advance(10 * SEC);
  assert.deepEqual(await best, { id: 'c', ms: 90 });
  assert.deepEqual(x.chosen.map((c) => [c.id, c.reason]), [['c', 'fastest']]);
  x.auto.replaced({ id: 'c', name: 'Сервер C' }, 'removed');
  x.st.servers = x.st.servers.filter((s) => s.id !== 'c');
  x.st.candidates = x.st.candidates.filter((id) => id !== 'c');
  x.st.currentId = 'a';
  await x.advance(10 * SEC);
  assert.deepEqual(x.chosen.at(-1).reason, 'removed');
  assert.deepEqual(x.chosen.at(-1).from, { id: 'c', name: 'Сервер C' });
  assert.equal(x.chosen.at(-1).id, 'b');
});

test('stop: после остановки ни замеров, ни переходов', async () => {
  const x = harness({ ping: { a: deadFrom(T0 + MIN, 100), b: 100 }, servers: ['a', 'b'] });
  x.auto.start('resume');
  await x.advance(30 * SEC);
  x.auto.stop();
  const n = x.measured.length;
  await x.advance(10 * MIN);
  assert.equal(x.measured.length, n);
  assert.equal(x.chosen.length, 0);
  assert.equal(x.view, null);
});

test('нагрузка: за час без бед — около 80 замеров у 5 кандидатов', async () => {
  const x = harness({ servers: ['a', 'b', 'c', 'd', 'e'], ping: { a: 100, b: 120, c: 130, d: 140, e: 150 } });
  x.auto.start('resume');
  await x.advance(60 * MIN);
  const probes = x.measured.reduce((n, m) => n + m.ids.length, 0);
  assert.ok(probes >= 60 && probes <= 100, `${probes} замеров за час`);
});

// --- связь с Controller ---

const S3 = { id: 's_3', name: 'PL', link: 'vless://secret@pl.example.com:443', localPort: 27103, key: 'k3', protocol: 'vless' };

test('кандидаты: избранные, если есть, иначе все; серверы с ошибкой ядра — не кандидаты', () => {
  const st = normalize({ servers: [S1, S2, S3], favorites: ['k2'] });
  assert.deepEqual(autoCandidates(st), { candidates: ['s_2'], others: ['s_1', 's_3'] });
  assert.deepEqual(autoCandidates(normalize({ servers: [S1, S2, S3] }), new Set(['s_3'])), { candidates: ['s_1', 's_2'], others: [] });
});

test('новая установка — Авто включён; у тех, кто обновился, — выключен; в копии — как было', async () => {
  const fresh = setup();
  await fresh.c.init();
  assert.equal(fresh.store.local.autoServer, true);
  const old = setup({ local: { servers: [S1], currentServerId: 's_1', settings: { language: 'ru' } } });
  await old.c.init();
  assert.equal(old.store.local.autoServer, false);
  assert.equal(normalize({}).autoServer, false);
  const src = setup({ local: { servers: [S1], currentServerId: 's_1', autoServer: true } });
  assert.equal((await src.c.exportBackup()).autoServer, true);
});

test('выбор сервера выключает Авто; строка «Авто» включает; ядро работает — Авто начинает с выбора', async () => {
  const ping = (p) => ({ results: p.serverIds.map((id) => ({ id, ms: id === 's_2' ? 80 : 200 })) });
  const x = setup({ local: { enabled: true, servers: [S1, S2], currentServerId: 's_1', autoServer: false }, host: { ping } });
  await x.c.reconcile();
  assert.equal(x.c.auto.running, false);
  await x.c.setAuto(true);
  assert.equal(x.store.local.autoServer, true);
  assert.equal(x.c.auto.running, true);
  await x.c.auto.queue;
  assert.equal(x.store.local.currentServerId, 's_2', 'выбор «Авто» — самый быстрый сразу');
  assert.ok(x.host.calls.some((c) => c.cmd === 'ping' && c.params.serverIds.length === 1), 'замер — по одному серверу в запросе');
  await x.c.select('s_1');
  assert.equal(x.store.local.autoServer, false);
  assert.equal(x.c.auto.running, false);
});

test('Авто работает при выключенном VPN, только если правило «через VPN» идёт через текущий сервер', async () => {
  const ping = (p) => ({ results: p.serverIds.map((id) => ({ id, ms: 100 })) });
  const rule = (serverId) => ({ id: 'r_1', domain: 'example.com', action: 'proxy', serverId, enabled: true });
  const own = setup({ local: { enabled: false, servers: [S1, S2], currentServerId: 's_1', autoServer: true, rules: [rule('s_2')] }, host: { ping } });
  await own.c.reconcile();
  assert.equal(own.c.auto.running, false, 'у правила свой сервер — Авто нечего делать');
  const cur = setup({ local: { enabled: false, servers: [S1, S2], currentServerId: 's_1', autoServer: true, rules: [rule(null)] }, host: { ping } });
  await cur.c.reconcile();
  assert.equal(cur.c.auto.running, true);
  await cur.c.toggle(false);
  await cur.c.updateRule('r_1', { enabled: false });
  assert.equal(cur.c.auto.running, false, 'правило выключили — ядро не нужно, Авто остановлен');
});

test('Авто сменил сервер: правило со своим сервером не меняется, сообщение для Главной, выключение VPN его убирает', async () => {
  const ping = (p) => ({ results: p.serverIds.map((id) => ({ id, ms: id === 's_3' ? 50 : 300 })) });
  const rule = { id: 'r_1', domain: 'example.com', action: 'proxy', serverId: 's_2', enabled: true };
  const x = setup({ local: { enabled: true, servers: [S1, S2, S3], currentServerId: 's_1', autoServer: true, rules: [rule] }, host: { ping } });
  await x.c.reconcile();
  await x.c.auto.queue;
  assert.equal(x.store.local.currentServerId, 's_3');
  assert.match(x.proxy.pac, /example\.com.*27102/s, 'правило со своим сервером — через свой порт');
  assert.match(x.proxy.pac, /27103/, 'остальное — через выбор Авто');
  assert.equal(x.store.session.status.autoNote, undefined, 'выбор при старте — без сообщения');
  // Пропал из подписки — с сообщением.
  await x.c.auto.replaced({ id: 's_9', name: 'Старый' }, 'removed');
  assert.equal(x.store.session.status.autoNote.reason, 'removed');
  assert.equal(x.store.session.status.autoNote.from, 'Старый');
  await x.c.toggle(false);
  assert.equal(x.store.session.status.autoNote, null, 'человек сам выключил VPN — сообщение убрано');
});

test('«Самый быстрый» в режиме Авто оставляет Авто включённым; резервная копия переносит Авто', async () => {
  const ping = (p) => ({ results: p.serverIds.map((id) => ({ id, ms: id === 's_2' ? 60 : 200 })) });
  const x = setup({ local: { enabled: true, servers: [S1, S2], currentServerId: 's_1', autoServer: true }, host: { ping } });
  await x.c.reconcile();
  await x.c.auto.queue;
  await x.c.select('s_1');
  await x.c.setAuto(true);
  await x.c.auto.queue;
  const r = await x.c.fastest();
  assert.equal(r.auto, true);
  assert.equal(x.store.local.autoServer, true);
  assert.equal(x.store.local.currentServerId, 's_2');
  const parse = (p) => ({ servers: p.text.split('\n').map((link) => ({ link, name: 'x', protocol: 'vless', key: link })) });
  const y = setup({ host: { parse_links: parse } });
  await y.c.importBackup({ type: 'backup', servers: [{ id: 's_1', link: S1.link }], autoServer: true });
  assert.equal(y.store.local.autoServer, true);
  await y.c.importBackup({ type: 'backup', servers: [{ id: 's_1', link: S1.link }] });
  assert.equal(y.store.local.autoServer, false, 'копия до 1.4.0 — ручной выбор');
});

test('ошибка запроса сайта (webRequest) — внеочередная проверка Авто; ошибки не про соединение — нет', async () => {
  const ping = (p) => ({ results: p.serverIds.map((id) => ({ id, ms: 100 })) });
  const x = setup({ local: { enabled: true, servers: [S1, S2], currentServerId: 's_1', autoServer: true }, host: { ping }, now: T0 });
  await x.c.reconcile();
  await x.c.auto.queue;
  x.c.requestError({ error: 'net::ERR_ABORTED' });
  assert.equal(x.c.auto.mem.lastSignal, 0, 'отменённый запрос — не беда');
  x.c.requestError({ error: 'net::ERR_EMPTY_RESPONSE' });
  assert.equal(x.c.auto.mem.lastSignal, x.clock.t, 'сервер закрыл соединение — проверить сразу');
});

// --- id серверов, совпадающие с именами свойств объекта (аудит № 10) ---

// Id «constructor», «__proto__», «toString» проходят проверку id. История замеров по ним не должна
// путаться с полями Object.prototype: иначе Авто никого не выбирает и меряет без паузы.
test('id constructor, __proto__, toString: Авто выбирает сервер и меряет с обычной паузой', async () => {
  const run = async (ids) => {
    const ping = Object.fromEntries(ids.map((id, i) => [id, 100 + i * 50]));
    const x = harness({ servers: ids, current: ids[0], ping });
    x.auto.start('start');
    await x.advance(10 * MIN);
    return { x, probes: x.measured.length };
  };
  const base = await run(['a', 'b', 'c']);
  for (const ids of [['constructor', 'b', 'c'], ['__proto__', 'b', 'c'], ['toString', 'valueOf', 'hasOwnProperty'], ['b', 'constructor']]) {
    const { x, probes } = await run(ids);
    assert.equal(x.mem.phase, 'watch', `${ids}: Авто не застрял в выборе`);
    assert.equal(x.view?.phase, 'watch', `${ids}: окну показан выбранный сервер`);
    assert.ok(probes <= base.probes * 2, `${ids}: ${probes} замеров против ${base.probes}`);
    assert.deepEqual(Object.keys(x.mem.hist).sort(), [...ids].sort(), `${ids}: история по каждому серверу`);
  }
  assert.equal(({}).constructor, Object, 'Object.prototype не тронут');
});

test('память Авто из storage.session с id __proto__ и constructor: продолжение без замеров подряд', async () => {
  const ids = ['__proto__', 'constructor', 'b'];
  const x = harness({ servers: ids, current: '__proto__', ping: { ['__proto__']: 100, constructor: 120, b: 130 } });
  // Как из storage.session: обычный объект после JSON, ключ «__proto__» — своё поле.
  const saved = JSON.parse(JSON.stringify({ phase: 'watch', mode: 'watch', lastFull: T0, lastSolo: T0, lastCompare: T0 }));
  saved.hist = JSON.parse(`{"__proto__":[[${T0},100]],"constructor":[[${T0},120]],"b":[[${T0},130]]}`);
  saved.left = JSON.parse(`{"constructor":${T0 - 1000}}`);
  x.auto.restore(saved);
  x.auto.start('resume');
  await x.advance(10 * MIN);
  assert.equal(x.chosen.length, 0, 'текущий отвечает — остаётся');
  assert.ok(x.measured.length <= 20, `${x.measured.length} замеров за 10 минут`);
  assert.equal(x.mem.hist.__proto__?.length > 1, true, 'история «__proto__» пополняется');
  assert.equal(Object.getPrototypeOf(x.mem.hist), null);
  assert.equal(Object.getPrototypeOf(x.mem.left), null);
});
