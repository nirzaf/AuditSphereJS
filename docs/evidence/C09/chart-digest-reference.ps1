# PowerShell 7, System.Text.Json. Property order follows ChartPublicationQuery.Digest.
$root = [guid]'11111111-1111-4111-8111-111111111111'
$child = [guid]'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
$canonical = [ordered]@{
  Accounts=@(
    [ordered]@{
      Id=$root
      StableIdentity='assets'
      AccountCode='010'
      AccountName='أصول & other'
      AccountType='ASSET'
      NormalBalance='DEBIT'
      IsPosting=$false
      ParentAccountId=$null
      Status='ACTIVE'
    }
    [ordered]@{
      Id=$child
      StableIdentity='cash'
      AccountCode='011'
      AccountName='Cash'
      AccountType='ASSET'
      NormalBalance='DEBIT'
      IsPosting=$true
      ParentAccountId=$root
      Status='ACTIVE'
    }
  )
  Aliases=@([ordered]@{
    Id=[guid]'ffffffff-ffff-4fff-8fff-ffffffffffff'
    ClientAccountId=$child
    SourceSystem='ERP'
    AliasCode='11'
    AliasName='Cash "bank"'
  })
}
$text = [System.Text.Json.JsonSerializer]::Serialize[object]($canonical)
[Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($text))).ToLowerInvariant()
