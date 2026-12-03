// Режим «Авто» (SPEC-AUTO.md): Waysplit сам держит самый быстрый сервер из кандидатов и уходит с
// пропавшего, лагающего или работающего с перебоями. Здесь только правила и расписание. Замеры,
// переключение и хранилище даёт Controller через io, поэтому всё проверяется на подделках
// (tests/auto.test.js).
//
// io:
//   state()                → { currentId, servers: [{ id, name, lastPingMs, lastPingAt }],
//                              candidates: [id], others: [id], readyAt } или null (Авто нечего делать).
//                              candidates — избранные (если есть) или все; others — остальные серверы;
//                              readyAt — когда ядро запустилось или сменился список серверов.
//   measure(ids, onResult) → Map id → { ms } (ответил), { ms: 0 } (не ответил) или { skip: true }
//                              (замер не вышел не по вине сервера: ядро не готово, компаньон не ответил).
//                              onResult(id, r) — каждый ответ по мере прихода.
//   choose(id, info)       — сделать сервер текущим (тот же — только сообщение); info: { reason, from, ms }.
//   save(mem, view)        — память Авто (storage.session) и что показать окнам.
//   event(kind)            — событие для журнала ('nobody' — ни один сервер не ответил).
//
// Заход — замер нескольких серверов одновременно. Неудача засчитывается, только если в том же заходе
// ответил кто-то другой: молчат все — виновата сеть компьютера, такие замеры не считаются никуда.

// Все числа — здесь (SPEC-AUTO.md, раздел 5.8). tune() меняет их для проверки в Chrome.
export const AUTO = {
  url: 'https://www.gstatic.com/generate_204', // адрес замера — как у пинга
  timeoutMs: 5000, // замер без ответа за это время — «не ответил»
  checkMs: 60e3, // проверка текущего
  recheckMs: 10e3, // перепроверка после засчитанной неудачи
  goneFails: 3, // «пропал» — столько засчитанных неудач подряд
  signalGapMs: 15e3, // внеочередная проверка по сигналу Chrome — не чаще
  batch: 8, // замеров одновременно
  raceWaitMs: 2000, // при выборе ждём ответов первой восьмёрки
  raceMaxMs: 5000, // ...а если за raceWaitMs никто не ответил — первого ответившего до стольких
  keepRatio: 1.2, // при старте прошлый выбор остаётся, если медленнее самого быстрого меньше чем на 20%
  keepMs: 50, // ...или меньше чем на 50 мс
  startWindowMs: 120e3, // после старта — быстрый переход к заметно лучшему, без сообщения
  roundMs: 60 * 60e3, // полный круг
  reserve: 3, // запасных в сравнении и в перепроверке
  goneBatch: 7, // в последней перепроверке перед переходом — лучших кандидатов
  compareMs: 10 * 60e3, // плановое сравнение
  fastCompareMs: 60e3, // сравнение при подозрении
  calmMs: 5 * 60e3, // подозрение не подтвердилось — столько без внеочередных сравнений
  streak: 3, // сравнений подряд с перевесом для перехода
  betterRatio: 0.7, // «заметно лучше»: не больше 70% оценки текущего...
  betterMs: 150, // ...и меньше хотя бы на 150 мс
  suspectRatio: 2, // подозрение: замер хуже обычного в 2 раза...
  suspectMs: 300, // ...и хотя бы на 300 мс
  baselineMs: 15 * 60e3, // обычная задержка — медиана удачных замеров за это время...
  baselineMin: 5, // ...если их не меньше
  failAsMs: 5000, // «не ответил» в оценке
  unstableFails: 3, // перебои: столько неудач...
  unstableOf: 10, // ...из стольких последних замеров
  holdMs: 10 * 60e3, // после перехода — столько без переходов из-за качества
  noReturnMs: 10 * 60e3, // на брошенный сервер не возвращаться
  perHour: 3, // переходов из-за качества в час
  ignoreAfterCoreMs: 15e3, // неудачи сразу после запуска ядра не считаются
  ignoreAfterWakeMs: 30e3, // ...и после сна компьютера
  wakeGapMs: 3 * 60e3, // сон — таймер опоздал больше чем на столько
  nobodyFullMs: 10 * 60e3, // никто не отвечает — широкий заход раз в столько
  noteMs: 30 * 60e3, // сообщение о смене на Главной
  noteName: 12, // имя в сообщениях Авто — до стольких знаков вместе с многоточием
  history: 10, // замеров на сервер в памяти
  freshMs: 60 * 60e3, // прошлый пинг моложе часа годится для порядка кандидатов
};

// Причины смены, о которых окно пишет на Главной (остальные — только журнал).
export const NOTE_REASONS = new Set(['gone', 'slow', 'unstable', 'favorites', 'removed']);
const QUALITY = new Set(['slow', 'unstable']);
const LEAVE = new Set(['gone', 'slow', 'unstable', 'favorites']);

// --- чистые правила (история — [[время, мс], …], 0 мс — засчитанная неудача) ---

// scoreOf — оценка: среднее трёх последних замеров, неудача — failAsMs. null — замеров нет.
export function scoreOf(list = [], n = AUTO) {
  const last = list.slice(-3);
  if (!last.length) return null;
  return last.reduce((sum, [, ms]) => sum + (ms > 0 ? ms : n.failAsMs), 0) / last.length;
}

// baselineOf — обычная задержка: медиана удачных замеров за baselineMs, если их не меньше baselineMin.
export function baselineOf(list = [], now, n = AUTO) {
  const ok = list.filter(([at, ms]) => ms > 0 && now - at <= n.baselineMs).map(([, ms]) => ms).sort((a, b) => a - b);
  if (ok.length < n.baselineMin) return null;
  const mid = ok.length >> 1;
  return ok.length % 2 ? ok[mid] : (ok[mid - 1] + ok[mid]) / 2;
}

// unstableOf — перебои: не меньше unstableFails неудач из последних unstableOf, но не goneFails подряд.
export function unstableOf(list = [], n = AUTO) {
  const last = list.slice(-n.unstableOf);
  const fails = last.filter(([, ms]) => !(ms > 0)).length;
  const tail = list.slice(-n.goneFails);
  return fails >= n.unstableFails && !(tail.length === n.goneFails && tail.every(([, ms]) => !(ms > 0)));
}

// suspicious — замер текущего заметно хуже его обычной задержки.
export function suspicious(ms, base, n = AUTO) {
  return base > 0 && ms > 0 && ms >= n.suspectRatio * base && ms >= base + n.suspectMs;
}

// noticeablyBetter — запасной с замером ms заметно лучше текущего с оценкой cur.
export function noticeablyBetter(cur, ms, n = AUTO) {
  return cur > 0 && ms > 0 && ms <= n.betterRatio * cur && cur - ms >= n.betterMs;
}

// keepPrevious — при старте прошлый выбор остаётся: медленнее самого быстрого меньше чем на 20% или на 50 мс.
export function keepPrevious(prevMs, bestMs, n = AUTO) {
  return prevMs > 0 && bestMs > 0 && (prevMs - bestMs < n.keepMs || prevMs < bestMs * n.keepRatio);
}

// shortName — имя для сообщений Авто: не длиннее max знаков вместе с многоточием.
export function shortName(name, max = AUTO.noteName) {
  const chars = [...String(name ?? '').trim()];
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

// byId — словарь по id сервера без прототипа: id «constructor», «__proto__» или «toString» — обычные
// ключи, а не поля Object.prototype (иначе Авто не находит историю и меряет без паузы). from — такой
// же словарь из storage.session: там он обычный объект; берутся только свои поля с подходящим значением.
function byId(from, ok) {
  const out = Object.create(null);
  if (from && typeof from === 'object' && !Array.isArray(from)) {
    for (const [id, v] of Object.entries(from)) if (ok(v)) out[id] = v;
  }
  return out;
}

function emptyMem() {
  return {
    hist: byId(), // id → [[время, мс], …]
    left: byId(), // id → когда брошен
    fails: 0, // засчитанные неудачи текущего подряд
    streak: 0, // сравнений подряд с перевесом
    streakFailed: false, // за эти сравнения текущий хоть раз не ответил
    lastSwitch: 0,
    quality: [], // когда были переходы из-за качества
    lastSolo: 0,
    lastCompare: 0,
    lastFull: 0,
    lastRound: 0,
    lastSignal: 0,
    calmUntil: 0,
    chosenMs: 0, // замер, с которым сервер выбран
    startUntil: 0, // до этого времени — быстрый переход после старта
    ms: 0, // последний удачный замер текущего
    mode: 'watch', // watch | confirm | compare | nobody
    phase: 'watch', // для окон: choosing | watch | searching | nobody
  };
}

export class Auto {
  constructor({ io, timers = globalThis, now = Date.now, numbers = AUTO }) {
    Object.assign(this, { io, timers, now });
    this.n = { ...AUTO, ...numbers };
    this.mem = emptyMem();
    this.running = false;
    this.gen = 0;
    this.timer = null;
    this.expected = 0;
    this.ignoreUntil = 0;
    this.queue = Promise.resolve();
  }

  // restore — память из storage.session (фон перезапускался, сеанс браузера тот же).
  restore(mem) {
    if (!mem || typeof mem !== 'object' || Array.isArray(mem)) return;
    this.mem = { ...emptyMem(), ...mem, hist: byId(mem.hist, Array.isArray), left: byId(mem.left, Number.isFinite) };
  }

  // tune — другие числа (крючок для tools/chrome-check.js).
  tune(numbers = {}) {
    for (const [k, v] of Object.entries(numbers)) if (k in AUTO && typeof v === typeof AUTO[k]) this.n[k] = v;
    if (this.running && !this.busy) this.#plan();
    return { ...this.n };
  }

  get view() {
    return this.running ? { phase: this.mem.phase, ms: this.mem.ms || null } : null;
  }

  // start — Авто стал нужен. kind: 'start' — включили VPN или запустили Chrome (прошлый выбор
  // остаётся, если почти не хуже); 'pick' — выбрали строку «Авто» (самый быстрый сразу); 'resume' —
  // продолжение (перезапуск ради обновления, перезапуск фона, ядро упало и поднялось).
  start(kind = 'start') {
    if (this.running) return this.queue;
    this.running = true;
    this.gen++;
    this.expected = 0;
    return this.#enqueue(() => this.#begin(kind));
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.gen++;
    this.timers.clearTimeout(this.timer);
    this.timer = null;
    this.io.save(this.mem, null);
  }

  // signal — признак беды со стороны (ошибка прокси, окно не дождалось пинга): проверить текущий сразу.
  signal() {
    if (!this.running || this.mem.mode !== 'watch' || this.busy) return;
    const now = this.now();
    if (now - this.mem.lastSignal < this.n.signalGapMs) return;
    this.mem.lastSignal = now;
    this.#enqueue(async () => {
      const S = await this.#state();
      if (S) await this.#solo(S);
    });
  }

  // fastest — «Самый быстрый» в режиме Авто: все кандидаты сразу, самый быстрый, Авто остаётся.
  fastest() {
    if (!this.running) return Promise.resolve(null);
    return this.#enqueue(async () => {
      const S = await this.#state();
      return S ? this.#fastest(S) : null;
    });
  }

  // replaced — текущий сервер пропал (подписка или человек): выбрать заново. from — { id, name };
  // reason 'removed' — с сообщением на Главной, 'user' — молча.
  replaced(from, reason = 'removed') {
    if (!this.running) return Promise.resolve();
    return this.#enqueue(async () => {
      const S = await this.#state();
      if (S) await this.#race(S, { keep: false, reason, from });
    });
  }

  // --- очередь и расписание ---

  #enqueue(fn) {
    const gen = this.gen;
    const job = this.queue.then(async () => {
      if (gen !== this.gen || !this.running) return null;
      this.timers.clearTimeout(this.timer);
      this.timer = null;
      this.busy = true;
      try {
        return await fn();
      } finally {
        this.busy = false;
        if (gen === this.gen && this.running) {
          this.#tidy();
          this.#plan();
          await this.io.save(this.mem, this.view);
        }
      }
    });
    this.queue = job.catch(() => {});
    return job;
  }

  #alive(gen) {
    return gen === this.gen && this.running;
  }

  #plan() {
    this.timers.clearTimeout(this.timer);
    const { at, what } = this.#next();
    const delay = Math.max(0, at - this.now());
    this.expected = this.now() + delay;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      this.#enqueue(() => this.#tick(what));
    }, delay);
  }

  #next() {
    const m = this.mem;
    const n = this.n;
    if (m.mode === 'confirm') return { at: m.lastRound + n.recheckMs, what: 'confirm' };
    if (m.mode === 'compare') return { at: m.lastRound + n.fastCompareMs, what: 'compare' };
    if (m.mode === 'nobody') {
      const at = m.lastRound + n.checkMs;
      return { at, what: at - m.lastFull >= n.nobodyFullMs ? 'nobodyWide' : 'nobody' };
    }
    const options = [
      { at: m.lastFull + n.roundMs, what: 'full' },
      ...(m.planned ? [{ at: m.lastCompare + n.compareMs, what: 'compare' }] : []),
      { at: m.lastSolo + n.checkMs, what: 'solo' },
    ];
    return options.reduce((a, b) => (b.at < a.at ? b : a));
  }

  #sleep(ms) {
    return new Promise((r) => this.timers.setTimeout(r, ms));
  }

  #tidy() {
    const now = this.now();
    const m = this.mem;
    for (const [id, at] of Object.entries(m.left)) if (now - at >= this.n.noReturnMs) delete m.left[id];
    m.quality = m.quality.filter((at) => now - at < 3600e3);
  }

  async #tick(what) {
    const now = this.now();
    // Таймер опоздал на минуты — компьютер спал: сеть ещё встаёт, неудачи 30 с не считаются,
    // потом полный круг, без быстрого перехода.
    if (this.expected && now - this.expected > this.n.wakeGapMs) {
      const m = this.mem;
      this.ignoreUntil = now + this.n.ignoreAfterWakeMs;
      Object.assign(m, { mode: 'watch', fails: 0, streak: 0, streakFailed: false, startUntil: 0 });
      if (m.phase !== 'nobody') m.phase = 'watch';
      m.lastFull = now - this.n.roundMs + this.n.ignoreAfterWakeMs;
      m.lastSolo = now - this.n.checkMs + this.n.ignoreAfterWakeMs;
      return;
    }
    const S = await this.#state();
    if (!S) return;
    if (what === 'solo') return this.#solo(S);
    if (what === 'confirm') return this.#confirm(S);
    if (what === 'compare') return this.#compare(S, { fast: this.mem.mode === 'compare' });
    if (what === 'full') return this.#full(S);
    return this.#nobodyCheck(S, what === 'nobodyWide');
  }

  async #state() {
    const raw = await this.io.state();
    if (!raw?.currentId) return null;
    const S = { ...raw, byId: new Map(raw.servers.map((s) => [s.id, s])) };
    S.current = S.byId.get(S.currentId);
    if (!S.current) return null;
    S.isCandidate = (id) => S.candidates.includes(id);
    this.mem.planned = S.isCandidate(S.currentId);
    this.ignoreUntil = Math.max(this.ignoreUntil, (S.readyAt || 0) + this.n.ignoreAfterCoreMs);
    for (const id of Object.keys(this.mem.hist)) if (!S.byId.has(id)) delete this.mem.hist[id];
    return S;
  }

  // --- порядок и выбор ---

  // #known — последний известный замер сервера: из памяти Авто или прошлый пинг (моложе часа).
  #known(S, id) {
    const last = this.mem.hist[id]?.at(-1);
    if (last) return last[1] > 0 ? last[1] : -1;
    const s = S.byId.get(id);
    return s?.lastPingMs > 0 && this.now() - (s.lastPingAt || 0) <= this.n.freshMs ? s.lastPingMs : 0;
  }

  #isLeft(id) {
    const at = this.mem.left[id];
    return at !== undefined && this.now() - at < this.n.noReturnMs;
  }

  // #best — k лучших из pool без текущего: сначала известные по возрастанию, потом неизвестные по
  // порядку списка, последними — не ответившие. Брошенные недавно — только если allowLeft.
  #best(S, pool, k, { allowLeft = false } = {}) {
    const rank = pool
      .filter((id) => id !== S.currentId && S.byId.has(id) && (allowLeft || !this.#isLeft(id)))
      .map((id, i) => ({ id, i, ms: this.#known(S, id) }));
    const group = (x) => (x.ms > 0 ? 0 : x.ms === 0 ? 1 : 2);
    rank.sort((a, b) => group(a) - group(b) || (group(a) === 0 ? a.ms - b.ms : a.i - b.i));
    return rank.slice(0, k).map((x) => x.id);
  }

  // #pool — с кем сравнивать: кандидаты без текущего; если их нет, а текущий не кандидат — остальные.
  #pool(S) {
    const c = S.candidates.filter((id) => id !== S.currentId);
    return c.length || S.isCandidate(S.currentId) ? c : S.others.filter((id) => id !== S.currentId);
  }

  // #pick — из ответивших (по возрастанию): кандидат, не брошенный; другой, не брошенный; брошенные —
  // только если больше никто не ответил.
  #pick(S, answered) {
    const free = (a) => !this.#isLeft(a.id) && a.id !== S.currentId;
    const tiers = [
      answered.filter((a) => free(a) && S.isCandidate(a.id)),
      answered.filter((a) => free(a)),
      answered.filter((a) => a.id !== S.currentId && S.isCandidate(a.id)),
      answered.filter((a) => a.id !== S.currentId),
    ];
    return tiers.find((x) => x.length)?.[0] || null;
  }

  // --- заходы ---

  // #round — замер ids одним заходом. wide — молчат все: спросить остальных кандидатов, потом
  // остальные серверы, пока кто-нибудь не ответит. Засчитывается заход, где кто-то ответил.
  async #round(S, ids, { wide = false, onResult = null } = {}) {
    const gen = this.gen;
    ids = [...new Set(ids)].filter((id) => S.byId.has(id));
    const res = await this.io.measure(ids, onResult);
    if (!this.#alive(gen)) return { skipped: true, res };
    const answered = () => [...res.values()].some((r) => r.ms > 0);
    if (wide && !answered()) {
      const rest = [...S.candidates, ...S.others].filter((id) => !res.has(id) && S.byId.has(id));
      for (let i = 0; i < rest.length && !answered(); i += this.n.batch) {
        const more = await this.io.measure(rest.slice(i, i + this.n.batch));
        if (!this.#alive(gen)) return { skipped: true, res };
        for (const [id, r] of more) res.set(id, r);
      }
    }
    const now = this.now();
    // Сразу после запуска ядра и после сна неудачи не считаются: сеть или ядро ещё встают.
    if (now < this.ignoreUntil) for (const [id, r] of res) if (!(r.ms > 0)) res.set(id, { skip: true });
    const vals = [...res.values()];
    this.mem.lastRound = now;
    if (!vals.length || vals.every((r) => r.skip)) return { skipped: true, res };
    const valid = answered();
    if (valid) this.#record(res, now);
    const list = [...res].filter(([, r]) => r.ms > 0).map(([id, r]) => ({ id, ms: r.ms })).sort((a, b) => a.ms - b.ms);
    return { res, valid, silent: !valid, answered: list, cur: res.get(S.currentId) || { skip: true } };
  }

  #record(res, now) {
    for (const [id, r] of res) {
      if (r.skip) continue;
      const list = (this.mem.hist[id] ||= []);
      list.push([now, r.ms > 0 ? r.ms : 0]);
      if (list.length > this.n.history) list.splice(0, list.length - this.n.history);
    }
  }

  // --- что делать ---

  async #begin(kind) {
    const S = await this.#state();
    if (!S) return;
    const m = this.mem;
    if (kind === 'resume') {
      Object.assign(m, { mode: 'watch', fails: 0, streak: 0, streakFailed: false, startUntil: 0 });
      if (m.phase !== 'nobody') m.phase = 'watch';
      if (!Object.keys(m.hist).length) m.lastFull = 0; // память пуста — полный круг сразу, без быстрого перехода
      m.lastSolo = Math.min(m.lastSolo, this.now() - this.n.checkMs + 5000);
      return;
    }
    await this.#race(S, { keep: kind === 'start', reason: kind });
  }

  // #race — выбор при старте: первая восьмёрка одновременно, ждём до raceWaitMs и берём самого
  // быстрого; никто не ответил за это время — первого ответившего до raceMaxMs. keep — прошлый
  // выбор остаётся, если почти не хуже (поправка автора 3). Потом — полный круг с быстрым переходом.
  async #race(S, { keep, reason, from = null, tries = 0 }) {
    const gen = this.gen;
    const m = this.mem;
    m.phase = 'choosing';
    await this.io.save(m, this.view);
    const prev = keep && S.isCandidate(S.currentId) ? S.currentId : null;
    const pool = S.candidates.length ? S.candidates : S.others;
    const first = [...new Set([...(prev ? [prev] : []), ...this.#best({ ...S, currentId: prev }, pool, this.n.batch, { allowLeft: true })])].slice(0, this.n.batch);
    const got = new Map();
    let firstOk;
    const okSeen = new Promise((r) => { firstOk = r; });
    const done = this.#round(S, first, {
      onResult: (id, r) => {
        got.set(id, r);
        if (r.ms > 0) firstOk();
      },
    });
    await Promise.race([done, this.#sleep(this.n.raceWaitMs)]);
    if (![...got.values()].some((r) => r.ms > 0)) await Promise.race([done, okSeen, this.#sleep(this.n.raceMaxMs - this.n.raceWaitMs)]);
    if (!this.#alive(gen)) return;
    let answered = [...got].filter(([, r]) => r.ms > 0).map(([id, r]) => ({ id, ms: r.ms })).sort((a, b) => a.ms - b.ms);
    if (!answered.length) {
      // Первая восьмёрка молчит — дождаться её и спросить остальных.
      const r = await done;
      if (!this.#alive(gen)) return;
      const more = r.skipped || r.valid ? r : await this.#round(S, [...pool, ...S.others].filter((id) => !first.includes(id)), { wide: true });
      if (!this.#alive(gen)) return;
      answered = more.answered || [];
      if (!answered.length) {
        if (more.skipped && tries < 5) {
          // Ядро ещё встаёт или компаньон занят — попробовать ещё раз чуть позже.
          await this.#sleep(3000);
          const fresh = this.#alive(gen) ? await this.#state() : null;
          if (fresh && this.#alive(gen)) await this.#race(fresh, { keep, reason, from, tries: tries + 1 });
          return;
        }
        return this.#nobody();
      }
    }
    const cands = answered.filter((a) => S.isCandidate(a.id));
    const best = (cands.length ? cands : answered)[0];
    const prevMs = prev ? got.get(prev)?.ms : 0;
    const stay = prev && keepPrevious(prevMs, best.ms, this.n);
    const pick = stay ? { id: prev, ms: prevMs } : best;
    const why = from ? reason : !cands.length && S.candidates.length && !S.isCandidate(pick.id) ? 'favorites' : reason;
    if (pick.id !== S.currentId || from) {
      await this.io.choose(pick.id, { reason: why, from: from || { id: S.current.id, name: S.current.name }, ms: pick.ms });
    }
    if (!this.#alive(gen)) return;
    const now = this.now();
    // Все кандидаты уже были в первой восьмёрке — полный круг не нужен; иначе остальные — сразу следом.
    const all = pool.every((id) => first.includes(id));
    Object.assign(m, {
      mode: 'watch', phase: 'watch', fails: 0, streak: 0, streakFailed: false, chosenMs: pick.ms, ms: pick.ms,
      lastSolo: now, lastCompare: now, lastSwitch: pick.id !== S.currentId ? now : m.lastSwitch,
      startUntil: all ? 0 : now + this.n.startWindowMs, lastFull: all ? now : 0,
    });
    await done; // ответы первой восьмёрки, пришедшие позже, тоже в память
  }

  // #solo — проверка одного текущего. Его неудача сама по себе не засчитывается (может молчать сеть
  // компьютера): сразу заход с запасными.
  async #solo(S) {
    const r = await this.#round(S, [S.currentId]);
    this.mem.lastSolo = this.now();
    if (r.skipped || r.cur.skip) return;
    if (r.cur.ms > 0) return this.#curOk(S, r.cur.ms);
    return this.#confirm(S);
  }

  // #confirm — перепроверка текущего вместе с запасными (в последней перед переходом — с лучшими
  // кандидатами). Молчат все — спросить остальных; не ответил никто — виновата сеть компьютера.
  async #confirm(S) {
    const last = this.mem.fails + 1 >= this.n.goneFails;
    const ids = [S.currentId, ...this.#best(S, this.#pool(S), last ? this.n.goneBatch : this.n.reserve)];
    const r = await this.#round(S, ids, { wide: true });
    this.mem.lastSolo = this.now();
    if (r.skipped || r.cur.skip) return;
    if (r.silent) return this.#nobody();
    return this.#evaluate(S, r, { degraded: true });
  }

  #nobody() {
    const m = this.mem;
    if (m.phase !== 'nobody') this.io.event?.('nobody');
    Object.assign(m, { mode: 'nobody', phase: 'nobody', fails: 0, streak: 0, streakFailed: false });
  }

  async #nobodyCheck(S, wide) {
    const ids = [S.currentId, ...this.#best(S, this.#pool(S), this.n.reserve)];
    const r = await this.#round(S, ids, { wide });
    if (wide) this.mem.lastFull = this.now();
    if (r.skipped || r.cur.skip || r.silent) return;
    return this.#evaluate(S, r, { degraded: true });
  }

  // #curOk — одиночная проверка: текущий ответил. Заметно хуже обычного или перебои — сравнить сразу.
  async #curOk(S, ms) {
    const m = this.mem;
    m.ms = ms;
    m.fails = 0;
    if (m.phase !== 'choosing') m.phase = 'watch';
    if (m.mode === 'confirm' || m.mode === 'nobody') m.mode = 'watch';
    if (this.now() < m.calmUntil) return;
    const list = m.hist[S.currentId] || [];
    const base = baselineOf(list, this.now(), this.n) ?? (m.chosenMs || null);
    if (suspicious(ms, base, this.n) || unstableOf(list, this.n)) await this.#compare(S, { fast: true });
  }

  // #compare — текущий и 3 запасных одним заходом.
  async #compare(S, { fast = false } = {}) {
    const m = this.mem;
    m.lastCompare = this.now();
    const reserve = this.#best(S, this.#pool(S), this.n.reserve);
    if (!reserve.length) {
      m.mode = 'watch';
      return;
    }
    const r = await this.#round(S, [S.currentId, ...reserve]);
    m.lastSolo = this.now();
    if (r.skipped || r.cur.skip) return;
    if (r.silent) return this.#confirm(S); // молчат все — проверить шире: сеть или сервер
    return this.#evaluate(S, r, { degraded: fast });
  }

  // #evaluate — итог захода, где ответил хоть кто-то (значит, сеть компьютера жива): неудача текущего
  // засчитывается; оценка текущего (среднее трёх последних, неудача — 5000 мс) сравнивается с лучшим
  // запасным. «Пропал» — goneFails неудач подряд, переход сразу. Заметно лучше streak заходов подряд —
  // переход из-за качества, если не мешают пауза и предел в час. Сервер не из кандидатов (запасной,
  // снятый со звёздочки) Авто без причины не бросает: сравнение — только когда он сам стал хуже
  // (degraded — подозрение, неудача, перебои).
  async #evaluate(S, r, { degraded = false } = {}) {
    const m = this.mem;
    const ok = r.cur.ms > 0;
    if (ok) {
      m.ms = r.cur.ms;
      m.fails = 0;
      if (m.phase !== 'choosing') m.phase = 'watch';
    } else {
      m.fails++;
      m.phase = 'searching';
    }
    const list = m.hist[S.currentId] || [];
    const quality = S.isCandidate(S.currentId) || degraded || !ok || unstableOf(list, this.n);
    const pool = new Set(this.#pool(S));
    const best = r.answered.find((a) => a.id !== S.currentId && pool.has(a.id) && !this.#isLeft(a.id));
    if (quality && best && noticeablyBetter(scoreOf(list, this.n), best.ms, this.n)) {
      m.streak++;
      if (list.slice(-3).some(([, ms]) => !(ms > 0))) m.streakFailed = true;
    } else {
      m.streak = 0;
      m.streakFailed = false;
    }
    if (m.fails >= this.n.goneFails) {
      const pick = this.#pick(S, r.answered);
      if (pick) {
        const reason = S.candidates.length && S.others.length && !S.isCandidate(pick.id) ? 'favorites' : 'gone';
        return this.#switch(S, pick, reason);
      }
    } else if (m.streak >= this.n.streak) {
      if (this.#qualityAllowed()) return this.#switch(S, best, m.streakFailed ? 'unstable' : 'slow');
      m.streak = 0;
      m.streakFailed = false;
    }
    if (m.fails > 0) m.mode = 'confirm';
    else if (m.streak > 0) m.mode = 'compare';
    else {
      if (m.mode === 'compare' || degraded) m.calmUntil = this.now() + this.n.calmMs; // подозрение не подтвердилось
      m.mode = 'watch';
    }
  }

  #qualityAllowed() {
    const now = this.now();
    return now - this.mem.lastSwitch >= this.n.holdMs && this.mem.quality.filter((at) => now - at < 3600e3).length < this.n.perHour;
  }

  // #full — полный круг: все кандидаты. Сразу после старта (startUntil) — переход к заметно лучшему
  // без ожидания и без сообщения.
  async #full(S) {
    const m = this.mem;
    const r = await this.#round(S, [S.currentId, ...S.candidates]);
    const now = this.now();
    m.lastFull = now;
    m.lastSolo = now;
    if (r.skipped || r.cur.skip) return;
    if (r.silent) return this.#confirm(S);
    if (m.startUntil > now && r.cur.ms > 0) {
      m.startUntil = 0;
      const best = r.answered.find((a) => a.id !== S.currentId && S.isCandidate(a.id));
      if (best && noticeablyBetter(r.cur.ms, best.ms, this.n)) return this.#switch(S, best, 'start');
    }
    m.startUntil = 0;
    return this.#evaluate(S, r);
  }

  async #fastest(S) {
    const r = await this.#round(S, [S.currentId, ...S.candidates], { wide: true });
    this.mem.lastFull = this.now();
    if (r.skipped || r.silent) return null;
    const cands = r.answered.filter((a) => S.isCandidate(a.id));
    const best = (cands.length ? cands : r.answered)[0];
    if (best.id !== S.currentId) await this.#switch(S, best, 'fastest');
    else Object.assign(this.mem, { ms: best.ms, chosenMs: best.ms, phase: 'watch', mode: 'watch', fails: 0 });
    return best;
  }

  async #switch(S, pick, reason) {
    const now = this.now();
    const m = this.mem;
    await this.io.choose(pick.id, { reason, from: { id: S.current.id, name: S.current.name }, ms: pick.ms });
    if (LEAVE.has(reason)) m.left[S.current.id] = now;
    if (QUALITY.has(reason)) m.quality.push(now);
    Object.assign(m, {
      lastSwitch: now, fails: 0, streak: 0, streakFailed: false, chosenMs: pick.ms, ms: pick.ms,
      mode: 'watch', phase: 'watch', lastSolo: now, lastCompare: now, calmUntil: 0,
    });
  }
}
