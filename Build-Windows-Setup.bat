@echo off
setlocal
title KeRo IDM Pro v1.0.0 - Rust Windows Setup Builder
color 0B
cd /d "%~dp0"

echo ====================================================================
echo      KeRo IDM Pro v1.0.0 - Rust + Tauri v2 Windows Setup Builder
echo                      Designed by KeRo HaZem
echo ====================================================================
echo.

if not exist "src-tauri\Cargo.toml" goto :ERR_NO_PROJECT

if exist "%USERPROFILE%\.cargo\bin\cargo.exe" set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"

where cargo >nul 2>&1
if errorlevel 1 goto :ERR_NO_RUST

echo [1/3] Checking Rust toolchain...
rustc --version
cargo --version
echo.

echo [2/3] Checking Tauri CLI v2...
cargo tauri --version >nul 2>&1
if not errorlevel 1 goto :RUN_BUILD

echo       Installing tauri-cli v2 - one-time setup, please wait...
cargo install tauri-cli --version "^2" --locked
if errorlevel 1 goto :ERR_TAURI_CLI
echo.

:RUN_BUILD
echo [3/3] Building KeRo IDM Pro Release + Windows Setup.exe Installer...
echo       First build takes 3-6 minutes. Please do not close this window.
echo.
cargo tauri build
if errorlevel 1 goto :ERR_BUILD

color 0A
echo.
echo ====================================================================
echo   [SUCCESS] Windows Setup Installer Built Successfully!
echo   Setup EXE: src-tauri\target\release\bundle\nsis\
echo   MSI File : src-tauri\target\release\bundle\msi\
echo ====================================================================
echo.
if exist "src-tauri\target\release\bundle\nsis" explorer.exe "%~dp0src-tauri\target\release\bundle\nsis"
pause
exit /b 0

:ERR_NO_PROJECT
color 0C
echo [ERROR] Could not find src-tauri\Cargo.toml next to this script.
echo Make sure you EXTRACTED the ZIP file first, and placed this file
echo inside the KeRo-IDM-Pro-Rust-v1.0.0 folder.
echo.
pause
exit /b 1

:ERR_NO_RUST
color 0E
echo [NOTICE] Rust - cargo.exe - is NOT installed on this PC yet.
echo.
echo Choose how you want to get KeRo IDM Pro Setup.exe:
echo.
echo   Option 1 - EASIEST, NO INSTALL NEEDED:
echo     Upload the KeRo-IDM-Pro-Rust-v1.0.0 folder to GitHub.
echo     Open the Actions tab - GitHub builds Setup.exe automatically!
echo.
echo   Option 2 - BUILD ON THIS PC:
echo     1. Install Rust from https://rustup.rs
echo     2. Install Visual Studio C++ Build Tools if asked by rustup
echo     3. Re-run Build-Windows-Setup.bat
echo.
set /p DO_INSTALL=Type Y to open rustup.rs now, or press Enter to exit: 
if /I "%DO_INSTALL%"=="Y" start "" "https://rustup.rs"
pause
exit /b 1

:ERR_TAURI_CLI
color 0C
echo.
echo [ERROR] Failed to install tauri-cli.
echo Check your internet connection and Visual Studio C++ Build Tools.
echo.
pause
exit /b 1

:ERR_BUILD
color 0C
echo.
echo [ERROR] cargo tauri build failed. Read the red message above.
echo Common fix: Make sure Visual Studio Build Tools - C++ Desktop - is installed.
echo.
pause
exit /b 1