@echo off
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel%==0 (
  node server.js
) else (
  echo.
  echo Node no esta instalado. Usando Python...
  echo Abre http://127.0.0.1:8080/ en tu navegador.
  echo.
  py -m http.server 8080 --bind 127.0.0.1
)
pause
