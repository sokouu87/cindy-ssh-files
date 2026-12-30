@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
py -3.11 -I -B -X utf8 scripts\release.py --next
set "result=%errorlevel%"
echo.
if not "%result%"=="0" echo Publication did not finish. Check the message above.
pause
exit /b %result%
