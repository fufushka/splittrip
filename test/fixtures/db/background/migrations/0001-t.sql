-- Фікстура крит. 18–19: 2500 рядків без v — дані заповнюють їх батчами по 1000.
create table t (id integer primary key, v integer);
insert into t (id) select g from generate_series(1, 2500) as g;
