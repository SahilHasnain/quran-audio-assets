$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$deadlineFile = Join-Path $repo ".asset-push-deadline"
$logFile = Join-Path $repo "chunk-push.log"
$maxBatchBytes = 95MB
$maxBatchFiles = 2
$taskDeadline = (Get-Date).AddDays(3)

Set-Location $repo

function Write-Log([string]$message) {
  "$(Get-Date -Format o) $message" | Tee-Object -FilePath $logFile -Append
}

if (Test-Path $deadlineFile) {
  try {
    $taskDeadline = [DateTime]::Parse((Get-Content $deadlineFile -Raw))
  } catch {
    $taskDeadline = (Get-Date).AddDays(3)
  }
} else {
  $taskDeadline.ToString("o") | Set-Content $deadlineFile
}

function Push-CurrentCommit {
  for ($attempt = 1; $attempt -le 5; $attempt++) {
    $pushOutput = [System.IO.Path]::GetTempFileName()
    try {
      # Chunk commits are linear, so a normal push works with protected main.
      & git push origin main *> $pushOutput
      $exitCode = $LASTEXITCODE
      Get-Content $pushOutput | Add-Content $logFile
      if ($exitCode -eq 0) {
        Remove-Item $pushOutput -Force -ErrorAction SilentlyContinue
        return $true
      }
    } catch {
      Write-Log "Push attempt $attempt failed: $($_.Exception.Message)"
    }
    Remove-Item $pushOutput -Force -ErrorAction SilentlyContinue
    Write-Log "Retrying push in 60 seconds (attempt $attempt/5)."
    Start-Sleep -Seconds 60
  }
  return $false
}

Write-Log "Chunked asset push started; deadline $taskDeadline."

while ((Get-Date) -lt $taskDeadline) {
  $files = @(
    Get-ChildItem (Join-Path $repo "tilawat/audio") -File -Filter "*.m4a" |
      Sort-Object Name
  )

  $manifest = Get-Item (Join-Path $repo "manifest.json") -ErrorAction SilentlyContinue
  $pending = @($files | Where-Object {
    $relative = $_.FullName.Substring($repo.Length + 1).Replace("\", "/")
    [string]::IsNullOrWhiteSpace((& git ls-files -- $relative | Out-String))
  })

  $manifestPending = $null -ne $manifest -and
    [string]::IsNullOrWhiteSpace((& git ls-files -- manifest.json | Out-String))

  if ($pending.Count -eq 0 -and -not $manifestPending) {
    Write-Log "All assets are tracked and pushed."
    break
  }

  $batch = @()
  $batchBytes = 0
  foreach ($file in $pending) {
    if ($batch.Count -ge $maxBatchFiles) { break }
    if ($batch.Count -gt 0 -and ($batchBytes + $file.Length) -gt $maxBatchBytes) {
      break
    }
    $batch += $file
    $batchBytes += $file.Length
  }

  # Publish the manifest only after every audio file has been committed.
  if ($pending.Count -eq 0 -and $manifestPending) {
    $batchPaths = @("manifest.json")
  } else {
    $batchPaths = @($batch | ForEach-Object {
      $_.FullName.Substring($repo.Length + 1).Replace("\", "/")
    })
  }

  if ($batchPaths.Count -eq 0) {
    Write-Log "No batch could be selected; stopping."
    break
  }

  Write-Log "Adding $($batchPaths.Count) file(s): $($batchPaths -join ', ')"
  & git add -- $batchPaths
  & git commit -m "Add Tilawat fallback asset chunk"
  if ($LASTEXITCODE -ne 0) {
    Write-Log "Commit failed; retrying in 60 seconds."
    Start-Sleep -Seconds 60
    continue
  }

  if (-not (Push-CurrentCommit)) {
    Write-Log "Push failed after retries; waiting 5 minutes."
    Start-Sleep -Seconds 300
  }
}

Write-Log "Chunked asset push finished."
