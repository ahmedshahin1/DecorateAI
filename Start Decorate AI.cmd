@echo off
rem Decorate AI - double-click to start. First start installs everything (5-10 minutes), later starts take ~30 s.
title Decorate AI
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Decorate AI needs Node.js 22 LTS ^(free^). The download page will open now.
  echo Install it with the default options, then double-click "Start Decorate AI" again.
  start "" https://nodejs.org/en/download
  pause
  exit /b 1
)
if not exist .env.local copy /y .env.example .env.local >nul
if not exist node_modules\.modules.yaml (
  echo First start: installing Decorate AI. This takes a few minutes and happens only once...
  call npx -y pnpm@10.28.0 install --frozen-lockfile
  if errorlevel 1 (
    echo.
    echo The installation failed. Check the internet connection and double-click "Start Decorate AI" again.
    pause
    exit /b 1
  )
)
echo Starting Decorate AI. Your browser opens at http://localhost:3000 in a moment.
echo Keep this window open while you use the app. Close it to stop the app.
start "" /b cmd /c "timeout /t 40 /nobreak >nul & start http://localhost:3000"
call npx -y pnpm@10.28.0 dev
pause
