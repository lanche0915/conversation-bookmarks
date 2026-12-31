param([ValidateSet('Install','Start','Remove','Status')][string]$Mode='Status')
$ErrorActionPreference='Stop'
$app='ChatGPT'
$exe=Join-Path $PSScriptRoot ($app+'Bookmarks.exe')
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$name=$app+'Bookmarks-Watch-'+$sid
$svc=New-Object -ComObject Schedule.Service
$svc.Connect()
$folder=$svc.GetFolder('\')
$existing=$null
try { $existing=$folder.GetTask($name) } catch { if ($_.Exception.HResult -ne -2147024894) { throw } }
if ($existing) {
    $action=$existing.Definition.Actions.Item(1)
    if ($action.Path -ne $exe -or $action.Arguments -ne '--watch' -or $existing.Definition.Actions.Count -ne 1) {
        throw '同名任务不属于当前助手，已保留。'
    }
}
if ($Mode -eq 'Remove') {
    if ($existing) { $folder.DeleteTask($name,0) }
    return
}
if ($Mode -eq 'Status') {
    if ($existing) { '已注册 '+$app+'，状态 '+$existing.State } else { '未注册 '+$app }
    return
}
if ($Mode -eq 'Install') {
    if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw '未安装启动程序' }
    $task=$svc.NewTask(0)
    $task.RegistrationInfo.Description=$app+' 对话标记，登录后等待应用启动。仅以当前用户的普通权限运行。'
    $task.Principal.UserId=$sid
    $task.Principal.LogonType=3
    $task.Principal.RunLevel=0
    $task.Settings.ExecutionTimeLimit='PT0S'
    $task.Settings.DisallowStartIfOnBatteries=$false
    $task.Settings.StopIfGoingOnBatteries=$false
    $task.Settings.AllowDemandStart=$true
    $task.Settings.StartWhenAvailable=$true
    $task.Settings.MultipleInstances=2
    $task.Settings.RestartInterval='PT1M'
    $task.Settings.RestartCount=3
    $trigger=$task.Triggers.Create(9)
    $trigger.UserId=$sid
    $action=$task.Actions.Create(0)
    $action.Path=$exe
    $action.Arguments='--watch'
    $action.WorkingDirectory=$PSScriptRoot
    $existing=$folder.RegisterTaskDefinition($name,$task,6,$sid,$null,3)
}
if (!$existing -or !$existing.Enabled) { throw '等待任务不可用' }
if ($existing.State -ne 4) { [void]$existing.Run($null) }
