# Experimental installer dialog. Tokens are encrypted with Windows DPAPI for the current user.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'LIKApcs Commercial Test - Setup'
$form.StartPosition = 'CenterScreen'
$form.Size = New-Object System.Drawing.Size(650, 470)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.Add_Shown({ $form.Activate() })
function Add-Label([string]$text, [int]$top) {
  $label = New-Object System.Windows.Forms.Label
  $label.Text = $text; $label.Left = 20; $label.Top = $top; $label.Width = 590; $label.Height = 20
  $form.Controls.Add($label)
}
function Add-Input([int]$top, [bool]$secret) {
  $inputBox = New-Object System.Windows.Forms.TextBox
  $inputBox.Left = 20; $inputBox.Top = $top; $inputBox.Width = 590
  $inputBox.UseSystemPasswordChar = $secret
  $form.Controls.Add($inputBox)
  return $inputBox
}
Add-Label 'Management URL (HTTPS recommended):' 15
$url = Add-Input 37 $false
Add-Label 'License Key:' 69
$license = Add-Input 91 $true
Add-Label 'Installation Token (not an admin token):' 123
$token = Add-Input 145 $true
Add-Label 'Independently verified Ed25519 public key PEM file path:' 177
$keyPath = Add-Input 199 $false
$browse = New-Object System.Windows.Forms.Button
$browse.Text = 'Browse...'; $browse.Left = 510; $browse.Top = 229; $browse.Width = 100
$browse.Add_Click({ $dialog = New-Object System.Windows.Forms.OpenFileDialog; $dialog.Filter = 'PEM files (*.pem)|*.pem|All files (*.*)|*.*'; if ($dialog.ShowDialog() -eq 'OK') { $keyPath.Text = $dialog.FileName } })
$form.Controls.Add($browse)
$http = New-Object System.Windows.Forms.CheckBox
$http.Left = 20; $http.Top = 265; $http.Width = 590; $http.Height = 40
$http.Text = 'Allow private LAN/Tailscale HTTP for isolated tests only (credentials are unencrypted in transit)'
$form.Controls.Add($http)
Add-Label 'Test only: use an isolated Windows VM, never the live LIKApcs database.' 315
$ok = New-Object System.Windows.Forms.Button
$ok.Text = 'Continue'; $ok.Left = 405; $ok.Top = 365; $ok.Width = 95
$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = 'Cancel'; $cancel.Left = 515; $cancel.Top = 365; $cancel.Width = 95
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.Controls.Add($ok); $form.Controls.Add($cancel); $form.CancelButton = $cancel
$ok.Add_Click({
  try {
    $parsed = $null
    if (-not [Uri]::TryCreate($url.Text.Trim(), [UriKind]::Absolute, [ref]$parsed) -or @('http','https') -notcontains $parsed.Scheme -or $parsed.UserInfo -or $parsed.Query -or $parsed.Fragment -or $parsed.AbsolutePath -ne '/') { throw 'Enter an HTTP(S) server origin without a path or credentials.' }
    if ($parsed.Scheme -eq 'http' -and -not $http.Checked) { throw 'For HTTP testing you must acknowledge the plaintext warning.' }
    if ([string]::IsNullOrWhiteSpace($license.Text) -or [string]::IsNullOrWhiteSpace($token.Text)) { throw 'Enter both the license key and the installation token.' }
    if (-not (Test-Path -LiteralPath $keyPath.Text -PathType Leaf)) { throw 'Select the independently verified public key PEM file.' }
    $pem = [IO.File]::ReadAllText($keyPath.Text)
    if ($pem.Length -gt 8192 -or $pem -notmatch '-----BEGIN PUBLIC KEY-----') { throw 'The selected file is not a public key PEM.' }
    $root = Join-Path $env:LOCALAPPDATA 'LIKApcs-Commercial-Test'
    [IO.Directory]::CreateDirectory($root) | Out-Null
    $data = @{
      url = $parsed.GetLeftPart([UriPartial]::Authority)
      license = (ConvertTo-SecureString $license.Text -AsPlainText -Force | ConvertFrom-SecureString)
      token = (ConvertTo-SecureString $token.Text -AsPlainText -Force | ConvertFrom-SecureString)
      publicKeyPem = $pem
      allowPrivateHttp = [bool]$http.Checked
    }
    $json = ConvertTo-Json -InputObject $data -Compress
    [IO.File]::WriteAllText((Join-Path $root 'commercial-config.json'), $json, (New-Object System.Text.UTF8Encoding($false)))
    $license.Clear(); $token.Clear()
    $form.DialogResult = [System.Windows.Forms.DialogResult]::OK
    $form.Close()
  } catch {
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Setup', 'OK', 'Warning') | Out-Null
  }
})
if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 1 }
exit 0
