@echo off
rem Native host tools (lemon, re2c, zipdir) for the web build, with MSVC from
rem C:\BuildTools and the Build Tools' own CMake and Ninja (never msys2's cmake).
rem Called by tools\build_engine.ps1 at low priority; output in build\host.
setlocal
set REPO=%~dp0..
set CMAKE=C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe
set NINJA=C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja\ninja.exe
rem (vcvars can return an error just for not finding vswhere: check for cl instead)
call C:\BuildTools\VC\Auxiliary\Build\vcvars64.bat >nul 2>&1
where cl >nul 2>&1 || exit /b 1
"%CMAKE%" -S "%REPO%\engine\web\host" -B "%REPO%\build\host" -G Ninja "-DCMAKE_MAKE_PROGRAM=%NINJA%" -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5 || exit /b 1
"%CMAKE%" --build "%REPO%\build\host" || exit /b 1
