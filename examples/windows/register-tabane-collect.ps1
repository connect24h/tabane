# Registers a Windows Scheduled Task that runs "tabane collect" every hour.
# Edit: set $TabaneExe to the full path of tabane.cmd if it is not on your default PATH,
# and adjust $TaskName or the repetition interval if desired.

$TaskName = 'tabane-collect'
$TabaneExe = 'tabane.cmd'   # e.g. "$env:APPDATA\npm\tabane.cmd"

$Action = New-ScheduledTaskAction -Execute $TabaneExe -Argument 'collect'
$Trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date `
  -RepetitionInterval (New-TimeSpan -Hours 1) `
  -RepetitionDuration (New-TimeSpan -Days 3650)
$Settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description 'Collect AI CLI token usage with tabane every hour' `
  -Force
