@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "PY=C:\Users\Chinese\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"
if not exist "%PY%" (
  echo Python runtime not found: %PY%
  pause
  exit /b 1
)
start "" "%PY%" "%~dp0app.py" --port 7860 --open
