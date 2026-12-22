@echo off
setlocal
rem Right-click and choose "Run as administrator" (or just double-click; it will ask for elevation).
fltmc >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0enable-lan-demo.ps1"
echo.
echo Exit code: %errorlevel%
echo See data\firewall-fix.log for details.
pause
