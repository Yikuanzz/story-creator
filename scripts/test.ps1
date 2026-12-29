$ErrorActionPreference = "Stop"
Push-Location (Split-Path $PSScriptRoot -Parent)
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
try {
    $testTemp = Join-Path (Get-Location) ".tmp/test-temp"
    New-Item -ItemType Directory -Force $testTemp | Out-Null
    $env:TEMP = $testTemp
    $env:TMP = $testTemp
    & go test ./...
    if ($LASTEXITCODE -ne 0) { throw "Go 测试失败，退出码 $LASTEXITCODE" }
    if (Get-Command node -ErrorAction SilentlyContinue) {
        $tests = @(Get-ChildItem tests -Filter "*.test.mjs" -File -ErrorAction SilentlyContinue | ForEach-Object FullName)
        if ($tests.Count -gt 0) {
            & node --test @tests
            if ($LASTEXITCODE -ne 0) { throw "前端测试失败，退出码 $LASTEXITCODE" }
        }
    }
} finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
    Pop-Location
}
