@echo off
title Automated 30-Rounds GPS SOS Test
color 0B
cd /d "%~dp0tests"

echo ========================================================================
echo  🧪 Running Automated 30-Rounds GPS Emergency SOS Test
echo ========================================================================
node test_30_rounds.js
echo.
pause
