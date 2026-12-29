param(
    [string]$Output = "dist/扉页故事工作台.exe"
)
$ErrorActionPreference = "Stop"
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    $directory = Split-Path $Output -Parent
    if ($directory) { New-Item -ItemType Directory -Force $directory | Out-Null }
    & go build -mod=readonly -trimpath -ldflags="-H=windowsgui" -o $Output .
    if ($LASTEXITCODE -ne 0) { throw "Windows 构建失败，退出码 $LASTEXITCODE" }
    Write-Host "构建完成 $Output"
} finally {
    Pop-Location
}
