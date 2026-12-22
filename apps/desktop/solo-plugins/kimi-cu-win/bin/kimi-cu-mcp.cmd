@echo off
setlocal
if "%~1"=="--bootstrap" goto bootstrap
call "%~dp0..\runtime\node-repl.exe" %*
exit /b %errorlevel%
:bootstrap
rem Resolve the host's node.exe or node.cmd; CALL returns from batch wrappers.
call node "%~dp0launch.mjs" %*
exit /b %errorlevel%
