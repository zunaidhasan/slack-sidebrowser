@echo off
setlocal

if /I "%~1"=="install" goto install
if /I "%~1"=="repair" goto install
if /I "%~1"=="update" goto update
if /I "%~1"=="sync" goto sync
if /I "%~1"=="uninstall" goto uninstall
if /I "%~1"=="test" goto test
goto help

:install
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
exit /b %errorlevel%

:update
call :pull
if errorlevel 1 exit /b %errorlevel%
goto install

:sync
call :pull
exit /b %errorlevel%

:pull
git -C "%~dp0" pull --ff-only origin main
exit /b %errorlevel%

:uninstall
set "UNINSTALLER=%USERPROFILE%\.slack-browser\uninstall.ps1"
if not exist "%UNINSTALLER%" (
  echo [sb] Uninstaller not found: "%UNINSTALLER%"
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%UNINSTALLER%"
exit /b %errorlevel%

:test
where node.exe >nul 2>nul
if errorlevel 1 (
  echo [sb] Node.js 18 or newer is required to run tests.
  exit /b 1
)
pushd "%~dp0"
call npm.cmd test
set "RESULT=%errorlevel%"
popd
exit /b %RESULT%

:help
echo Slack Sidebrowser commands:
echo   sb.cmd install    Install or refresh the app from the latest verified release
echo   sb.cmd update     Fast-forward this repo, then install the latest release
echo   sb.cmd repair     Refresh the payload and re-patch Slack
echo   sb.cmd uninstall  Restore the original Slack installation
echo   sb.cmd sync       Fast-forward this repo from origin/main
echo   sb.cmd test       Run the Node.js module tests
exit /b 0
