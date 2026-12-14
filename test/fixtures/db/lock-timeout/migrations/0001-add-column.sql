-- Фікстура крит. 16: таблицю t створює тест і тримає на ній access share lock, тож
-- ALTER чекає access exclusive і падає на lock_timeout 3 с (55P03).
alter table t add column note text;
