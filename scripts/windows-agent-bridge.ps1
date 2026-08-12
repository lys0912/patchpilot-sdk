$encoded = $env:PATCHPILOT_WINDOWS_AGENT_INVOCATION
if ([string]::IsNullOrWhiteSpace($encoded)) {
  Write-Error "PATCHPILOT_WINDOWS_AGENT_INVOCATION is missing."
  exit 2
}

$json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))
$invocation = $json | ConvertFrom-Json
$executable = [string] $invocation.command
$executableArguments = @($invocation.arguments | ForEach-Object { [string] $_ })

function ConvertTo-WindowsCommandLineArgument {
  param([AllowEmptyString()][string] $Argument)

  if ($Argument.Length -gt 0 -and $Argument -notmatch '[\s"]') {
    return $Argument
  }

  $builder = [Text.StringBuilder]::new()
  [void] $builder.Append('"')
  $backslashes = 0
  foreach ($character in $Argument.ToCharArray()) {
    if ($character -eq '\') {
      $backslashes++
      continue
    }

    if ($character -eq '"') {
      [void] $builder.Append(('\' * (($backslashes * 2) + 1)))
      [void] $builder.Append('"')
      $backslashes = 0
      continue
    }

    if ($backslashes -gt 0) {
      [void] $builder.Append(('\' * $backslashes))
      $backslashes = 0
    }

    [void] $builder.Append($character)
  }

  if ($backslashes -gt 0) {
    [void] $builder.Append(('\' * ($backslashes * 2)))
  }

  [void] $builder.Append('"')
  return $builder.ToString()
}

$resolved = Get-Command $executable -CommandType Application -ErrorAction Stop | Select-Object -First 1
$argumentLine = ($executableArguments | ForEach-Object { ConvertTo-WindowsCommandLineArgument $_ }) -join ' '
$startOptions = @{
  FilePath = $resolved.Source
  NoNewWindow = $true
  Wait = $true
  PassThru = $true
}
if ($argumentLine.Length -gt 0) {
  $startOptions.ArgumentList = $argumentLine
}

$process = Start-Process @startOptions
exit $process.ExitCode
