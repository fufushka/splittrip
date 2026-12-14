Logs твого ручного деплою з SEED_OWNER_ID: рядки від structure: до background: що мені по цьому треба зробити? Логи деплою від CI ось: 

==> Starting service...
==> Setting WEB_CONCURRENCY=1 by default, based on available CPUs in the instance
{"level":30,"time":1796428568942,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","applied":[],"msg":"structure: none pending"}
{"level":30,"time":1796428569664,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","files":["0001-demo-trip.sql"],"msg":"seed: applied"}
{"level":30,"time":1796428570454,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","msg":"Server listening at http://127.0.0.1:10000"}
{"level":30,"time":1796428570454,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","msg":"Server listening at http://10.29.91.245:10000"}
{"level":30,"time":1796428570455,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","data":0,"indexes":0,"msg":"background: data 0, indexes 0"}
{"level":30,"time":1796428570765,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437c-a07b-77f3-b0a9-e59ae7db26af","method":"HEAD","url":"/","statusCode":404,"responseTimeMs":17,"msg":"request completed"}
{"level":30,"time":1796428573956,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437c-ac72-7790-b6a1-8338431ae5aa","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":146,"msg":"request completed"}
{"level":30,"time":1796428574104,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437c-ad06-71e3-9cb8-54f9b859a9d7","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
==> Your service is live 🎉
{"level":30,"time":1796428574870,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437c-b095-7692-ae59-e47bbfae781e","method":"GET","url":"/","statusCode":404,"responseTimeMs":0,"msg":"request completed"}
==> 
==> ///////////////////////////////////////////////////////////
==> 
==> Available at your primary URL https://splittrip-staging.onrender.com
==> 
==> ///////////////////////////////////////////////////////////
{"level":30,"time":1796428578068,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437c-bd13-71f8-bcb2-9883dbe0245c","method":"GET","url":"/version","statusCode":200,"responseTimeMs":1,"msg":"request completed"}
{"level":30,"time":1796428578337,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437c-bd8f-76b3-99ca-4d4792bbf341","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428579104,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437c-c08f-771f-93a6-02eae3ad8357","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428584105,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437c-d417-722e-bf0e-afcfbd135001","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":146,"msg":"request completed"}
{"level":30,"time":1796428588956,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437c-e70a-7285-826c-35dd328f733d","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428589105,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437c-e79f-762f-829e-39aacaf3b82d","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428594104,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437c-fb26-765a-8f2a-cc737ac8ec56","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428599104,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437d-0eaf-769e-9ea5-e99b904811b1","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428604104,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437d-2236-7607-9e9e-0d02ff9cd090","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428609104,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437d-35bf-7511-8f3b-15f21817f096","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428614104,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437d-4947-723c-be98-b5b9ef5befd1","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428618955,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437d-5c39-725d-923e-9228b1fd06be","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428619104,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437d-5ccf-72f6-8e7f-9d45238628ea","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428624105,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437d-7057-777f-944a-5c6225fbfb83","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428629104,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437d-83df-7766-b989-f5ad5e8232b3","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
{"level":30,"time":1796428634104,"pid":1,"hostname":"srv-dc9ksp7avr4c73d5ee7g-hibernate-77578d8bfc-bkgkd","processId":"01a2437d-9767-76b2-bb46-0b867e0deb85","method":"GET","url":"/ready","statusCode":200,"responseTimeMs":145,"msg":"request completed"}
