-- Фікстура крит. 21: унікальний індекс; невалідний (INVALID) старт перебудовує.
create unique index concurrently if not exists t_v_key on t (v);
