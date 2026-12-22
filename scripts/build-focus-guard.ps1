$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $installation) { throw 'Visual C++ x64 build tools are required' }
$vcvars = Join-Path $installation 'VC\Auxiliary\Build\vcvars64.bat'
$native = Join-Path $root 'desktop\native'
$build = Join-Path $root '.tmp\focus-guard-build'
New-Item -ItemType Directory -Path $build -Force | Out-Null
$source = 'desktop\native\focus_guard.cpp'
$dll = Join-Path $native 'dsh_focus_guard_x64.dll'
$object = '.tmp\focus-guard-build\focus_guard.obj'
$lib = '.tmp\focus-guard-build\focus_guard.lib'
$batch = Join-Path $build 'build.cmd'
$lines = @('@echo off', "call `"$vcvars`" >nul", 'if errorlevel 1 exit /b %errorlevel%',
    "cl /nologo /LD /O2 /W4 /WX /MT /utf-8 /std:c++17 /Fo`"$object`" `"$source`" /link user32.lib /OUT:desktop\native\dsh_focus_guard_x64.dll /IMPLIB:`"$lib`"", 'exit /b %errorlevel%')
# cmd reads this file using the active ANSI code page on this Windows install.
[IO.File]::WriteAllLines($batch, $lines, [Text.Encoding]::GetEncoding([Globalization.CultureInfo]::CurrentCulture.TextInfo.ANSICodePage))
Push-Location -LiteralPath $root
try { & $env:ComSpec /d /c "`"$batch`"" } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw "Native guard compilation failed: $LASTEXITCODE" }
Get-FileHash -LiteralPath $dll -Algorithm SHA256
