@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.5 or newer is required. Please install Node.js first.
  pause
  exit /b 1
)

if not exist "bookkeeping\node_modules\xlsx\package.json" (
  echo Installing bill import dependencies. This may take a moment on first launch...
  call npm run setup:imports
  if errorlevel 1 (
    echo Dependency installation failed. Check your network and try again.
    pause
    exit /b 1
  )
)

powershell.exe -NoProfile -Command "try { $h = Invoke-RestMethod -Uri 'http://127.0.0.1:4173/api/health' -TimeoutSec 2; if ($h.service -ne 'personal-finance-assistant') { exit 1 }; if ($h.schemaVersion -lt 6 -or $h.normalizesImportDirection -ne $true -or $h.assetSnapshotDelete -ne $true) { exit 2 }; exit 0 } catch { exit 1 }" >nul 2>nul
if errorlevel 2 (
  echo An older Personal Finance Assistant server is still running on port 4173.
  echo Stop the old node.exe process listening on port 4173, then run this launcher again.
  pause
  exit /b 1
)
if not errorlevel 1 (
  start "" "http://127.0.0.1:4173"
  exit /b 0
)

node -e "const net=require('node:net');const s=net.createServer();s.once('error',()=>process.exit(1));s.listen(4173,'127.0.0.1',()=>s.close(()=>process.exit(0)))" >nul 2>nul
if errorlevel 1 (
  echo Port 4173 is in use by a service this launcher could not verify.
  echo Close the existing app server, then run this launcher again.
  pause
  exit /b 1
)

start "" /b powershell.exe -NoProfile -WindowStyle Hidden -Command "$url='http://127.0.0.1:4173'; for($i=0; $i -lt 60; $i++){ try { $h=Invoke-RestMethod -Uri ($url+'/api/health') -TimeoutSec 1; if($h.service -eq 'personal-finance-assistant' -and $h.schemaVersion -ge 6 -and $h.normalizesImportDirection -eq $true -and $h.assetSnapshotDelete -eq $true){ Start-Process $url; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"

echo Starting Personal Finance Assistant. The browser will open when the service is ready.
echo Closing this window will stop the app.
call npm start
if errorlevel 1 (
  echo App failed to start. Check the error messages above.
  pause
)
