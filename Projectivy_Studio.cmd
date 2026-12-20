@echo off
setlocal
cd /d "%~dp0"
if /i "%~1"=="smoke" goto test
if /i "%~1"=="standard" goto test
if /i "%~1"=="extended" goto test
if /i "%~1"=="resume" goto resume
if not "%~1"=="" goto usage
where py >nul 2>nul
if errorlevel 1 (
    python desktop.py
) else (
    py -3 desktop.py
)
goto done
:test
where py >nul 2>nul
if errorlevel 1 (
    python verify_studio.py %1
) else (
    py -3 verify_studio.py %1
)
goto done
:resume
where py >nul 2>nul
if errorlevel 1 (
    python verify_studio.py %2 --resume "%~3"
) else (
    py -3 verify_studio.py %2 --resume "%~3"
)
goto done
:usage
echo Usage: Projectivy_Studio.cmd [smoke^|standard^|extended^|resume MODE RUN_DIR]
exit /b 2
:done
set RC=%errorlevel%
if not "%RC%"=="0" pause
exit /b %RC%
