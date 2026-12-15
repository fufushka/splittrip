/**
 * Типовий сценарій (spec «Сценарії й методика»; architecture.md, розд. 5.1): 50 VU, VU i —
 * власник i зі своїми 5 поїздками, пауза 1–3 с; пороги SLO на вікно виміру (крит. 3).
 */
import { iteration, login, mulberry32, options as scenarioOptions } from './lib.js';

export { handleSummary } from './lib.js';

const VUS = 50;
const WINDOW_S = 60;
const REPEATS = Number(__ENV.REPEATS ?? '5');
const fixtures = JSON.parse(open('./fixtures.json'));
const rnd = mulberry32(__VU);

export const options = scenarioOptions({
  vus: VUS,
  repeats: REPEATS,
  windowS: WINDOW_S,
  slo: true,
});

/** Лише логіни, поза виміром (005, п. 20); токен перевіряється на кожному запиті. */
export function setup() {
  if (fixtures.typical.length < VUS) {
    throw new Error(`fixtures.json: ${fixtures.typical.length} власників, потрібно ${VUS}`);
  }
  const owners = fixtures.typical.slice(0, VUS);
  return { tokens: owners.map((owner) => login(owner.email, __ENV.PERF_PASSWORD)) };
}

export default function (data) {
  iteration({
    token: data.tokens[__VU - 1],
    trips: fixtures.typical[__VU - 1].trips,
    rnd,
    repeats: REPEATS,
    windowS: WINDOW_S,
    pause: true,
  });
}
