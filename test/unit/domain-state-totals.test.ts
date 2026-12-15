/**
 * Модульні тести `trips/domain` для чотирьох операцій суміші без повного агрегату (ADR-0035;
 * spec-fix-01 лаби 5, п. 3, 4): витрата й переказ — над шапкою й учасниками (`TripState`), без
 * витрат і переказів; баланси й розрахунок — над 4 сумами на учасника (`TripTotals`). Правила й
 * коди помилок ті самі, що в лабі 2; частки й баланси — за `position`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { money } from '../../src/modules/money/index.ts';
import {
  balancesOfTotals,
  newExpense,
  newTransfer,
  settlementsOfTotals,
} from '../../src/modules/trips/domain.ts';
import type { ExpenseInput, TripState, TripTotals } from '../../src/modules/trips/index.ts';

/** Учасники не за `position`: порядок результату має братися з `position`, а не з масиву. */
const state: TripState = {
  id: 't',
  ownerId: 'u',
  name: 'Поїздка',
  currency: 'UAH',
  status: 'open',
  closedAt: null,
  createdAt: new Date(0),
  participants: [
    { id: 'b', name: 'B', position: 2 },
    { id: 'a', name: 'A', position: 1 },
  ],
};
const closed: TripState = { ...state, status: 'closed', closedAt: new Date(1) };

const equal = (amount: number, ...participantIds: string[]): ExpenseInput => ({
  payerId: 'b',
  amount: money(amount),
  description: 'Таксі',
  split: { mode: 'equal', participantIds },
});

const exact = (payerId: string, ...shares: [string, number][]): ExpenseInput => ({
  payerId,
  amount: money(shares.reduce((total, [, amount]) => total + amount, 0)),
  description: 'Вечеря',
  split: {
    mode: 'exact',
    shares: shares.map(([participantId, amount]) => ({ participantId, amount: money(amount) })),
  },
});

describe('trips/domain: newExpense над TripState (ADR-0035)', () => {
  // T13: залишок — першим за `position` (ADR-0010), частки — за `position`, не за запитом.
  it('поділ порівну [b, a] на 101 → частки [a 51, b 50]', () => {
    assert.deepEqual(newExpense(state, 'e', equal(101, 'b', 'a')), {
      id: 'e',
      payerId: 'b',
      amount: money(101),
      splitMode: 'equal',
      description: 'Таксі',
      shares: [
        { participantId: 'a', amount: money(51) },
        { participantId: 'b', amount: money(50) },
      ],
    });
  });

  // T14: точний поділ — частки за `position`, як їх повертає й сховище.
  it('точний поділ [b 30, a 70] → частки [a 70, b 30]', () => {
    assert.deepEqual(newExpense(state, 'e', exact('a', ['b', 30], ['a', 70])).shares, [
      { participantId: 'a', amount: money(70) },
      { participantId: 'b', amount: money(30) },
    ]);
  });

  // T15: I4, I3, I1, I6 і дублікат — ті самі коди, що й над повним агрегатом (лаба 2).
  it('закрита, чужий платник чи учасник, дублікат, частка < 1, Σ часток ≠ сума → помилка', () => {
    const cases: [TripState, ExpenseInput, string, string][] = [
      [closed, equal(100, 'a', 'b'), 'ConflictError', 'trip_closed'],
      [state, exact('x', ['a', 100]), 'DomainRuleError', 'unknown_participant'],
      [state, equal(100, 'a', 'x'), 'DomainRuleError', 'unknown_participant'],
      [state, equal(100, 'a', 'a'), 'DomainRuleError', 'duplicate_participant'],
      [state, equal(1, 'a', 'b'), 'DomainRuleError', 'share_too_small'],
      [
        state,
        { ...exact('a', ['a', 60], ['b', 40]), amount: money(99) },
        'DomainRuleError',
        'shares_sum_mismatch',
      ],
    ];
    for (const [trip, input, name, code] of cases) {
      assert.throws(() => newExpense(trip, 'e', input), { name, code });
    }
  });
});

describe('trips/domain: newTransfer над TripState (ADR-0035)', () => {
  // T16: переказ між учасниками відкритої поїздки; id — від сервісу.
  it('a → b 50 → переказ з id сервісу', () => {
    assert.deepEqual(newTransfer(state, 'tr', { fromId: 'a', toId: 'b', amount: money(50) }), {
      id: 'tr',
      fromId: 'a',
      toId: 'b',
      amount: money(50),
    });
  });

  // T17: I4, від ≠ кому, I3 — ті самі коди, що й над повним агрегатом (лаба 2).
  it('закрита, від = кому, чужий відправник чи отримувач → помилка', () => {
    const cases: [TripState, string, string, string, string][] = [
      [closed, 'a', 'b', 'ConflictError', 'trip_closed'],
      [state, 'a', 'a', 'DomainRuleError', 'same_participant'],
      [state, 'x', 'b', 'DomainRuleError', 'unknown_participant'],
      [state, 'a', 'x', 'DomainRuleError', 'unknown_participant'],
    ];
    for (const [trip, fromId, toId, name, code] of cases) {
      assert.throws(() => newTransfer(trip, 'tr', { fromId, toId, amount: money(50) }), {
        name,
        code,
      });
    }
  });
});

describe('trips/domain: balancesOfTotals і settlementsOfTotals (ADR-0035)', () => {
  const totals: TripTotals = {
    ...state,
    participants: [
      {
        id: 'b',
        name: 'B',
        position: 2,
        paid: money(0),
        shares: money(700),
        transfersFrom: money(7),
        transfersTo: money(50),
      },
      {
        id: 'a',
        name: 'A',
        position: 1,
        paid: money(1000),
        shares: money(300),
        transfersFrom: money(50),
        transfersTo: money(7),
      },
    ],
  };

  // T18: баланси — за `position`, а не за порядком, який віддало сховище; формула — `balances`.
  it('учасники [B (2), A (1)] → баланси [A 743, B −743]', () => {
    assert.deepEqual(balancesOfTotals(totals), [
      { participantId: 'a', amount: money(743) },
      { participantId: 'b', amount: money(-743) },
    ]);
  });

  // T19: розрахунок — `suggestTransfers` над тими самими балансами (ADR-0011).
  it('розрахунок: B платить A 743', () => {
    assert.deepEqual(settlementsOfTotals(totals), [{ fromId: 'b', toId: 'a', amount: money(743) }]);
  });
});
