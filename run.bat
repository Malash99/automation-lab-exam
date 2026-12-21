@echo off
setlocal
cd /d "%~dp0"
set "PY="
py -3 -c "import sys" >nul 2>&1 && set "PY=py -3"
if not defined PY python -c "import sys" >nul 2>&1 && set "PY=python"
if defined PY goto start
echo Python is not installed. Installing it now, this can take a few minutes...
winget install -e --id Python.Python.3.13 --scope user --accept-package-agreements --accept-source-agreements
if exist "%LocalAppData%\Programs\Python\Python313\python.exe" goto found
echo Python could not be installed. Get it from https://www.python.org/downloads/ and run this again.
pause
exit /b 1
:found
set PY="%LocalAppData%\Programs\Python\Python313\python.exe"
:start
%PY% run.py %*
if errorlevel 1 pause
