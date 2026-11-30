$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$mutex = New-Object Threading.Mutex($false,'Local\StoryDockDoubaoWorkerPanel')
try { $ownsMutex=$mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex=$true }
if (!$ownsMutex) { [Windows.Forms.MessageBox]::Show('执行器窗口已经打开'); exit }
$folder = Join-Path $env:LOCALAPPDATA 'StoryDock\DoubaoWorker'
[IO.Directory]::CreateDirectory($folder) | Out-Null
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetOwner($sid)
$acl.SetAccessRuleProtection($true,$false)
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
Set-Acl -LiteralPath $folder -AclObject $acl
$node = Join-Path $PSScriptRoot 'runtime\node.exe'
$cmd = Join-Path $PSScriptRoot 'worker\doubao-local\windows\control.cjs'
$form = New-Object Windows.Forms.Form
$form.Text = 'StoryDock · 豆包执行器'
$form.ClientSize = New-Object Drawing.Size(720,460)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.Font = New-Object Drawing.Font('Microsoft YaHei UI',10)
function Label($text,$y) {
  $l = New-Object Windows.Forms.Label
  $l.SetBounds(16,$y,685,26)
  $l.Text = $text
  $form.Controls.Add($l)
  return $l
}
function Button($text,$x,$y,$width,$action) {
  $b = New-Object Windows.Forms.Button
  $b.SetBounds($x,$y,$width,36)
  $b.Text = $text
  $b.Add_Click($action)
  $form.Controls.Add($b)
  return $b
}
function Pick($filter) {
  $p = New-Object Windows.Forms.OpenFileDialog
  $p.Filter = $filter
  if ($p.ShowDialog() -eq 'OK') { return $p.FileName }
}
function Control($verb,$arg) {
  $result = & $node $cmd $verb $arg 2>&1
  if ($LASTEXITCODE) {throw ($result -join [Environment]::NewLine)}
  return ($result -join [Environment]::NewLine)
}
$OutputEncoding = [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$null = Label '首次使用先复制设备公钥，管理员登记后导入本机的连接配置。' 14
$null = Button '复制设备公钥' 16 47 150 {try {[Windows.Forms.Clipboard]::SetText((Control key)); $status.Text='设备公钥已复制'} catch {$status.Text=$_.Exception.Message}}
$import = Button '导入连接配置' 178 47 150 {try {$f=Pick '连接配置 (*.json)|*.json'; if($f){$status.Text=Control import $f}} catch {$status.Text=$_.Exception.Message}}
$null = Button '打开豆包客户端' 340 47 160 {try {$f=Pick '豆包客户端 (Doubao.exe)|Doubao.exe'; if($f){Start-Process -FilePath $f -ArgumentList '--remote-debugging-address=127.0.0.1','--remote-debugging-port=9227'; $status.Text='请确认豆包已登录。若无法识别，请完全退出豆包后重新打开。'}} catch {$status.Text=$_.Exception.Message}}
$start = Button '开始执行' 16 100 150 {try {
  if(!(Test-Path (Join-Path $folder 'device.json'))){throw '请先导入本机连接配置'}
  [IO.File]::Delete((Join-Path $folder 'pause'))
  $script:job = Start-Process -FilePath $node -ArgumentList ('"'+$cmd+'" run') -WindowStyle Hidden -RedirectStandardOutput (Join-Path $folder 'worker.log') -RedirectStandardError (Join-Path $folder 'errors.log') -PassThru
  $start.Enabled=$false
  $import.Enabled=$false
  $status.Text='执行器已启动，正在连接和识别账号'
} catch {$status.Text=$_.Exception.Message}}
$pause = Button '完成当前任务后暂停' 178 100 200 { [IO.File]::WriteAllText((Join-Path $folder 'pause'),''); $status.Text='已请求暂停，等待当前任务结束' }
$status = Label '等待启动' 150
$null = Label '本机识别的账号与运行日志' 186
$log = New-Object Windows.Forms.TextBox
$log.Multiline=$true
$log.ReadOnly=$true
$log.ScrollBars='Vertical'
$log.SetBounds(16,216,685,222)
$form.Controls.Add($log)
$timer = New-Object Windows.Forms.Timer
$timer.Interval=1500
$timer.Add_Tick({
  $lines=@()
  $config=Join-Path $folder 'worker.json'
  if(Test-Path $config){try{$c=Get-Content -Raw -Encoding UTF8 $config|ConvertFrom-Json; $lines+=('账号（'+$c.accounts.Count+'） '+($c.accounts.label -join '、'))}catch{}}
  foreach($name in 'worker.log','errors.log'){ $p=Join-Path $folder $name; if(Test-Path $p){$lines+=Get-Content -Encoding UTF8 -Tail 12 $p} }
  $log.Text=$lines -join [Environment]::NewLine
  $active=$script:job -and !$script:job.HasExited
  if($script:job -and !$active){$status.Text='执行器已停止';$script:job=$null}
  $start.Enabled=!$active
  $import.Enabled=!$active
  $pause.Enabled=[bool]$active
})
$form.Add_FormClosing({param($s,$e) if($script:job -and !$script:job.HasExited){$e.Cancel=$true;[IO.File]::WriteAllText((Join-Path $folder 'pause'),'');$status.Text='正在暂停，当前任务结束后即可关闭窗口'}})
$timer.Start()
[void]$form.ShowDialog()
$mutex.ReleaseMutex()
