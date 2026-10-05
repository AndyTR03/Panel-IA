@echo off
setlocal
title Panel IA
cd /d "%~dp0"

rem Carpeta de Laragon: la del .env (LARAGON_DIR) o \laragon en la primera unidad que lo tenga.
set "LARAGON=C:\laragon"
for %%U in (F E D C) do if exist "%%U:\laragon\usr\laragon.ini" set "LARAGON=%%U:\laragon"
for /f "usebackq tokens=1,* delims==" %%A in (`findstr /b /c:"LARAGON_DIR=" .env 2^>nul`) do if not "%%~B"=="" set "LARAGON=%%~B"

rem El panel necesita Node 18 o superior: primero el del PATH y, si es viejo, el mas nuevo de Laragon.
set "NODE="
call :probar node
if not defined NODE for /d %%D in ("%LARAGON%\bin\nodejs\node-v*") do call :probar "%%~fD\node.exe"
if not defined NODE (
  echo.
  echo No encontre Node 18 o superior.
  echo Instalalo desde https://nodejs.org o agrega una version nueva en Laragon ^(Menu ^> Node.js^).
  echo.
  pause
  exit /b 1
)

"%NODE%" servidor.js
echo.
echo El panel se detuvo.
pause
exit /b

:probar
"%~1" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 18 ? 0 : 1)" >nul 2>&1 && set "NODE=%~1"
exit /b
