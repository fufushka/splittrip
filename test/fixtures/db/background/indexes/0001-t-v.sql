-- Фікстура крит. 18–19: індекс поза транзакцією, після даних.
create index concurrently if not exists t_v_idx on t (v);
