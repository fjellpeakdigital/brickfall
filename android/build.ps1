# Builds Brickfall.apk straight from the Android SDK build-tools.
# No Gradle, no Android Studio, no Maven downloads.
#
#   pwsh android\build.ps1
#
# Output: android\build\Brickfall.apk

$ErrorActionPreference = 'Stop'

$JAVA = "$HOME\scoop\apps\temurin17-jdk\current"
$SDK  = "$HOME\scoop\apps\android-clt\current"
$BT   = "$SDK\build-tools\34.0.0"
$PLAT = "$SDK\platforms\android-34\android.jar"

foreach ($p in @("$JAVA\bin\javac.exe", "$BT\aapt2.exe", "$PLAT")) {
    if (-not (Test-Path $p)) { throw "Missing build tool: $p" }
}

# d8.bat and apksigner.bat are wrappers that look for a JVM on their own.
$env:JAVA_HOME = $JAVA
$env:PATH = "$JAVA\bin;$env:PATH"

$root  = $PSScriptRoot
$build = Join-Path $root 'build'
$ks    = Join-Path $root 'keystore'

Remove-Item -Recurse -Force $build -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $build, "$build\gen", "$build\classes", $ks | Out-Null

Write-Host '[1/7] compiling resources'
& "$BT\aapt2.exe" compile --dir "$root\res" -o "$build\res.zip"
if ($LASTEXITCODE) { throw 'aapt2 compile failed' }

Write-Host '[2/7] linking resources, manifest and assets'
& "$BT\aapt2.exe" link `
    -o "$build\base.apk" `
    -I $PLAT `
    --manifest "$root\AndroidManifest.xml" `
    -R "$build\res.zip" `
    -A "$root\assets" `
    --java "$build\gen" `
    --min-sdk-version 24 `
    --target-sdk-version 34 `
    --auto-add-overlay
if ($LASTEXITCODE) { throw 'aapt2 link failed' }

Write-Host '[3/7] compiling java'
$srcs = @(Get-ChildItem -Recurse -Filter *.java -Path "$root\java", "$build\gen" | ForEach-Object FullName)
& "$JAVA\bin\javac.exe" -source 8 -target 8 -nowarn -Xlint:-options `
    -bootclasspath $PLAT -classpath $PLAT -d "$build\classes" @srcs
if ($LASTEXITCODE) { throw 'javac failed' }

Write-Host '[4/7] dexing'
$classes = @(Get-ChildItem -Recurse -Filter *.class -Path "$build\classes" | ForEach-Object FullName)
& "$BT\d8.bat" --min-api 24 --lib $PLAT --output $build @classes
if ($LASTEXITCODE) { throw 'd8 failed' }

Write-Host '[5/7] packaging dex into the apk'
Copy-Item "$build\base.apk" "$build\unsigned.apk" -Force
python -c @"
import zipfile, sys
with zipfile.ZipFile(r'$build\unsigned.apk', 'a', zipfile.ZIP_DEFLATED) as z:
    z.write(r'$build\classes.dex', 'classes.dex')
"@
if ($LASTEXITCODE) { throw 'packaging dex failed' }

Write-Host '[6/7] aligning'
& "$BT\zipalign.exe" -f -p 4 "$build\unsigned.apk" "$build\aligned.apk"
if ($LASTEXITCODE) { throw 'zipalign failed' }

# A self-signed key, used only so Android will accept the sideload. Keep it if
# you ever want to install an updated build over the top of this one.
$jks = Join-Path $ks 'brickfall.jks'
$pwFile = Join-Path $ks 'password.txt'
if (-not (Test-Path $jks)) {
    Write-Host '      generating a signing key'
    $pw = -join ((1..28) | ForEach-Object { [char[]]'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789' | Get-Random })
    Set-Content -Path $pwFile -Value $pw -NoNewline
    & "$JAVA\bin\keytool.exe" -genkeypair -v `
        -keystore $jks -alias brickfall `
        -keyalg RSA -keysize 2048 -validity 10950 `
        -storepass $pw -keypass $pw `
        -dname 'CN=Brickfall' | Out-Null
    if ($LASTEXITCODE) { throw 'keytool failed' }
}
$pw = (Get-Content $pwFile -Raw).Trim()

Write-Host '[7/7] signing'
& "$BT\apksigner.bat" sign `
    --ks $jks --ks-key-alias brickfall `
    --ks-pass "pass:$pw" --key-pass "pass:$pw" `
    --out "$build\Brickfall.apk" "$build\aligned.apk"
if ($LASTEXITCODE) { throw 'apksigner failed' }

& "$BT\apksigner.bat" verify --verbose "$build\Brickfall.apk"

Remove-Item "$build\base.apk", "$build\unsigned.apk", "$build\aligned.apk", "$build\res.zip" -ErrorAction SilentlyContinue
$size = [math]::Round((Get-Item "$build\Brickfall.apk").Length / 1KB)
Write-Host ""
Write-Host "Built $build\Brickfall.apk ($size KB)"
