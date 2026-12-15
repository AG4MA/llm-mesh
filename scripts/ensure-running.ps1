$ErrorActionPreference = "SilentlyContinue"
$repoDir = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $repoDir "data"
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$logFile = Join-Path $logDir "watchdog.log"

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\LlmMeshWatchdogMutex", [ref]$createdNew)
if (-not $createdNew) {
    exit 0
}

function Write-Log($msg) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Add-Content -Path $logFile -Value "[$ts] $msg" -Encoding UTF8
}

$nodeBin = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path $nodeBin)) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $nodeBin = $cmd.Source }
}

Write-Log "Watchdog started (node=$nodeBin)"

try {
    while ($true) {
        $listening = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue
        if (-not $listening) {
            Write-Log "Port 8787 not listening -> starting llm-mesh server"
            $p = Start-Process -FilePath $nodeBin `
                -ArgumentList "--env-file-if-exists=.env", "src/server.js" `
                -WorkingDirectory $repoDir `
                -WindowStyle Hidden `
                -PassThru
            $p.WaitForExit()
            Write-Log "llm-mesh server exited (code=$($p.ExitCode)); restarting in 3s"
            Start-Sleep -Seconds 3
        } else {
            Start-Sleep -Seconds 5
        }
    }
} finally {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
