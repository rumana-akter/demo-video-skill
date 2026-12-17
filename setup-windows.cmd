@echo off
setlocal
cd /d "%~dp0"
echo Demo video skill: one-time setup
echo This installs Node.js, Python and ffmpeg if they are missing, then everything the skill needs.
echo.

node -v >nul 2>nul || (
  echo Installing Node.js LTS...
  winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements || goto :manual
  set "PATH=%ProgramFiles%\nodejs;%PATH%"
)
py -3 -c "import sys" >nul 2>nul || python -c "import sys" >nul 2>nul || (
  echo Installing Python 3.12...
  winget install --id Python.Python.3.12 -e --accept-source-agreements --accept-package-agreements || goto :manual
  set "PATH=%LOCALAPPDATA%\Programs\Python\Launcher;%LOCALAPPDATA%\Programs\Python\Python312;%PATH%"
)

node setup.mjs --install-ffmpeg
echo.
pause
exit /b

:manual
echo.
echo Automatic install did not work. Install Node.js 18+ from https://nodejs.org
echo and Python 3.12 from https://python.org, then double-click this file again.
pause
exit /b 1
