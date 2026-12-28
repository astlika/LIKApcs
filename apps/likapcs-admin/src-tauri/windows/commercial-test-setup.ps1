# Experimental installer only. No installation credential is written to command lines or logs.
param([Parameter(Mandatory=$true)][string]$PluginDir)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'LIKApcs Commercial Test - Setup'
$form.StartPosition = 'CenterScreen'
$form.Size = New-Object System.Drawing.Size(580, 250)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.Add_Shown({ $form.Activate() })
$label = New-Object System.Windows.Forms.Label
$label.Text = 'License Key:'; $label.Left = 20; $label.Top = 20; $label.Width = 520
$form.Controls.Add($label)
$license = New-Object System.Windows.Forms.TextBox
$license.Left = 20; $license.Top = 45; $license.Width = 520; $license.UseSystemPasswordChar = $true
$form.Controls.Add($license)
$note = New-Object System.Windows.Forms.Label
$note.Text = 'Test only: use a separate Windows VM connected to Tailscale.'
$note.Left = 20; $note.Top = 85; $note.Width = 520; $note.Height = 35
$form.Controls.Add($note)
$ok = New-Object System.Windows.Forms.Button
$ok.Text = 'Activate'; $ok.Left = 330; $ok.Top = 145; $ok.Width = 95
$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = 'Cancel'; $cancel.Left = 445; $cancel.Top = 145; $cancel.Width = 95
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.Controls.Add($ok); $form.Controls.Add($cancel); $form.CancelButton = $cancel
$script:activationAttempted = $false
$ok.Add_Click({
  try {
    if ([string]::IsNullOrWhiteSpace($license.Text)) { throw 'Enter your License Key.' }
    $ok.Enabled = $false; $form.UseWaitCursor = $true; [System.Windows.Forms.Application]::DoEvents()
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = Join-Path $PluginDir 'likapcs-activation-node.exe'
    $start.Arguments = '"' + (Join-Path $PluginDir 'commercial-activation.cjs') + '" "' + (Join-Path $PluginDir 'likaapps-bootstrap.json') + '"'
    $start.UseShellExecute = $false; $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true; $start.RedirectStandardError = $true
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $start
    $script:activationAttempted = $true
    if (-not $process.Start()) { throw 'Could not start activation.' }
    $process.StandardInput.Write((ConvertTo-Json -Compress @{ licenseKey = $license.Text.Trim() }))
    $process.StandardInput.Close()
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit(70000)) { $process.Kill(); throw 'Activation timed out. Contact support before retrying.' }
    if ($process.ExitCode -ne 0) { throw 'Activation failed. Check the key and Tailscale connection. Contact support before retrying.' }
    $result = $stdoutTask.GetAwaiter().GetResult() | ConvertFrom-Json
    if (-not $result.installationToken -or -not $result.installationId -or -not $result.url -or -not $result.publicKeyPem) { throw 'Invalid activation response. Contact support before retrying.' }
    $root = Join-Path $env:LOCALAPPDATA 'LIKApcs-Commercial-Test'
    [IO.Directory]::CreateDirectory($root) | Out-Null
    $data = @{
      url = $result.url
      license = (ConvertTo-SecureString $license.Text.Trim() -AsPlainText -Force | ConvertFrom-SecureString)
      token = (ConvertTo-SecureString $result.installationToken -AsPlainText -Force | ConvertFrom-SecureString)
      installationId = $result.installationId
      publicKeyPem = $result.publicKeyPem
      allowPrivateHttp = $false
    }
    $json = ConvertTo-Json -InputObject $data -Compress
    [IO.File]::WriteAllText((Join-Path $root 'commercial-config.json'), $json, (New-Object System.Text.UTF8Encoding($false)))
    $license.Clear()
    $form.DialogResult = [System.Windows.Forms.DialogResult]::OK
    $form.Close()
  } catch {
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Setup', 'OK', 'Warning') | Out-Null
  } finally { if (-not $script:activationAttempted) { $ok.Enabled = $true }; $form.UseWaitCursor = $false }
})
if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 1 }
exit 0
