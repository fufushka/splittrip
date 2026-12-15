/**
 * Модульні тести `balances`: формула балансу над сумами на учасника — одна для
 * `computeBalances` і для сум сховища (ADR-0012, ADR-0035; spec-fix-01 лаби 5, п. 3).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { balancesFromTotals } from '../../src/modules/balances/index.ts';
import { money } from '../../src/modules/money/index.ts';

describe('balances: balancesFromTotals (ADR-0035)', () => {
  // T12: усі 4 суми ненульові й різні — заміна будь-якого знака формули змінює баланс.
  it('баланс = сплачено − частки + перекази від − перекази до; порядок — порядок сум', () => {
    const balances = balancesFromTotals([
      {
        participantId: 'b',
        paid: money(1000),
        shares: money(300),
        transfersFrom: money(50),
        transfersTo: money(7),
      },
      {
        participantId: 'a',
        paid: money(0),
        shares: money(700),
        transfersFrom: money(7),
        transfersTo: money(50),
      },
    ]);
    assert.deepEqual(balances, [
      { participantId: 'b', amount: money(743) },
      { participantId: 'a', amount: money(-743) },
    ]);
  });
});
