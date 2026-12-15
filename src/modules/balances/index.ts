/**
 * Публічна точка входу модуля `balances` (architecture.md лаби 1, розд. 2).
 * Чисті обчислення: `balancesFromTotals`, `computeBalances` (ADR-0012, ADR-0035),
 * `suggestTransfers` (ADR-0011).
 */
import { type Money, ZERO, add, money, subtract } from '../money/index.ts';

/** Баланс учасника: додатний — йому мають повернути, від'ємний — він винен. */
export interface Balance {
  readonly participantId: string;
  readonly amount: Money;
}

export interface SuggestedTransfer {
  readonly fromId: string;
  readonly toId: string;
  readonly amount: Money;
}

export interface ExpenseInput {
  readonly payerId: string;
  readonly amount: Money;
  readonly shares: readonly { readonly participantId: string; readonly amount: Money }[];
}

export interface TransferInput {
  readonly fromId: string;
  readonly toId: string;
  readonly amount: Money;
}

/** Суми учасника по всіх витратах і переказах поїздки — вхід формули балансу (ADR-0035). */
export interface ParticipantTotals {
  readonly participantId: string;
  /** Σ сум витрат, де учасник — платник. */
  readonly paid: Money;
  /** Σ його часток у витратах. */
  readonly shares: Money;
  /** Σ переказів від нього. */
  readonly transfersFrom: Money;
  /** Σ переказів йому. */
  readonly transfersTo: Money;
}

/**
 * `balance(p) = Σ сплачено p − Σ часток p + Σ переказів від p − Σ переказів до p`
 * (architecture.md лаби 1, сценарій 7; spec-fix-02 лаби 1). Єдине місце формули: її
 * викликають і `computeBalances`, і баланси із сум сховища (ADR-0035). Порядок результату —
 * порядок `totals`.
 */
export function balancesFromTotals(totals: readonly ParticipantTotals[]): Balance[] {
  return totals.map((t) => ({
    participantId: t.participantId,
    amount: subtract(add(subtract(t.paid, t.shares), t.transfersFrom), t.transfersTo),
  }));
}

type Sum = Exclude<keyof ParticipantTotals, 'participantId'>;
type Accumulator = { -readonly [K in keyof ParticipantTotals]: ParticipantTotals[K] };

/**
 * Суми на учасника з витрат і переказів, далі — `balancesFromTotals`. Суми учасників поза
 * `participantIds` не рахуються. Порядок результату — порядок `participantIds`.
 */
export function computeBalances(
  participantIds: readonly string[],
  expenses: readonly ExpenseInput[],
  transfers: readonly TransferInput[],
): Balance[] {
  const totals = new Map<string, Accumulator>(
    participantIds.map((participantId) => [
      participantId,
      { participantId, paid: ZERO, shares: ZERO, transfersFrom: ZERO, transfersTo: ZERO },
    ]),
  );
  const credit = (id: string, sum: Sum, amount: Money): void => {
    const entry = totals.get(id);
    // Учасник поза `participantIds`: досяжно лише з unit-тесту «платник поза списком учасників»
    // (через API — 422). Окремий блок `return`, щоб C13 бачив цю гілку (лаба 3, architecture.md:
    // крит. 2 і 5 — на ній тримається сценарій demo 09).
    if (entry === undefined) return;
    entry[sum] = add(entry[sum], amount);
  };
  for (const expense of expenses) {
    credit(expense.payerId, 'paid', expense.amount);
    for (const share of expense.shares) credit(share.participantId, 'shares', share.amount);
  }
  for (const transfer of transfers) {
    credit(transfer.fromId, 'transfersFrom', transfer.amount);
    credit(transfer.toId, 'transfersTo', transfer.amount);
  }
  return balancesFromTotals([...totals.values()]);
}

/**
 * Жадібно: найбільший боржник платить найбільшому кредитору, доки всі баланси не 0;
 * за рівних сум — раніший у списку (ADR-0011). Не більше n − 1 переказу.
 */
export function suggestTransfers(balances: readonly Balance[]): SuggestedTransfer[] {
  // Stryker disable next-line MethodExpression: еквівалентний — без filter нульові баланси потрапляють в open, але pick бере лише знак ±1, а order ненульових зберігає їхній відносний порядок
  const open = balances
    .filter(
      (b) =>
        // Stryker disable next-line ConditionalExpression: еквівалентний — filter, що пропускає все, дає те саме, що й без filter (Д1)
        b.amount !== 0,
    )
    .map((b, order): { id: string; amount: number; order: number } => ({
      id: b.participantId,
      amount: b.amount,
      order,
    }));
  const pick = (sign: 1 | -1) =>
    open
      .filter((b) => Math.sign(b.amount) === sign)
      .sort(
        (x, y) =>
          Math.abs(y.amount) - Math.abs(x.amount) ||
          // Stryker disable next-line ArithmeticOperator: еквівалентний — вхід sort іде за зростанням order, а V8 TimSort викликає компаратор як (пізніший, ранній), тож за рівних сум x.order + y.order > 0, як і x.order − y.order
          x.order - y.order,
      )[0];

  const result: SuggestedTransfer[] = [];
  for (;;) {
    const debtor = pick(-1);
    const creditor = pick(1);
    if (debtor === undefined || creditor === undefined) break;
    const amount = Math.min(-debtor.amount, creditor.amount);
    result.push({ fromId: debtor.id, toId: creditor.id, amount: money(amount) });
    debtor.amount += amount;
    creditor.amount -= amount;
  }
  return result;
}
