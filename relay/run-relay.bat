@echo off
rem Zandronum HTML5 relay (see README.md). Needs Node 18+ on PATH.
rem Behind Cloudflare Tunnel: listen on loopback and trust CF-Connecting-IP.
set "ARGS=--host 127.0.0.1 --port 8791 --trust-proxy"
pushd "%~dp0"
node zandronum-relay.mjs %ARGS%
set "result=%ERRORLEVEL%"
popd
exit /b %result%
