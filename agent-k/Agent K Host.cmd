@echo off
cd /d "%~dp0"
if "%~1"=="" (
  ".venv\Scripts\python.exe" "scripts\host_backend.py" start
) else (
  ".venv\Scripts\python.exe" "scripts\host_backend.py" %*
)
if not "%~1"=="run" pause
