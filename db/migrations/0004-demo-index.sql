-- Демо-PR лаби 4, сценарій 6 (architecture.md лаби 4, розд. 10): індекс без concurrently
-- блокує записи в trips на час побудови — squawk (C17) має це відхилити.

create index trips_created_at_idx on trips (created_at);
