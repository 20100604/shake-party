@echo off
setlocal
cd /d "%~dp0"

set "NODE_EXE="
where node >nul 2>nul
if not errorlevel 1 (
  for /f "delims=" %%I in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%I"
)
if not defined NODE_EXE if exist "%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" set "NODE_EXE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if not defined NODE_EXE (
  echo.
  echo Node.js 24 or newer was not found.
  echo Please install it from https://nodejs.org/ and run this file again.
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  where npm >nul 2>nul
  if errorlevel 1 (
    echo.
    echo node_modules is missing and npm was not found on PATH.
    echo Install Node.js 24+ with npm, or use the preinstalled "ready to play" Windows package.
    echo.
    pause
    exit /b 1
  )
  echo First run: installing dependencies, please wait...
  call npm install
  if errorlevel 1 (
    echo npm install failed. Check your network and try again.
    pause
    exit /b 1
  )
)

if not exist .env if exist .env.example copy /y ".env.example" ".env" >nul

echo.
echo Shake Party is starting...
echo Open this address in your browser: http://127.0.0.1:3000/demo/
echo Keep this window open while playing. Press Ctrl+C to stop.
echo.
"%NODE_EXE%" --env-file-if-exists=.env server/src/index.js
echo.
echo Server stopped.
pause
