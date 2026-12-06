@echo off
title TaskFlow Daily - Local Host & Update Server
cd /d "%~dp0"
echo ===================================================
echo   TaskFlow Daily - Offline App Host ^& Update Server
echo ===================================================
echo.
echo Starting local server on http://localhost:4173 ...
echo Keep this window open while installing or updating your offline app.
echo Once installed/downloaded, your offline app works WITHOUT this server!
echo.
start "" "http://localhost:4173"
node scripts/local-host.js
pause
