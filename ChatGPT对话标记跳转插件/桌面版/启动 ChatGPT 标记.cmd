@echo off
title ChatGPT 对话标记
where node >nul 2>nul
if errorlevel 1 (
  echo 没有找到 node。请先安装 Node.js，装好以后再运行本文件。
  pause
  exit /b 1
)
wscript.exe //nologo "%~dp0静默运行.vbs"
if errorlevel 1 (
  echo 启动失败。可以在本文件夹打开命令行，运行：node ChatGPT标记助手.mjs
  pause
  exit /b 1
)
echo 已交给后台运行。回到 ChatGPT 桌面版，窗口右侧会出现书签按钮，点它可以查看标记。
%SystemRoot%\System32\ping.exe -n 6 127.0.0.1 >nul
exit /b 0
