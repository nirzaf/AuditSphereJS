function Get-ReferenceDigest([string]$text) {
  [Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($text))).ToLowerInvariant()
}
$period = [ordered]@{
  Id='00000000-0000-4000-8000-000000000005'
  PeriodCode='2026'
  StartDate='2026-01-01'
  EndDate='2026-12-31'
  Currency='QAR'
  Basis='ACCRUAL & دفاتر'
  Status='OPEN'
}
$inputCsv = "PeriodCode,Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode`r`n2026,A,001,`"Cash, bank`",1.25,QAR,`r`n2026,A,002,Income,-1.25,qar,"
$review = [ordered]@{
  FirmId='00000000-0000-4000-8000-000000000001'
  UserId='00000000-0000-4000-8000-000000000002'
  SessionEpoch=[long]9007199254740993
  engagementId='00000000-0000-4000-8000-000000000003'
  clientId='00000000-0000-4000-8000-000000000004'
  FileSha256=(Get-ReferenceDigest $inputCsv)
  periods=@($period)
}
$review.FileSha256
Get-ReferenceDigest ([System.Text.Json.JsonSerializer]::Serialize[object]($period))
Get-ReferenceDigest ([System.Text.Json.JsonSerializer]::Serialize[object]($review))
