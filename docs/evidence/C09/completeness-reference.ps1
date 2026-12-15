# Independent .NET decimal fixture for AccountingAnalysisService.GeneralLedger v2. No database.
$ErrorActionPreference = 'Stop'
$invariant = [Globalization.CultureInfo]::InvariantCulture
function Format-Money([decimal]$Amount) { $Amount.ToString('0.000000', $invariant) }
function Get-Digest([string]$InputText) {
  [Convert]::ToHexStringLower([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($InputText)))
}
$rows = @(
  @{ Code='𐐀'; Opening=$null; Movement=0d; Closing=0d },
  @{ Code='B'; Opening=-99999999999999.999999d; Movement=-0.000001d; Closing=-99999999999999.999998d },
  @{ Code='A'; Opening=99999999999999.999999d; Movement=0.000001d; Closing=99999999999999.999998d }
)
$codes = [string[]]$rows.Code
[Array]::Sort($codes, [StringComparer]::Ordinal)
$account = @('calculationVersion=2')
$rollforward = @('calculationVersion=2')
$absolute = 0d
foreach ($code in $codes) {
  $row = $rows | Where-Object { $_.Code -ceq $code }
  $opening = 'UNKNOWN'
  $residual = 'UNKNOWN'
  $reverse = 'UNKNOWN'
  if ($null -ne $row.Opening) {
    $opening = Format-Money $row.Opening
    $difference = $row.Opening + $row.Movement - $row.Closing
    $residual = Format-Money $difference
    $reverse = Format-Money ($row.Closing - $row.Opening - $row.Movement)
    $absolute += [Math]::Abs($difference)
  }
  $prefix = @($code.Length, $code, $opening, (Format-Money $row.Movement), (Format-Money $row.Closing)) -join ':'
  $account += "$prefix`:$residual"
  $rollforward += "$prefix`:$reverse"
}
Get-Digest ($account -join "`n")
Get-Digest ($rollforward -join "`n")
Format-Money $absolute
