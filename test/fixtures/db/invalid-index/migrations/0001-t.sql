-- Фікстура крит. 21: унікальні v; дублікат для невалідного індексу додає тест.
create table t (id integer primary key, v integer);
insert into t (id, v) select g, g from generate_series(1, 100) as g;
