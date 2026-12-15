/**
 * Стейдж (architecture.md, розд. 9; крит. 14, 15): 2 VU окремого користувача, суміш і паузи
 * типового, 30 с прогріву + 120 с, без порогів SLO. Setup (поза виміром) реєструє чи логінить
 * користувача й створює 2 поїздки × 4 учасники × 100 витрат через API; teardown їх видаляє.
 * Email і пароль — лише з env (`PERF_STAGE_*`), у повідомлення помилок не потрапляють.
 */
import http from 'k6/http';

import {
  BASE_URL,
  JSON_HEADERS,
  iteration,
  login,
  mulberry32,
  options as scenarioOptions,
} from './lib.js';

export { handleSummary } from './lib.js';

const VUS = 2;
const REPEATS = 1;
const WINDOW_S = 120;
const TRIPS = 2;
const PARTICIPANTS = 4;
const EXPENSES = 100;
/** Префікс ключів ідемпотентності: унікальний на прогін, бо ключі стейджу живуть 24 год. */
const KEY_PREFIX = __ENV.KEY_PREFIX ?? '';
const rnd = mulberry32(__VU);

export const options = {
  ...scenarioOptions({ vus: VUS, repeats: REPEATS, windowS: WINDOW_S, slo: false }),
  // ~210 запитів setup на Render Free: перший прогін «до» — понад 10 хв (~3 с на POST, бо
  // кожен SQL — дорога Render → БД), тож запас і витрати двох поїздок парами (http.batch).
  setupTimeout: '25m',
  teardownTimeout: '5m',
};

function create(token, path, body, key) {
  const res = http.post(`${BASE_URL}${path}`, JSON.stringify(body), {
    headers: { ...JSON_HEADERS, authorization: `Bearer ${token}`, 'idempotency-key': key },
  });
  if (res.status !== 201) throw new Error(`POST ${path}: ${res.status}`);
  return res.json();
}

export function setup() {
  const email = __ENV.PERF_STAGE_EMAIL;
  const password = __ENV.PERF_STAGE_PASSWORD;
  const signup = http.post(`${BASE_URL}/auth/signup`, JSON.stringify({ email, password }), {
    headers: JSON_HEADERS,
  });
  if (signup.status !== 201 && signup.status !== 409) {
    throw new Error(`POST /auth/signup: ${signup.status}`);
  }
  const token = login(email, password);
  const amounts = mulberry32(0);
  const trips = [];
  for (let t = 0; t < TRIPS; t++) {
    const trip = create(
      token,
      '/trips',
      { name: `perf ${t + 1}`, currency: 'UAH' },
      `${KEY_PREFIX}t${t}`,
    );
    const participantIds = [];
    for (let p = 0; p < PARTICIPANTS; p++) {
      const body = { name: `p${p + 1}` };
      participantIds.push(
        create(token, `/trips/${trip.id}/participants`, body, `${KEY_PREFIX}t${t}-p${p}`).id,
      );
    }
    trips.push({ id: trip.id, participantIds });
  }
  // Витрати — парами, по одній на поїздку: різні поїздки не чекають одна одну на FOR UPDATE,
  // тож setup удвічі коротший; дані ті самі, що й послідовно (009, п. 28).
  for (let e = 0; e < EXPENSES; e++) {
    const requests = trips.map((trip, t) => {
      const body = {
        payerId: trip.participantIds[e % PARTICIPANTS],
        amount: 100 + Math.floor(amounts() * 999_901),
        description: 'k6',
        split: { mode: 'equal', participantIds: trip.participantIds },
      };
      return {
        method: 'POST',
        url: `${BASE_URL}/trips/${trip.id}/expenses`,
        body: JSON.stringify(body),
        params: {
          headers: {
            ...JSON_HEADERS,
            authorization: `Bearer ${token}`,
            'idempotency-key': `${KEY_PREFIX}t${t}-e${e}`,
          },
        },
      };
    });
    for (const res of http.batch(requests)) {
      if (res.status !== 201) throw new Error(`POST /trips/:id/expenses: ${res.status}`);
    }
  }
  return { token, trips };
}

export default function (data) {
  iteration({
    token: data.token,
    trips: data.trips,
    rnd,
    repeats: REPEATS,
    windowS: WINDOW_S,
    pause: true,
    keyPrefix: KEY_PREFIX,
  });
}

/** Прибирання (крит. 15): `DELETE /trips/:id` кожної створеної поїздки; статус — у лог. */
export function teardown(data) {
  for (const trip of data.trips) {
    const res = http.del(`${BASE_URL}/trips/${trip.id}`, null, {
      headers: { authorization: `Bearer ${data.token}` },
    });
    console.log(`PERF_DELETE ${res.status}`);
  }
}
