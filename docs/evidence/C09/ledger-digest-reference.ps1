# PowerShell 7, System.Text.Json. Property order follows ComputeGeneralLedgerChunkDigest.
function Get-ReferenceDigest([string]$text) {
  [Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($text))).ToLowerInvariant()
}
function Get-Exact([string]$text) {
  [decimal]::Round([decimal]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 6, [MidpointRounding]::ToEven)
}
$canonical = [ordered]@{
  Currency='QAR'
  Transactions=@([ordered]@{
    StableJournalId='J1'
    DocumentNumber='A, "ب" & +'
    PostingDate=[DateOnly]::new(2024,2,29)
    DocumentDate=$null
    ServiceDate=[DateOnly]::new(2024,1,1)
    SourceUser='Ann'
    SourceSystem='ERP'
    ReversalReference=$null
    IsManual=$true
    IsYearEnd=$false
    Lines=@(
      [ordered]@{
        StableLineId='L1'
        AccountCode='cash'
        Debit=(Get-Exact '99999999999999.999999')
        Credit=(Get-Exact '0.00')
        OriginalCurrency='QAR'
        OriginalAmount=(Get-Exact '99999999999999.999999')
        FunctionalAmount=(Get-Exact '99999999999999.999999')
        PartyIdentifier=''; Branch='qa'; CostCentre=''; Department=''; Project=''; IntercompanyCounterparty=''
      }
      [ordered]@{
        StableLineId='L2'
        AccountCode='income'
        Debit=(Get-Exact '0')
        Credit=(Get-Exact '99999999999999.999999')
        OriginalCurrency='USD'
        OriginalAmount=(Get-Exact '-24.10')
        FunctionalAmount=(Get-Exact '-99999999999999.999999')
        PartyIdentifier=''; Branch=''; CostCentre=''; Department=''; Project=''; IntercompanyCounterparty=''
      }
    )
  })
}
$chunk = Get-ReferenceDigest ("gl-import.chunk.v2`n" + [System.Text.Json.JsonSerializer]::Serialize[object]($canonical))
$chunk
Get-ReferenceDigest ("gl-import.single.v2`n" + $chunk)
