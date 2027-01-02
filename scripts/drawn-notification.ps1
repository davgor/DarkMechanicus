# Waits until Windows has drawn a notification, for scripts/capture-private-details.mjs. It reads the desktop through UI
# Automation and changes nothing. It writes {"ready":true} once it watches, then one JSON answer:
#   drawn       the notification's texts are on screen, in a window of another process than the app's
#   window      that window (name, class, process), with the title's place on the screen
#   conditions  what decides whether Windows draws one: the quiet hours (do not disturb) profiles, the notification
#               switches, this app's AppUserModelIDs registered with Windows, and the shortcuts that carry one: in the
#               Start menu, where Windows looks, and in -IsolatedPrograms, the one of the app's isolated profile
# The whole screen is saved to -Out either way: once the notification stands still, or when the time is up.
param(
  [Parameter(Mandatory)][int]$AppPid, [Parameter(Mandatory)][string]$Title, [Parameter(Mandatory)][string]$Body,
  [Parameter(Mandatory)][string]$Out, [Parameter(Mandatory)][string]$IsolatedPrograms, [int]$Seconds = 30
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
// Undocumented, as published by Rafael Rivera: the interface Windows' own notification settings use. Only read here.
[ComImport, Guid("6bff4732-81ec-4ffb-ae67-b6c1bc29631f"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IQuietHoursSettings {
  [return: MarshalAs(UnmanagedType.LPWStr)] string GetUserSelectedProfile();
  void PutUserSelectedProfile([MarshalAs(UnmanagedType.LPWStr)] string id);
  void GetProfile(); void GetAllProfileData(); void GetDisplayNameForProfile(); void GetQuietMomentsManager(); void GetOffProfileId();
  [return: MarshalAs(UnmanagedType.LPWStr)] string GetActiveQuietMomentProfile();
  void PutActiveQuietMomentProfile([MarshalAs(UnmanagedType.LPWStr)] string id);
  [return: MarshalAs(UnmanagedType.LPWStr)] string GetActiveProfile();
}
public static class QuietHours {
  public static string[] Read() {
    var settings = (IQuietHoursSettings)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("f53321fa-34f8-4b7f-b9a3-361877cb94cf")));
    return new[] { Try(settings.GetUserSelectedProfile), Try(settings.GetActiveProfile), Try(settings.GetActiveQuietMomentProfile) };
  }
  static string Try(Func<string> read) { try { return read(); } catch (Exception error) { return "error: " + error.Message; } }
}
'@

function Read-Conditions {
  $quiet = try { $selected, $active, $moment = [QuietHours]::Read(); @{ selected = $selected; active = $active; automatic = $moment } } catch { @{ error = "$_" } }
  $push = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\PushNotifications'
  $settings = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings'
  $switches = @{
    toastEnabled = (Get-ItemProperty $push -ErrorAction SilentlyContinue).ToastEnabled
    toastsGlobally = (Get-ItemProperty $settings -ErrorAction SilentlyContinue).NOC_GLOBAL_SETTING_TOASTS_ENABLED
    apps = @(Get-ChildItem $settings -ErrorAction SilentlyContinue | Where-Object PSChildName -like '*darkmechanicus*' |
      ForEach-Object { @{ id = $_.PSChildName; enabled = $_.GetValue('Enabled'); showBanner = $_.GetValue('ShowBanner') } })
  }
  $registered = @(Get-ChildItem 'HKCU:\Software\Classes\AppUserModelId' -ErrorAction SilentlyContinue | Where-Object PSChildName -like '*darkmechanicus*' | ForEach-Object PSChildName)
  @{
    quietHours = $quiet; switches = $switches; registered = $registered
    startMenuShortcuts = @(Get-Shortcuts ([Environment]::GetFolderPath('Programs'))); isolatedShortcuts = @(Get-Shortcuts $IsolatedPrograms)
  }
}

function Get-Shortcuts([string]$folder) {
  $shell = New-Object -ComObject Shell.Application
  Get-ChildItem $folder -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
    $id = $shell.Namespace($_.DirectoryName).ParseName($_.Name).ExtendedProperty('System.AppUserModel.ID')
    if ($id -like '*darkmechanicus*') { @{ name = $_.Name; appUserModelId = $id } }
  }
}

$automation = [Windows.Automation.AutomationElement]
function Find-Text($window, [string]$text) {
  $window.FindFirst([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.PropertyCondition]::new($automation::NameProperty, $text))
}

# The notification when both its texts are visible, or nothing.
function Find-Notification {
  foreach ($window in $automation::RootElement.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)) {
    try {
      if ($window.Current.ProcessId -eq $AppPid) { continue }
      $shownTitle = Find-Text $window $Title
      $shownBody = if ($shownTitle) { Find-Text $window $Body }
      if (-not $shownBody -or $shownTitle.Current.IsOffscreen -or $shownBody.Current.IsOffscreen) { continue }
      $at = $shownTitle.Current.BoundingRectangle
      if ($at.IsEmpty) { continue }
      return @{
        name = $window.Current.Name; class = $window.Current.ClassName; process = (Get-Process -Id $window.Current.ProcessId).ProcessName
        title = @{ x = [int]$at.X; y = [int]$at.Y; width = [int]$at.Width; height = [int]$at.Height }
      }
    } catch [Windows.Automation.ElementNotAvailableException] { continue }
  }
}

function Save-Screen {
  $bounds = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $image = New-Object Drawing.Bitmap $bounds.Width, $bounds.Height
  [Drawing.Graphics]::FromImage($image).CopyFromScreen($bounds.Location, [Drawing.Point]::Empty, $bounds.Size)
  $image.Save($Out)
}

$null = Find-Notification
'{"ready":true}'
$until = (Get-Date).AddSeconds($Seconds)
$last = $null
$drawn = $false
while (-not $drawn -and (Get-Date) -lt $until) {
  Start-Sleep -Milliseconds 200
  $found = Find-Notification
  # It slides in: two readings at the same place mean it stands still.
  if ($found -and $last -and $found.title.x -eq $last.title.x -and $found.title.y -eq $last.title.y) {
    Save-Screen
    # Still there after the capture, so the capture holds it.
    $drawn = [bool](Find-Notification)
  }
  $last = $found
}
if (-not $drawn) { Save-Screen }
@{ drawn = $drawn; window = $last; conditions = Read-Conditions } | ConvertTo-Json -Depth 6 -Compress
