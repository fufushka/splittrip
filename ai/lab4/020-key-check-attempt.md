PS C:\Users\dimau\OneDrive\Desktop\nodejs> $k = Read-Host '<publishable-key>' -AsSecureString
>> $key = [Net.NetworkCredential]::new('', $k).Password
>> try {
>>   Invoke-RestMethod -Uri 'https://<ref>.supabase.co/auth/v1/settings' -Headers @{ apikey = $key } |
>>     Select-Object disable_signup, mailer_autoconfirm
>> } catch { $_.ErrorDetails.Message }
<publishable-key>: 
