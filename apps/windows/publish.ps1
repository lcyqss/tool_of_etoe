param(
  [ValidateSet("framework", "standalone")] [string]$Mode = "framework",
  [string]$Runtime = "win-x64",
  [string]$Output = "",
  [string]$SignTool = "",
  [string]$CertPath = "",
  [string]$CertPassword = ""
)

$ErrorActionPreference = "Stop"
$isStandalone = $Mode -eq "standalone"
if (-not $Output) { $Output = if ($isStandalone) { "dist-standalone" } else { "dist" } }

$publishArgs = @(
  "publish", "-c", "Release", "-r", $Runtime,
  "-p:PublishSingleFile=true", "-p:DebugType=None", "-p:DebugSymbols=false",
  "-o", $Output, "--nologo", "-v", "q"
)
if ($isStandalone) {
  $publishArgs += "-p:SelfContained=true", "-p:IncludeNativeLibrariesForSelfExtract=true", "-p:EnableCompressionInSingleFile=true"
} else {
  $publishArgs += "-p:SelfContained=false"
}

& dotnet @publishArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$exe = Join-Path $Output "eToe.exe"
if ($SignTool -and $CertPath) {
  # 可选代码签名：例如 SignTool="C:\Program Files (x86)\Windows Kits\10\bin\x64\signtool.exe"
  $signArgs = @("sign", "/fd", "SHA256", "/f", $CertPath, "/tr", "http://timestamp.digicert.com", "/td", "SHA256")
  if ($CertPassword) { $signArgs += @("/p", $CertPassword) }
  $signArgs += $exe
  & $SignTool @signArgs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$item = Get-Item $exe
$hash = Get-FileHash $exe -Algorithm MD5
Write-Output ("{0}  {1:N0} bytes  MD5 {2}" -f $exe, $item.Length, $hash.Hash.ToLower())
