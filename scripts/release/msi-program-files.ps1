<#
.SYNOPSIS
  Make an MSI from `vpk pack --msi` install to C:\Program Files\<AppFolder> by default.

.DESCRIPTION
  vpk roots INSTALLFOLDER at TARGETDIR, which is the drive root (C:\SVG Edit). `--instLocation`
  sets who the app is installed for, never the folder. This moves INSTALLFOLDER under the
  standard ProgramFiles64Folder in the MSI's Directory table, the default that every install mode
  falls back on. VELOPACK_INSTALLDIR still overrides it.

  Newer vpk versions also send quiet installs to Program Files\<packId>, through a custom action.
  AppFolder must therefore be the packId, or the two defaults would differ.

  Windows only: it uses the Windows Installer COM object.
#>
param(
    [Parameter(Mandatory)][string]$Msi,
    [Parameter(Mandatory)][string]$AppFolder
)
$ErrorActionPreference = 'Stop'

# One OpenDatabase for everything, the check included: opening the same MSI twice in one process
# throws. Mode 1 is transacted, so nothing is written before Commit().
$installer = New-Object -ComObject WindowsInstaller.Installer
$db = $installer.OpenDatabase($Msi, 1)
try {
    # ProgramFiles64Folder needs a row of its own for the folder tree to link. It must not be a
    # TEMPORARY row: Commit drops those, and the install then fails with error 2705.
    $check = $db.OpenView("SELECT Directory FROM Directory WHERE Directory='ProgramFiles64Folder'")
    $check.Execute()
    $exists = $null -ne $check.Fetch()
    $check.Close()
    if (-not $exists) {
        $insert = $db.OpenView("INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('ProgramFiles64Folder','TARGETDIR','.')")
        $insert.Execute()
        $insert.Close()
    }

    # DefaultDir is "short name|long name", and the short name holds at most 8 characters.
    $short = $AppFolder.ToUpper() -replace '[^A-Z0-9]', ''
    if ($short.Length -gt 8) { $short = $short.Substring(0, 8) }
    $update = $db.OpenView("UPDATE Directory SET Directory_Parent='ProgramFiles64Folder', DefaultDir='$short|$AppFolder' WHERE Directory='INSTALLFOLDER'")
    $update.Execute()
    $update.Close()

    # An UPDATE that matches no row is silent, and would ship an MSI that installs to the drive root.
    $verify = $db.OpenView("SELECT Directory_Parent FROM Directory WHERE Directory='INSTALLFOLDER'")
    $verify.Execute()
    $record = $verify.Fetch()
    $parent = if ($record) { $record.StringData(1) } else { '<none>' }
    $verify.Close()
    if ($parent -ne 'ProgramFiles64Folder') {
        throw "INSTALLFOLDER's parent is '$parent', expected 'ProgramFiles64Folder'. $Msi is unchanged."
    }

    $db.Commit()
}
finally {
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($db)
}

Write-Output "$([System.IO.Path]::GetFileName($Msi)) installs to C:\Program Files\$AppFolder"
