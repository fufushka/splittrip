Пароль демо-користувача: ***
{"type":"/problems/validation_failed","status":400,"code":"validation_failed","title":"Некоректний запит","detail":"body/password must NOT have fewer than 8 characters","requestId":"01a24372-181d-7490-9eca-5282d2822a88"}
PS C:\Users\dimau\OneDrive\Desktop\nodejs> $s = Read-Host 'Пароль демо-користувача' -AsSecureString
>> $body = @{ email = '<email>'; password = [Net.NetworkCredential]::new('', $s).Password } | ConvertTo-Json
>> try {
>>   (Invoke-RestMethod -Method Post -Uri 'https://splittrip-staging.onrender.com/auth/signup' -ContentType 'application/json' -Body $body).user.id
>> } catch { $_.ErrorDetails.Message }
Пароль демо-користувача: *********
{"type":"/problems/auth_rejected","status":400,"code":"auth_rejected","title":"Некоректний запит","detail":"Supabase Auth відхилив реєстрацію: 401","requestId":"01a24372-42d8-74f9-bb04-11a3ec93546e"}
