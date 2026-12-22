#requires -RunAsAdministrator
<#
Allow phones on the same LAN to reach the local Shake Party browser demo (TCP 3000).

It does exactly two things:
1. Disables the Windows Firewall inbound TCP BLOCK rules that target this node.exe on Public networks.
2. Adds an inbound ALLOW rule for node.exe on TCP 3000, limited to RemoteAddress=LocalSubnet.

Usage (elevated PowerShell):
  .\scripts\enable-lan-demo.ps1 -NodePath (Get-Command node).Source

To undo later:
  Remove-NetFirewallRule -DisplayName "Shake Party Local Demo TCP 3000 (LAN only)"
#>
param(
  [string]$NodePath = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root "data"
$logPath = Join-Path $logDir "firewall-fix.log"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Write-Log([string]$Message) {
  $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
  Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8
}

try {
  if (-not $NodePath) {
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd) {
      $NodePath = $cmd.Source
    } else {
      $nodeProcess = Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1
      if ($nodeProcess) { $NodePath = $nodeProcess.Path }
    }
  }
  if (-not $NodePath -or -not (Test-Path -LiteralPath $NodePath)) {
    throw "node.exe not found; pass -NodePath with the node.exe that runs the server."
  }
  $prog = (Resolve-Path -LiteralPath $NodePath).Path
  Write-Log "start (elevated): $prog"

  # Firewall policy store: find inbound TCP block rules that target this node.exe on Public.
  $store = "HKLM:\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules"
  $properties = (Get-ItemProperty -LiteralPath $store).PSObject.Properties | Where-Object { $_.Name -notlike "PS*" }
  $disabled = 0
  foreach ($prop in $properties) {
    $value = [string]$prop.Value
    if ($value -notmatch "^v\d+\.\d+\|") { continue }
    $fields = @{}
    foreach ($segment in ($value -split "\|")) {
      $eq = $segment.IndexOf("=")
      if ($eq -gt 0) { $fields[$segment.Substring(0, $eq)] = $segment.Substring($eq + 1) }
    }
    if ($fields["Action"] -ne "Block" -or $fields["Dir"] -ne "In" -or $fields["Protocol"] -ne "6") { continue }
    if ($fields["Active"] -ne "TRUE") { continue }
    if ([string]$fields["App"] -ine $prog) { continue }
    $profiles = @(([string]$fields["Profile"]) -split ",")
    if ($profiles -notcontains "Public") { continue }
    try {
      Disable-NetFirewallRule -Name $prop.Name -ErrorAction Stop
      Write-Log "disabled block rule: $($prop.Name)"
      $disabled += 1
    } catch {
      Write-Log "could not disable $($prop.Name): $($_.Exception.Message)"
    }
  }

  $displayName = "Shake Party Local Demo TCP 3000 (LAN only)"
  $existing = Get-NetFirewallRule -DisplayName $displayName -ErrorAction SilentlyContinue
  if ($existing) {
    Enable-NetFirewallRule -DisplayName $displayName -ErrorAction Stop | Out-Null
    Write-Log "allow rule already exists; ensured enabled: $displayName"
  } else {
    New-NetFirewallRule `
      -DisplayName $displayName `
      -Description "Allow LAN clients to reach the local Shake Party browser demo on TCP 3000. Remove or disable when demo access is no longer needed." `
      -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3000 `
      -RemoteAddress LocalSubnet -Profile Any -Program $prog -ErrorAction Stop | Out-Null
    Write-Log "added inbound allow rule: $displayName (TCP 3000, LocalSubnet, node.exe)"
  }
  Write-Log "done: disabled $disabled block rule(s)."
} catch {
  Write-Log ("failed: " + $_.Exception.Message)
  exit 1
}
