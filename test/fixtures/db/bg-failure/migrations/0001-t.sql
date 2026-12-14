-- Фікстура крит. 20: 10 рядків без v.
create table t (id integer primary key, v integer);
insert into t (id) select g from generate_series(1, 10) as g;
