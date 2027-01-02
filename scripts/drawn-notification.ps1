# Waits until Windows has drawn a notification, for scripts/capture-private-details.mjs. It reads the desktop through UI
# Automation and changes nothing. It writes {"ready":true} once it watches, then one JSON answer:
#   drawn         the notification's texts are on screen, in a window of another process than the app's
#   screen        the last screen saved into -Screens, which shows the notification when drawn
#   notification  the window that holds it (process, class, name) and the title's place on the screen
#   newWindows    the windows that appeared while it watched
#   conditions    what decides whether Windows draws one: the quiet hours (do not disturb) profiles, the notification
#               switches, this app's AppUserModelIDs registered with Windows, and the shortcuts that carry one: in the
#               Start menu, where Windows looks, and in -IsolatedPrograms, the one of the app's isolated profile;
#               how many of its notifications the notification center holds; and the shell's notification state
#               (QUERY_USER_NOTIFICATION_STATE: 5 accepts notifications, 6 is the quiet hour after a first sign-in)
param(
  [Parameter(Mandatory)][int]$AppPid, [Parameter(Mandatory)][string]$Title, [Parameter(Mandatory)][string]$Body,
  [Parameter(Mandatory)][string]$Screens, [Parameter(Mandatory)][string]$IsolatedPrograms, [int]$Seconds = 20
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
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
public static class ShellWindows {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string type, string name);
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
  public static IntPtr[] All() {
    var found = new List<IntPtr>();
    for (var at = IntPtr.Zero; (at = FindWindowEx(IntPtr.Zero, at, "Windows.UI.Core.CoreWindow", null)) != IntPtr.Zero;) found.Add(at);
    return found.ToArray();
  }
  public static int NotificationState() { int state; SHQueryUserNotificationState(out state); return state; }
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
  $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
  $held = try { @($registered | ForEach-Object { [Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory($_).Count }) } catch { "$_" }
  @{
    notificationCenter = $held; shellState = [ShellWindows]::NotificationState(); quietHours = $quiet; switches = $switches; registered = $registered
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

# The desktop's windows but the app's. The shell's own (CoreWindow) are asked for by class too: not every list has them.
function Get-DesktopWindows {
  $automation::RootElement.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)
  foreach ($handle in [ShellWindows]::All()) { try { $automation::FromHandle($handle) } catch { continue } }
}

$processes = @{}
function Get-Label($window) {
  $id = $window.Current.ProcessId
  if (-not $processes[$id]) { $processes[$id] = (Get-Process -Id $id).ProcessName }
  '{0} | {1} | {2}' -f $processes[$id], $window.Current.ClassName, $window.Current.Name
}

# The notification when both its texts are visible, or nothing. Notes every window it meets in $met.
$met = [Collections.Generic.List[string]]::new()
function Find-Notification {
  foreach ($window in Get-DesktopWindows) {
    try {
      if ($window.Current.ProcessId -eq $AppPid) { continue }
      $label = Get-Label $window
      if (-not $met.Contains($label)) { $met.Add($label) }
      $shownTitle = Find-Text $window $Title
      $shownBody = if ($shownTitle) { Find-Text $window $Body }
      if (-not $shownBody -or $shownTitle.Current.IsOffscreen -or $shownBody.Current.IsOffscreen) { continue }
      $at = $shownTitle.Current.BoundingRectangle
      if (-not $at.IsEmpty) { return @{ window = $label; x = [int]$at.X; y = [int]$at.Y; width = [int]$at.Width; height = [int]$at.Height } }
    } catch { continue } # A window that closed meanwhile.
  }
}

function Save-Screen([string]$file) {
  $bounds = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $image = New-Object Drawing.Bitmap $bounds.Width, $bounds.Height
  $graphics = [Drawing.Graphics]::FromImage($image)
  $graphics.CopyFromScreen($bounds.Location, [Drawing.Point]::Empty, $bounds.Size)
  $image.Save($file)
  $graphics.Dispose(); $image.Dispose()
}

$null = Find-Notification
$before = $met.Count
'{"ready":true}'
$until = (Get-Date).AddSeconds($Seconds)
$sightings = 0
$drawn = $false
$last = $null
for ($index = 0; -not $drawn -and (Get-Date) -lt $until; $index++) {
  $screen = '{0:00}.png' -f $index
  Save-Screen (Join-Path $Screens $screen)
  $found = Find-Notification
  if ($found) { $sightings++ }
  # It slides in. At the same place before and after the capture, it stands still in it.
  $drawn = [bool]($found -and $last -and $found.x -eq $last.x -and $found.y -eq $last.y)
  $last = $found
}
@{
  drawn = $drawn; screen = $screen; screens = $index; sightings = $sightings; notification = $last
  newWindows = @($met | Select-Object -Skip $before); conditions = Read-Conditions
} | ConvertTo-Json -Depth 6 -Compress
