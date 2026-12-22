param(
  [string]$Path,
  [string]$Thumbprint = 'D54E26CAE38C7C302FE583A7C3360A93C5C1EA5B'
)
$ErrorActionPreference = 'Stop'
if (-not $Path) {
  $root = Split-Path -Parent $PSScriptRoot
  $version = & (Join-Path $root '.tmp\exe-build-env\Scripts\python.exe') (Join-Path $root 'client\version.py')
  if ($LASTEXITCODE -ne 0 -or $version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid client version.' }
  $Path = Join-Path $root "release\DSH-Moments-Client-$version-win64-exe\DSH-Moments-Client.exe"
}
$certificate = Get-Item -LiteralPath "Cert:\CurrentUser\My\$Thumbprint"
if (-not $certificate.HasPrivateKey) { throw 'Code signing private key is unavailable.' }
$result = Set-AuthenticodeSignature -LiteralPath $Path -Certificate $certificate -HashAlgorithm SHA256 -TimestampServer 'http://timestamp.digicert.com'
if (-not $result.SignerCertificate -or $result.SignerCertificate.Thumbprint -ne $Thumbprint) { throw 'Signature was not written.' }
if (-not $result.TimeStamperCertificate) { throw 'Timestamp was not written.' }
$result | Select-Object Path,Status,StatusMessage,SignerCertificate,TimeStamperCertificate
