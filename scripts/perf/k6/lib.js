/**
 * Спільне для сценаріїв k6 лаби 5 (architecture.md, розд. 5.1–5.3; ADR-0030): суміш операцій,
 * теги вікон, пороги, логін і підсумок у `/tmp/summary.json` (його забирає `docker cp`).
 * JavaScript, а не TS: k6 лише стирає типи, а `@types/k6` — нова залежність (розд. 5.2).
 */
import { sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';

export const BASE_URL = __ENV.BASE_URL ?? 'http://127.0.0.1:3000';
/** Прогрів поза виміром, с (spec «Стенд»). */
export const WARMUP_S = 30;
/** Операції суміші — значення тегу `mop` у вікні виміру. */
export const OPS = ['get_trip', 'get_balances', 'get_settlements', 'post_expense', 'post_transfer'];
const READS = OPS.slice(0, 3);
/** Записи 20%: витрати 15%, перекази 5%; читання 80% порівну (spec; 009, п. 28). */
const EXPENSE_PCT = 15;
const TRANSFER_PCT = 5;
const AMOUNT_MIN = 100;
const AMOUNT_MAX = 1_000_000;
const PAUSE_MIN_S = 1;
const PAUSE_MAX_S = 3;
export const JSON_HEADERS = { 'content-type': 'application/json' };

/** mulberry32: та сама послідовність для того самого зерна (`__VU`) у кожній серії. */
export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Пороги (розд. 5.3). Службові завжди виконуються: без порогу k6 не показує підметрику в
 * підсумку (П8). SLO типового — одне рішення на все вікно виміру (крит. 3; 009, п. 32).
 */
function thresholds(repeats, slo) {
  const all = {};
  const stats = (tag) => {
    all[`http_req_duration{${tag}}`] = ['p(50)>=0'];
    all[`http_req_failed{${tag}}`] = ['rate>=0'];
  };
  for (let win = 1; win <= repeats; win++) stats(`win:${win}`);
  for (const op of OPS) stats(`mop:${op}`);
  stats('phase:measure');
  if (slo) {
    all['http_req_duration{phase:measure}'] = ['p(95)<=200', 'p(99)<=500'];
    all['http_req_failed{phase:measure}'] = ['rate<0.01'];
  }
  return all;
}

/** Один `constant-vus` на прогрів + `repeats` вікон по `windowS`: один setup, без пауз між повторами. */
export function options({ vus, repeats, windowS, slo }) {
  return {
    scenarios: {
      load: { executor: 'constant-vus', vus, duration: `${WARMUP_S + repeats * windowS}s` },
    },
    thresholds: thresholds(repeats, slo),
    summaryTrendStats: ['min', 'med', 'p(95)', 'p(99)', 'max', 'avg'],
  };
}

/**
 * Теги за часом старту ітерації відносно старту сценарію (розд. 5.3). Час — за годинником
 * виконавця k6 (`progress` × тривалість), а не `Date.now() - startTime`: у VM Docker Desktop
 * годинник реального часу розходиться з ним (~10% під навантаженням), і останнє вікно
 * обрізалося б, бо сценарій закінчується за годинником виконавця (П8).
 */
function tags(op, repeats, windowS) {
  const elapsedS = exec.scenario.progress * (WARMUP_S + repeats * windowS);
  if (elapsedS < WARMUP_S) return { win: 'w', phase: 'warmup', mop: 'warmup' };
  const win = Math.min(repeats, 1 + Math.floor((elapsedS - WARMUP_S) / windowS));
  return { win: String(win), phase: 'measure', mop: op };
}

/** Крок паузи VU 1: на стільки, не більше, запізнюється мітка переходу під час паузи. */
const MARK_STEP_S = 0.1;
const marked = { measure: false, end: false };

/**
 * Межі вікна виміру для `npm run profile` (розд. 6): VU 1 друкує `PERF_PHASE <фаза> <epoch мс>`,
 * щойно вперше бачить фазу `measure` і кінець сценарію (`progress` = 1) — за годинником
 * виконавця, як і теги. Після кінця нових ітерацій немає, тож «кінець» VU 1 помічає після
 * запиту чи під час паузи. Решта VU і запити від цього не змінюються.
 */
function markPhase(repeats, windowS) {
  if (__VU !== 1) return;
  const progress = exec.scenario.progress;
  if (!marked.measure && progress * (WARMUP_S + repeats * windowS) >= WARMUP_S) {
    marked.measure = true;
    console.log(`PERF_PHASE measure ${Date.now()}`);
  }
  if (!marked.end && progress >= 1) {
    marked.end = true;
    console.log(`PERF_PHASE end ${Date.now()}`);
  }
}

/** Пауза; VU 1 спить кроками по `MARK_STEP_S`, щоб помітити перехід фази під час паузи. */
function pauseFor(seconds, repeats, windowS) {
  if (__VU !== 1) {
    sleep(seconds);
    return;
  }
  for (let left = seconds; left > 0; left -= MARK_STEP_S) {
    sleep(Math.min(MARK_STEP_S, left));
    markPhase(repeats, windowS);
  }
}

/** `POST /auth/login` застосунку → access-токен; без токена сценарій не має сенсу. */
export function login(email, password) {
  const res = http.post(`${BASE_URL}/auth/login`, JSON.stringify({ email, password }), {
    headers: JSON_HEADERS,
  });
  if (res.status !== 200) throw new Error(`POST /auth/login: ${res.status}`);
  return res.json('accessToken');
}

function pick(rnd, items) {
  return items[Math.floor(rnd() * items.length)];
}

/**
 * Одна ітерація VU = одна операція суміші над однією з поїздок (+ пауза). Порядок викликів
 * `rnd` фіксований, тож послідовність VU повторюється між серіями. VU 1 друкує межі вікна
 * виміру (`markPhase`), за якими профіль ріже ряди (розд. 6).
 */
export function iteration({ token, trips, rnd, repeats, windowS, pause, keyPrefix = '' }) {
  markPhase(repeats, windowS);
  const roll = rnd() * 100;
  let op;
  if (roll < EXPENSE_PCT) op = 'post_expense';
  else if (roll < EXPENSE_PCT + TRANSFER_PCT) op = 'post_transfer';
  else {
    const share = (roll - EXPENSE_PCT - TRANSFER_PCT) / (100 - EXPENSE_PCT - TRANSFER_PCT);
    op = READS[Math.min(READS.length - 1, Math.floor(share * READS.length))];
  }
  const trip = pick(rnd, trips);
  const url = `${BASE_URL}/trips/${trip.id}`;
  const params = {
    headers: { ...JSON_HEADERS, authorization: `Bearer ${token}` },
    tags: tags(op, repeats, windowS),
  };
  if (op === 'get_trip') http.get(url, params);
  else if (op === 'get_balances') http.get(`${url}/balances`, params);
  else if (op === 'get_settlements') http.get(`${url}/settlements`, params);
  else {
    // Ключ на кожному POST — як клієнт із ретраями (ADR-0019; 009, п. 28).
    params.headers['idempotency-key'] = `${keyPrefix}k${__VU}-${__ITER}`;
    const ids = trip.participantIds;
    const amount = AMOUNT_MIN + Math.floor(rnd() * (AMOUNT_MAX - AMOUNT_MIN + 1));
    if (op === 'post_expense') {
      const body = {
        payerId: pick(rnd, ids),
        amount,
        description: 'k6',
        split: { mode: 'equal', participantIds: ids },
      };
      http.post(`${url}/expenses`, JSON.stringify(body), params);
    } else {
      const from = Math.floor(rnd() * ids.length);
      const to = (from + 1 + Math.floor(rnd() * (ids.length - 1))) % ids.length;
      const body = { fromId: ids[from], toId: ids[to], amount };
      http.post(`${url}/transfers`, JSON.stringify(body), params);
    }
  }
  markPhase(repeats, windowS);
  if (pause) pauseFor(PAUSE_MIN_S + rnd() * (PAUSE_MAX_S - PAUSE_MIN_S), repeats, windowS);
}

/** Підсумок без `setup_data` (там токени) — у файл, який оркестратор забирає `docker cp`. */
export function handleSummary(data) {
  return { '/tmp/summary.json': JSON.stringify({ metrics: data.metrics, state: data.state }) };
}
