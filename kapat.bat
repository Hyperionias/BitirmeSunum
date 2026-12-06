@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo [*] Ajan durduruluyor...
taskkill /fi "WINDOWTITLE eq MC Agent*" /t /f >nul 2>&1

powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*live.ts*' }; if ($p) { $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Write-Host '[+] Node surecleri kapatildi.' } else { Write-Host '[+] Calisan surec kalmadi.' }"

timeout /t 2 /nobreak >nul
exit /b
