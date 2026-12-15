/**
 * Стрес (spec «Сценарії й методика»; architecture.md, розд. 5.1): суміш типового, 5 VU без пауз
 * з токеном власника №51 у його велику поїздку №1; порогів SLO немає (003, п. 15).
 */
import { iteration, login, mulberry32, options as scenarioOptions } from './lib.js';

export { handleSummary } from './lib.js';

const VUS = 5;
const WINDOW_S = 60;
const REPEATS = Number(__ENV.REPEATS ?? '5');
const fixtures = JSON.parse(open('./fixtures.json'));
const rnd = mulberry32(__VU);

export const options = scenarioOptions({
  vus: VUS,
  repeats: REPEATS,
  windowS: WINDOW_S,
  slo: false,
});

/** Один логін, поза виміром (005, п. 20). */
export function setup() {
  return { token: login(fixtures.stress.email, __ENV.PERF_PASSWORD) };
}

export default function (data) {
  iteration({
    token: data.token,
    trips: [fixtures.stress.trip],
    rnd,
    repeats: REPEATS,
    windowS: WINDOW_S,
    pause: false,
  });
}
