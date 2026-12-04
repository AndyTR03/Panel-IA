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

rem Dependencias del panel (playwright-core, para la prueba en el navegador): se instalan solas la primera vez y
rem cuando una actualizacion trae otras (package-lock.json mas nuevo que lo instalado).
"%NODE%" -e "const fs=require('fs');const t=(f)=>{try{return fs.statSync(f).mtimeMs}catch(e){return 0}};process.exit(t('node_modules/playwright-core/package.json')&&t('package-lock.json')-t('node_modules/.package-lock.json')<60000?0:1)" || call :dependencias

"%NODE%" servidor.js
echo.
echo El panel se detuvo.
pause
exit /b

:dependencias
set "NPM=npm"
if /i not "%NODE%"=="node" for %%F in ("%NODE%") do if exist "%%~dpFnpm.cmd" set "NPM=%%~dpFnpm.cmd"
echo.
echo Instalando las dependencias del panel, solo esta vez...
if exist package-lock.json (call "%NPM%" ci --no-audit --no-fund) else (call "%NPM%" install --no-audit --no-fund)
if errorlevel 1 (
  echo.
  echo No se pudieron instalar las dependencias. Revisa tu conexion a internet y ejecuta en esta carpeta:
  echo   npm install
  echo El panel arranca igual, pero sin la prueba en el navegador.
  echo.
  pause
)
exit /b

:probar
"%~1" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 18 ? 0 : 1)" >nul 2>&1 && set "NODE=%~1"
exit /b
