@echo off
setlocal
chcp 65001 >nul
title Gestor de Emergencias UCO - Accesos y arranque automatico
if not exist "%~dp0instalar-accesos.ps1" (
  echo Descomprime primero el ZIP completo en una carpeta y ejecuta este archivo desde ella.
  pause
  exit /b 1
)
rem Necesita permisos de administrador (tareas programadas y carpeta protegida de UCO)
net session >nul 2>&1
if errorlevel 1 (
  echo Se necesitan permisos de administrador: acepta el aviso de Windows.
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  if errorlevel 1 pause
  exit /b
)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar-accesos.ps1"
echo.
pause
