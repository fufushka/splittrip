h/signup \yQualifiedErrorId : CommandNotFoundException
>>   -H 'content-type: application/json' \
>>   -d "{\"email\":\"<твій email>\",\"password\":\"$P\"}" | grep -o '"id":"[^"]*"' | head -1^C
PS C:\Users\dimau\OneDrive\Desktop\nodejs> ^C
PS C:\Users\dimau\OneDrive\Desktop\nodejs> curl -s -X POST https://splittrip-staging.onrender.com/auth/signup \
>>   -H 'content-type: application/json' \
>>   -d "{\"email\":\"<email>\",\"123123123\":\"$P\"}" | grep -o '"id":"[^"]*"' | head -1
Invoke-WebRequest : A positional parameter cannot be found that accepts argument 
'https://splittrip-staging.onrender.com/auth/signup'.
At line:1 char:1
+ curl -s -X POST https://splittrip-staging.onrender.com/auth/signup \
+ ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
    + CategoryInfo          : InvalidArgument: (:) [Invoke-WebRequest], ParameterBindingException
    + FullyQualifiedErrorId : PositionalParameterNotFound,Microsoft.PowerShell.Commands.InvokeWebRe 
   questCommand
 
-H : The term '-H' is not recognized as the name of a cmdlet, function, script file, or operable 
program. Check the spelling of the name, or if a path was included, verify that the path is correct 
and try again.
At line:2 char:3
+   -H 'content-type: application/json' \
+   ~~
    + CategoryInfo          : ObjectNotFound: (-H:String) [], CommandNotFoundException
    + FullyQualifiedErrorId : CommandNotFoundException
 
-d : The term '-d' is not recognized as the name of a cmdlet, function, script file, or operable 
program. Check the spelling of the name, or if a path was included, verify that the path is correct 
and try again.
At line:3 char:3
+   -d "{\"email\":\"<email>\",\"123123123\":\"$P\"} ...
+   ~~
    + CategoryInfo          : ObjectNotFound: (-d:String) [], CommandNotFoundException
    + FullyQualifiedErrorId : CommandNotFoundExceptio
