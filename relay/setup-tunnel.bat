@echo off
rem One-time Cloudflare Tunnel setup for the Zandronum HTML5 relay.
rem Installs cloudflared if needed, signs in (a browser opens: pick your domain's zone),
rem creates the tunnel "zanrelay" and points the relay's host name at it.
rem The host name: ZANRELAY_HOST (set it first, e.g. set ZANRELAY_HOST=relay.example.org);
rem without it, the project's own relay name. Safe to run again: steps already done are skipped.
setlocal
set "TUNNEL=zanrelay"
if not defined ZANRELAY_HOST set "ZANRELAY_HOST=zanrelay.viosarcade.xyz"
set "HOSTNAME=%ZANRELAY_HOST%"

call :findcf
if not defined CF (
  echo cloudflared not found: installing with winget...
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  call :findcf
)
if not defined CF (
  echo Could not find cloudflared after installing. Open a new window and run this again.
  pause & exit /b 1
)
echo Using "%CF%"

if not exist "%USERPROFILE%\.cloudflared\cert.pem" (
  echo Signing in to Cloudflare: a browser window opens, choose the zone of %HOSTNAME%.
  "%CF%" tunnel login || (echo Sign-in failed. & pause & exit /b 1)
)

"%CF%" tunnel list | findstr /c:" %TUNNEL% " >nul
if errorlevel 1 (
  "%CF%" tunnel create %TUNNEL% || (echo Could not create the tunnel. & pause & exit /b 1)
)

rem (fails harmlessly if the DNS record already exists)
"%CF%" tunnel route dns %TUNNEL% %HOSTNAME%

echo.
echo Tunnel ready. Now run setup-relay-pm2.bat to start the relay and the tunnel under pm2.
echo Then check https://%HOSTNAME%/servers in a browser.
if /i not "%~1"=="nopause" pause
exit /b 0

:findcf
set "CF="
for /f "delims=" %%i in ('where cloudflared 2^>nul') do if not defined CF set "CF=%%i"
if not defined CF if exist "%ProgramFiles(x86)%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles(x86)%\cloudflared\cloudflared.exe"
if not defined CF if exist "%ProgramFiles%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles%\cloudflared\cloudflared.exe"
exit /b 0
