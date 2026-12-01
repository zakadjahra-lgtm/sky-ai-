@echo off
setlocal
cd /d "%~dp0"
title Sky

rem Use the bundled node.exe if present (portable package), otherwise Node.js installed on the PC.
set "NODE="
if exist "node\node.exe" set "NODE=node\node.exe"
if not defined NODE where node >nul 2>nul && set "NODE=node"
if not defined NODE (
  echo Node.js is required: install version 22.13 or newer from https://nodejs.org
  pause
  exit /b 1
)

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo Created .env. Open it with Notepad, add your ANTHROPIC_API_KEY, then run this file again.
  notepad ".env"
  pause
  exit /b 0
)

rem Open the browser a moment after the server starts.
start "" /min cmd /c "timeout /t 2 >nul & start http://localhost:3000"
"%NODE%" server\index.js
pause
