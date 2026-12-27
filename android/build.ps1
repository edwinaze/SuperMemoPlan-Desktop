param(
    [string]$Sdk = $(if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'SuperMemoPlan\android-sdk' }),
    [switch]$SkipWeb,
    [switch]$Preview
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = Split-Path $PSScriptRoot
$tools = Join-Path $Sdk 'build-tools\35.0.0'
$platform = Join-Path $Sdk 'platforms\android-35\android.jar'
$work = Join-Path $env:TEMP ("smp-android-" + [Guid]::NewGuid().ToString('N'))
$signing = Join-Path $env:LOCALAPPDATA 'SuperMemoPlan\signing'
$store = Join-Path $signing 'android.p12'
$protected = Join-Path $signing 'password.dpapi'
Push-Location $root
try {
    if (!$SkipWeb) {
        node node_modules/typescript/bin/tsc -b
        node node_modules/vite/bin/vite.js build
    }
    [xml]$manifest = Get-Content android/AndroidManifest.xml -Raw
    $version = $manifest.manifest.versionName
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid Android versionName.' }
    $apk = Join-Path $root "artifacts\SuperMemoPlan-$version-android.apk"
    $manifestArgs = @()
    if ($Preview) {
        $apk = Join-Path $env:TEMP 'SuperMemoPlan-preview.apk'
        $manifestArgs = @('--rename-manifest-package', 'com.supermemoplan.mobile.preview')
    }
    New-Item -ItemType Directory -Force -Path $work,"$work\classes","$work\res","$work\dex",$signing,"$root\artifacts" | Out-Null
    Copy-Item -Recurse -Path 'src-tauri\icons\android\*','android\res\*' -Destination "$work\res"
    & "$tools\aapt2.exe" compile --dir "$work\res" -o "$work\res.zip"
    & "$tools\aapt2.exe" link -o "$work\base.apk" -I $platform --manifest android/AndroidManifest.xml @manifestArgs "$work\res.zip"
    Copy-Item -LiteralPath dist -Recurse -Destination "$work\assets"
    javac --release 11 -encoding UTF-8 -cp $platform -d "$work\classes" android/src/PlannerActivity.java android/src/TaskReminders.java
    jar --create --file "$work\app.jar" -C "$work\classes" .
    java -cp "$tools\lib\d8.jar" com.android.tools.r8.D8 --min-api 26 --lib $platform --output "$work\dex" "$work\app.jar"
    jar --update --file "$work\base.apk" -C "$work\dex" classes.dex -C $work assets
    & "$tools\zipalign.exe" -f 4 "$work\base.apk" "$work\aligned.apk"
    if (!(Test-Path -LiteralPath $store)) {
        if (Test-Path -LiteralPath $protected) { throw 'Signing keystore missing. Restore it before building an update.' }
        $random = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
        $env:SMP_APK_PASS = [Convert]::ToBase64String($random)
        ConvertTo-SecureString $env:SMP_APK_PASS -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $protected
        keytool -genkeypair -keystore $store -storetype PKCS12 -alias plan -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=SuperMemo Plan personal build" -storepass:env SMP_APK_PASS
    } else {
        $secret = Get-Content -LiteralPath $protected | ConvertTo-SecureString
        $env:SMP_APK_PASS = [Net.NetworkCredential]::new('', $secret).Password
    }
    java -jar "$tools\lib\apksigner.jar" sign --ks $store --ks-pass env:SMP_APK_PASS --v4-signing-enabled false --out $apk "$work\aligned.apk"
    java -jar "$tools\lib\apksigner.jar" verify --verbose $apk
    Get-FileHash -LiteralPath $apk
} finally {
    Remove-Item Env:\SMP_APK_PASS -ErrorAction SilentlyContinue
    Pop-Location
    if ((Split-Path $work) -eq $env:TEMP -and (Split-Path $work -Leaf) -match '^smp-android-[a-f0-9]{32}$' -and (Test-Path -LiteralPath $work)) {
        Remove-Item -LiteralPath $work -Recurse -Force
    }
}
