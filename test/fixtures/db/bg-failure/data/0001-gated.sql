-- Фікстура крит. 20: читає gate; доки її немає — 42P01, крок не в обліку.
update t set v = id where id in (select t.id from t cross join gate where t.v is null limit 1000);
