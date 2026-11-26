@echo off
rem Double-click to open WTF Deadlock. First run sets up the Python environment.
cd /d "%~dp0"

rem Setup counts as done only once the packages installed (.venv\ready), so a setup that failed
rem halfway is tried again next time instead of leaving an app that won't open.
if not exist ".venv\ready" goto :setup

:open
rem Open the window without a console; if it fails to start, the reason is in %APPDATA%\WTF Deadlock\logs\app.log.
start "" ".venv\Scripts\pythonw.exe" -m app.main
exit /b 0

:setup
echo Setting up WTF Deadlock for the first time. This takes a minute...
rem The "py" launcher comes with the python.org installer; "python" may be the Microsoft Store shortcut.
set "PY="
py -3 -c "import sys; sys.exit(sys.version_info < (3, 12))" >nul 2>&1 && set "PY=py -3"
if not defined PY python -c "import sys; sys.exit(sys.version_info < (3, 12))" >nul 2>&1 && set "PY=python"
if not defined PY goto :no_python
if exist ".venv" rmdir /s /q ".venv"
%PY% -m venv .venv || goto :error
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r requirements.txt || goto :error
echo ok> ".venv\ready"
goto :open

:no_python
echo.
echo Python 3.12 or newer wasn't found.
echo Install it from https://www.python.org/downloads/ (tick "Add python.exe to PATH"), then double-click run.bat again.
pause
exit /b 1

:error
echo.
echo Setup failed (see the messages above). Check your internet connection and double-click run.bat to try again.
pause
exit /b 1
