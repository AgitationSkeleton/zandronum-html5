@echo off
rem One click: the Cloudflare Tunnel for the Zandronum relay (ZANRELAY_HOST, setup-tunnel.bat) and the relay
rem under pm2, as the Chocolate Doom relay is set up. Safe to run again (steps already done are skipped).
rem After it: put a shortcut to start-relay.bat in the startup folder.
setlocal
call "%~dp0setup-tunnel.bat" nopause
if errorlevel 1 (echo The tunnel setup did not finish. & pause & exit /b 1)
call "%~dp0setup-relay-pm2.bat" nopause
echo.
if not defined ZANRELAY_HOST set "ZANRELAY_HOST=zanrelay.viosarcade.xyz"
echo Done. Check https://%ZANRELAY_HOST%/servers in a browser: it lists the servers.
pause
