-- Демо-поїздка стейджу (spec лаби 4, крит. 17; architecture.md лаби 4, розд. 7.3). Виконується
-- на кожному старті з `SEED_OWNER_ID` і не обліковується (009, п. 27). Власник —
-- `current_setting('splittrip.seed_owner_id')::uuid`: невалідний UUID → помилка, старт падає.
--
-- Id фіксовані. Поїздку вставляє `on conflict do nothing`, а учасників, витрати, частки й
-- переказ — лише разом із нею (з CTE `trip`): повторний старт не дублює рядків, а демо-поїздку,
-- змінену через API, не доповнює рядками, що порушили б інваріанти.
--
-- Інваріанти (architecture.md лаби 1): I1 — Σ часток = сумі витрати; I3 — платник, частки й
-- переказ — учасники цієї поїздки; I4 — поїздка відкрита; I6 — суми — цілі додатні копійки.
-- Поділ порівну — залишок по копійці першим за position (ADR-0010): 100000 / 3 → 33334,
-- 33333, 33333. Баланси: Аня +16666, Богдан +11667, Віра −28333 (Σ = 0, I2).

with trip as (
  insert into trips (id, owner_id, name, currency, status, closed_at, created_at)
  values ('019ae000-0000-7000-8000-000000000001',
          current_setting('splittrip.seed_owner_id')::uuid,
          'Демо: Карпати', 'UAH', 'open', null, now())
  on conflict (id) do nothing
  returning id
),
participant as (
  insert into participants (id, trip_id, name, position)
  select p.id::uuid, trip.id, p.name, p.position
    from trip
   cross join (values
     ('019ae000-0000-7000-8000-000000000011', 'Аня', 1),
     ('019ae000-0000-7000-8000-000000000012', 'Богдан', 2),
     ('019ae000-0000-7000-8000-000000000013', 'Віра', 3)
   ) as p (id, name, position)
),
expense as (
  insert into expenses (id, trip_id, payer_id, amount, split_mode, description)
  select e.id::uuid, trip.id, e.payer_id::uuid, e.amount, e.split_mode, e.description
    from trip
   cross join (values
     -- Аня платить 1000,00 за житло, порівну на трьох.
     ('019ae000-0000-7000-8000-000000000021', '019ae000-0000-7000-8000-000000000011',
      100000, 'equal', 'Житло'),
     -- Богдан платить 450,00 за підйомник Ані й Віри: точні частки, сам не входить.
     ('019ae000-0000-7000-8000-000000000022', '019ae000-0000-7000-8000-000000000012',
      45000, 'exact', 'Підйомник')
   ) as e (id, payer_id, amount, split_mode, description)
),
expense_share as (
  insert into expense_shares (trip_id, expense_id, participant_id, amount)
  select trip.id, s.expense_id::uuid, s.participant_id::uuid, s.amount
    from trip
   cross join (values
     ('019ae000-0000-7000-8000-000000000021', '019ae000-0000-7000-8000-000000000011', 33334),
     ('019ae000-0000-7000-8000-000000000021', '019ae000-0000-7000-8000-000000000012', 33333),
     ('019ae000-0000-7000-8000-000000000021', '019ae000-0000-7000-8000-000000000013', 33333),
     ('019ae000-0000-7000-8000-000000000022', '019ae000-0000-7000-8000-000000000011', 20000),
     ('019ae000-0000-7000-8000-000000000022', '019ae000-0000-7000-8000-000000000013', 25000)
   ) as s (expense_id, participant_id, amount)
)
-- Віра повертає Ані 300,00.
insert into transfers (id, trip_id, from_id, to_id, amount)
select t.id::uuid, trip.id, t.from_id::uuid, t.to_id::uuid, t.amount
  from trip
 cross join (values
   ('019ae000-0000-7000-8000-000000000031', '019ae000-0000-7000-8000-000000000013',
    '019ae000-0000-7000-8000-000000000011', 30000)
 ) as t (id, from_id, to_id, amount);
