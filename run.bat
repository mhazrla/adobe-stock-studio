@echo off
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo Creating Python 3.12 virtual environment...
    py -3.12 -m venv .venv
    if errorlevel 1 (
        echo Failed to create Python 3.12 venv. Ensure Python 3.12 is installed.
        pause
        exit /b 1
    )
    ".venv\Scripts\pip.exe" install -r requirements.txt
)

".venv\Scripts\python.exe" server.py --open
