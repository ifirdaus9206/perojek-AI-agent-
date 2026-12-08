# Jalankan PC Video Studio Worker (Mod Hybrid — hanya ambil tugas video_gen)
# Pastikan fail worker\.env mempunyai SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path ".env")) {
    Write-Host "Fail .env tidak dijumpai di $PSScriptRoot!" -ForegroundColor Red
    Write-Host "Salin .env.example kepada .env dan isi SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY." -ForegroundColor Yellow
    exit 1
}

# Muatkan pembolehubah daripada .env
Get-Content ".env" | ForEach-Object {
    if ($_ -match '^\s*([^#][^=]+)=(.*)$') {
        [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim(), "Process")
    }
}

$env:WORKER_ROLE = "pc-video"
Write-Host "Memulakan PC Video Studio Worker (WORKER_ROLE=pc-video)..." -ForegroundColor Cyan
npm start
