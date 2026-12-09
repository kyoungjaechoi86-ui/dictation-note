@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Dictation Note - Whisper helper

rem ---- 1) Find Python (install automatically if missing) ----
set "PY="
set "LPY=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
if exist "%LPY%" set "PY=%LPY%"
if defined PY goto havepy
python -c "import sys; sys.exit(0 if sys.version_info>=(3,9) else 1)" >nul 2>nul
if not errorlevel 1 set "PY=python"
if defined PY goto havepy

echo.
echo [1/3] Python is not installed. Installing Python 3.12 automatically...
echo       (If a Windows confirmation window appears, click Yes.)
winget install -e --id Python.Python.3.12 --scope user --accept-package-agreements --accept-source-agreements
if exist "%LPY%" (
  set "PY=%LPY%"
  goto havepy
)
echo.
echo [!] Automatic install failed. Please install Python 3.12 from https://www.python.org/downloads/
echo     and check "Add python.exe to PATH" on the first screen. Then run this file again.
pause
exit /b 1

:havepy
rem ---- 2) First run: create environment and install packages ----
if not exist ".venv\Scripts\python.exe" (
  echo [2/3] First run: preparing. This takes a few minutes...
  "%PY%" -m venv .venv
)
if not exist ".venv\installed.txt" (
  ".venv\Scripts\python.exe" -m pip install --upgrade pip
  ".venv\Scripts\python.exe" -m pip install faster-whisper imageio-ffmpeg
  if errorlevel 1 (
    echo [!] Install failed. Check your internet connection and run this file again.
    pause
    exit /b 1
  )
  echo ok> ".venv\installed.txt"
)

rem ---- 3) Run helper ----
echo [3/3] Starting...
".venv\Scripts\python.exe" dictation_helper.py
pause
