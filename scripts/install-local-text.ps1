# Optional, per-user installation. No credentials or administrator rights required.
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'DSH-Moments\llama'
New-Item -ItemType Directory -Force -Path $root | Out-Null
function Get-VerifiedArtifact([string]$Url, [string]$Name, [string]$Sha256) {
    $file = Join-Path $root $Name
    if (Test-Path -LiteralPath $file) {
        if ((Get-FileHash -LiteralPath $file).Hash -ne $Sha256) { throw "Unexpected existing file: $file" }
        return $file
    }
    $part = "$file.part"
    curl.exe --fail --show-error --location --proto '=https' --retry 2 --output $part $Url
    if ($LASTEXITCODE -ne 0) { throw "Download failed: $Name" }
    if ((Get-FileHash -LiteralPath $part).Hash -ne $Sha256) { throw "Checksum mismatch: $Name" }
    Move-Item -LiteralPath $part -Destination $file
    return $file
}
$archive = Get-VerifiedArtifact 'https://github.com/ggml-org/llama.cpp/releases/download/b13528/llama-b13528-bin-win-cpu-x64.zip' 'llama-b13528-bin-win-cpu-x64.zip' 'd8905ace0685b369a556fa16a517b3b4936eaf1bc50df801f40e886eaabe9346'
$null = Get-VerifiedArtifact 'https://modelscope.cn/models/Qwen/Qwen3-4B-GGUF/resolve/master/Qwen3-4B-Q4_K_M.gguf' 'Qwen3-4B-Q4_K_M.gguf' '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5'
if (!(Test-Path -LiteralPath (Join-Path $root 'b13528-cpu\llama-completion.exe'))) {
    Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $root 'b13528-cpu')
}
Write-Output "Installed in $root. Select Qwen in DSH Moments settings."
