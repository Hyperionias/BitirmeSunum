@echo off
chcp 65001 >nul
cd /d "%~dp0"
title MC Agent Baslatici

if not exist ".env" (
    echo [!] .env yok. .env.example kopyalaniyor...
    copy ".env.example" ".env" >nul
)

if not exist "node_modules" (
    echo [*] Bagimliliklar kuruluyor...
    call npm ci
)

powershell -NoProfile -Command "if (Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*live.ts*' }) { exit 1 } else { exit 0 }"
if errorlevel 1 (
    echo [!] Ajan zaten calisiyor. Once kapat.bat calistir.
    pause
    exit /b
)

echo [*] Ajan + dashboard baslatiliyor...
start "MC Agent" cmd /k "npm run live:dashboard"

timeout /t 6 /nobreak >nul
start "" http://localhost:3000
exit /b
