@echo off
setlocal
echo ============================================================================
echo  e1-VHP Ubuntu - Salin Baca-Saja Progress OpenEdge JAR (o4glrt.jar)
echo  Tidak mengubah C:\OpenEdge maupun C:\e1-vhp
echo ============================================================================
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0copy-openedge-jars-from-windows.ps1" %*
set EXITCODE=%ERRORLEVEL%
echo.
if %EXITCODE% EQU 0 (
    echo [SELESAI] Berkas tersedia di C:\vhp-openedge-export\jars\
) else (
    echo [PERHATIAN] Skrip berhenti dengan kode %EXITCODE%. Periksa pesan di atas dan C:\vhp-openedge-export\openedge-inventory.txt
)
echo.
pause
exit /b %EXITCODE%
