param(
  [string]$SourceTitle = 'Walkthrough Lens Desktop Test Window',
  [string]$PhaseFile
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FixtureWindow {
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr window);
}
'@

$form = New-Object System.Windows.Forms.Form
$form.Text = $SourceTitle
$form.Width = 800
$form.Height = 500
$form.StartPosition = 'CenterScreen'
$form.ShowInTaskbar = $true
$firstColor = [System.Drawing.Color]::FromArgb(219, 45, 45)
$secondColor = [System.Drawing.Color]::FromArgb(24, 92, 217)
$form.BackColor = $firstColor

$label = New-Object System.Windows.Forms.Label
$label.Dock = 'Fill'
$label.Text = 'Desktop walkthrough capture'
$label.TextAlign = 'MiddleCenter'
$label.Font = New-Object System.Drawing.Font('Segoe UI', 28)
$label.BackColor = [System.Drawing.Color]::Transparent
$label.ForeColor = [System.Drawing.Color]::White
$form.Controls.Add($label)

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 150
$script:frameCount = 0
$script:bluePainted = $false
$timer.Add_Tick({
  $script:frameCount += 1
  # Change a label away from the sampled background pixel to produce continuous native frames.
  $label.Text = "Desktop walkthrough capture $script:frameCount"
  if ($PhaseFile -and !$script:bluePainted -and [System.IO.File]::Exists($PhaseFile)) {
    $form.BackColor = $secondColor
    $form.Refresh()
    $script:bluePainted = $true
    [Console]::WriteLine('PAINTED blue')
  } elseif (!$PhaseFile -and $script:frameCount % 8 -eq 0) {
    if ($form.BackColor -eq $firstColor) {
      $form.BackColor = $secondColor
    } else {
      $form.BackColor = $firstColor
    }
  }
})
$timer.Start()
$form.Add_Shown({
  [void][FixtureWindow]::ShowWindow($form.Handle, 5)
  $visible = [FixtureWindow]::IsWindowVisible($form.Handle)
  [Console]::WriteLine("READY nativeVisible=$visible")
})
[System.Windows.Forms.Application]::Run($form)
