@echo off
chcp 65001 >nul
title ESP32 GPS Emergency SOS Monitoring Server
color 0A
cd /d "%~dp0server"

echo ========================================================================
echo  ESP32 GPS Emergency SOS Monitoring Server
echo  - Dashboard: http://localhost:3000
echo  - ESP32 finds this PC automatically (no fixed IP needed)
echo ========================================================================
echo.

start http://localhost:3000
node server.js
pause
