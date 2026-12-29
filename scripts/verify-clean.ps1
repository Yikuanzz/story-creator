$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$area = Join-Path $root ".tmp/clean-build-$stamp"
$source = Join-Path $area "source"
New-Item -ItemType Directory -Force $source | Out-Null
foreach ($name in @("go.mod", "go.sum", "README.md", "internal", "web", "tests", "scripts", "docs")) {
    $item = Join-Path $root $name
    if (Test-Path -LiteralPath $item) { Copy-Item -LiteralPath $item -Destination $source -Recurse }
}
Get-ChildItem -LiteralPath $root -Filter "*.go" -File | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $source
}
$names = @("GOPROXY", "GOTOOLCHAIN", "TEMP", "TMP")
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, "Process") }
try {
    # Reuse the verified local module and compiler caches without network access.
    $env:GOPROXY = "off"
    $env:GOTOOLCHAIN = "local"
    $env:TEMP = Join-Path $area "temp"
    $env:TMP = $env:TEMP
    New-Item -ItemType Directory -Force $env:TEMP | Out-Null
    Push-Location $source
    try {
        & go version
        $exe = Join-Path $area "扉页故事工作台.exe"
        & go build -mod=readonly -trimpath -ldflags="-H=windowsgui" -o $exe .
        if ($LASTEXITCODE -ne 0) { throw "干净构建失败，退出码 $LASTEXITCODE" }
        & go test -mod=readonly ./...
        if ($LASTEXITCODE -ne 0) { throw "干净构建测试失败，退出码 $LASTEXITCODE" }
        if (Get-Command node -ErrorAction SilentlyContinue) {
            $tests = @(Get-ChildItem tests -Filter "*.test.mjs" -File | ForEach-Object FullName)
            if ($tests.Count -gt 0) {
                & node --test @tests
                if ($LASTEXITCODE -ne 0) { throw "前端测试失败，退出码 $LASTEXITCODE" }
            }
        }
        & go version -m $exe
        Write-Host "干净构建与测试完成 $exe"
    } finally { Pop-Location }
} finally {
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $previous[$name], "Process") }
}
