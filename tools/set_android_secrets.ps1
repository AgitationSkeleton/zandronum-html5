# Sets the four Android signing secrets on a GitHub repo (-Repo) from an
# existing keystore, so the App workflow signs Zandronum HTML5 with it.
# Run it yourself: nothing is printed or saved, and the passwords are typed at prompts.
#   powershell -ExecutionPolicy Bypass -File tools\set_android_secrets.ps1 -Keystore <path to .jks>
param(
  [Parameter(Mandatory = $true)][string]$Keystore,
  [string]$Repo = 'AgitationSkeleton/zandronum-html5'
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Keystore)) { throw "No file at $Keystore" }

function Read-Plain([string]$prompt) {
  $s = Read-Host -AsSecureString $prompt
  $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
}

$alias = Read-Host 'Key alias'
$storePass = Read-Plain 'Keystore password'
$keyPass = Read-Plain 'Key password (Enter if the same as the keystore password)'
if (-not $keyPass) { $keyPass = $storePass }

$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Keystore)))
$b64 | gh secret set ZANDRONUM_KEYSTORE_BASE64 -R $Repo
$storePass | gh secret set ZANDRONUM_KEYSTORE_PASSWORD -R $Repo
$alias | gh secret set ZANDRONUM_KEY_ALIAS -R $Repo
$keyPass | gh secret set ZANDRONUM_KEY_PASSWORD -R $Repo
Write-Host "Set the four signing secrets on $Repo."
