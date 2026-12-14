PS C:\Users\dimau\OneDrive\Desktop\nodejs> $url = 'https://bsfcxuovwucvvtmgiiln.supabase.co'        
>> $key = '<publishable-key>'
>> try {
>>   Invoke-RestMethod -Uri "$url/auth/v1/settings" -Headers @{ apikey = $key } |
>>     Select-Object disable_signup, mailer_autoconfirm
>> } catch { $_.ErrorDetails.Message }

disable_signup mailer_autoconfirm
-------------- ------------------
         False               True
