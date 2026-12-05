# The fake OMP computer-use persona's desktop input (`fakeAgentCli.mjs`, the `[computer]` turn). It drives one window,
# the desktop fixture (`scripts/desktop-fixture.electron.cjs`) titled -Title, and only while that window is in front:
# before every action a GetForegroundWindow check must name the fixture, else nothing more is sent. The actions are a
# SendInput left click on the fixture's "Probe button" (found through UI Automation; the click focuses its input),
# the text -Text as Unicode key events, and an injected Escape. Prints one JSON line:
# {"foreground":"fixture"|"other","sent":[...],"detail":...}. The foreground window's own title is never printed.
param([Parameter(Mandatory = $true)][string]$Title, [string]$Text = 'hello')
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class FakeComputerDrive {
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  public static string Title(IntPtr hWnd) { StringBuilder text = new StringBuilder(512); GetWindowText(hWnd, text, text.Capacity); return text.ToString(); }
  static uint Send(INPUT[] inputs) { return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))); }
  public static uint Click(int x, int y) {
    SetCursorPos(x, y);
    INPUT[] inputs = new INPUT[2];
    inputs[0].type = 0; inputs[0].u.mi.dwFlags = 0x0002;
    inputs[1].type = 0; inputs[1].u.mi.dwFlags = 0x0004;
    return Send(inputs);
  }
  public static uint Type(string text) {
    INPUT[] inputs = new INPUT[text.Length * 2];
    for (int i = 0; i < text.Length; i++) {
      inputs[2 * i].type = 1; inputs[2 * i].u.ki.wScan = text[i]; inputs[2 * i].u.ki.dwFlags = 0x0004;
      inputs[2 * i + 1].type = 1; inputs[2 * i + 1].u.ki.wScan = text[i]; inputs[2 * i + 1].u.ki.dwFlags = 0x0004 | 0x0002;
    }
    return Send(inputs);
  }
  public static uint Key(ushort vk) {
    INPUT[] inputs = new INPUT[2];
    inputs[0].type = 1; inputs[0].u.ki.wVk = vk;
    inputs[1].type = 1; inputs[1].u.ki.wVk = vk; inputs[1].u.ki.dwFlags = 0x0002;
    return Send(inputs);
  }
}
'@
[void][FakeComputerDrive]::SetProcessDPIAware()
$script:sent = @()
function Report([string]$foreground, $detail) {
  @{ foreground = $foreground; sent = @($script:sent); detail = $detail } | ConvertTo-Json -Compress
  exit 0
}
# The foreground check: the window in front must be the fixture, by its exact title.
function Require-Fixture([string]$step) {
  if ([FakeComputerDrive]::Title([FakeComputerDrive]::GetForegroundWindow()) -cne $Title) { Report 'other' "before $step" }
}

Require-Fixture 'click'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$window = [System.Windows.Automation.AutomationElement]::FromHandle([FakeComputerDrive]::GetForegroundWindow())
$byName = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Probe button')
$button = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $byName)
if ($null -eq $button) { Report 'fixture' 'the fixture shows no Probe button' }
$box = $button.Current.BoundingRectangle
Require-Fixture 'click'
[void][FakeComputerDrive]::Click([int]($box.X + $box.Width / 2), [int]($box.Y + $box.Height / 2))
$script:sent += 'click'
Start-Sleep -Milliseconds 300
Require-Fixture 'text'
[void][FakeComputerDrive]::Type($Text)
$script:sent += "text $Text"
Start-Sleep -Milliseconds 200
Require-Fixture 'Escape'
[void][FakeComputerDrive]::Key(0x1B)
$script:sent += 'Escape'
Report 'fixture' $null
