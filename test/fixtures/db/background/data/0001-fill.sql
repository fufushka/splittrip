-- Фікстура крит. 18–19: один оператор-батч; повтор до 0 рядків: 1000, 1000, 500, 0.
update t set v = id where id in (select id from t where v is null order by id limit 1000);
