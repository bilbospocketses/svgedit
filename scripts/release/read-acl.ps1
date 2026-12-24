<#
.SYNOPSIS
  Print who owns and who can use a folder and everything in it, as JSON for check-msi.ts.

.DESCRIPTION
  Windows only. An item whose permissions cannot be read stops the script: a gap in the list would
  look like a locked item.
#>
param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$sid = [System.Security.Principal.SecurityIdentifier]
$found = foreach ($item in @(Get-Item -LiteralPath $Folder -Force) + @(Get-ChildItem -LiteralPath $Folder -Recurse -Force)) {
    $acl = Get-Acl -LiteralPath $item.FullName
    # An item with no access list at all is open to everyone, and .NET reports it as such.
    $rules = foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
        @{
            sid    = $rule.IdentityReference.Value
            allow  = $rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow
            rights = [int]$rule.FileSystemRights
        }
    }
    @{ path = $item.FullName; owner = $acl.GetOwner($sid).Value; rules = @($rules) }
}
ConvertTo-Json -InputObject @($found) -Depth 4 -Compress
