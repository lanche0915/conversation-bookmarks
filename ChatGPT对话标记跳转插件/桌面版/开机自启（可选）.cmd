@echo off
chcp 65001 >nul
title ChatGPT 对话标记 - 开机自启
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0开机自启.ps1"
echo.
pause
