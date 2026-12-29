@echo off
rem Decorate AI - private test of the 3-D / AR products on your own phone. Free, no account. Only the e-mail address you type can open it.
title Decorate AI - phone test
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Please double-click "Start Decorate AI" first: it shows how to get the free Node.js.
  pause
  exit /b 1
)
node scripts\phone-test.mjs
pause
