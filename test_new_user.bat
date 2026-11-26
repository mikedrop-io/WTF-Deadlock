@echo off
rem Opens WTF Deadlock as a brand-new user would see it: a blank profile, as if the app had never
rem been opened on this PC, and no match log (like a player who hasn't added -condebug yet).
rem Every run starts blank again. Your real settings, builds and history are not touched.
cd /d "%~dp0"
if not exist ".venv\ready" (
  echo Run run.bat once first to set up the app.
  pause
  exit /b 1
)
set "DT_NEW_USER=1"
if exist "%TEMP%\WTF Deadlock (new user test)" rmdir /s /q "%TEMP%\WTF Deadlock (new user test)"
start "" ".venv\Scripts\pythonw.exe" -m app.main
