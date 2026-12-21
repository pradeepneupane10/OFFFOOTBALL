@echo off
title OfficeFC 26 - Office Wi-Fi Football Server
cd /d "%~dp0"
echo Starting OfficeFC 26 Server...
start "" http://localhost:3000
node server/index.js
pause
