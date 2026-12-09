// DM-1247 throwaway K2 prototype: a Dark Mechanicus-owned desktop helper for Antigravity chats, built the way
// windowsAgentJob.ts builds its supervisor (Windows' own .NET Framework 4 csc.exe, loaded from memory by a PowerShell
// host that reads the assembly as a 'DMA1' stdin frame). It speaks JSON lines on stdin/stdout, one command per line:
//   {"cmd":"screenshot","path":P}          whole virtual screen (every monitor), physical pixels, saved as PNG
//   {"cmd":"uia","hwnd":H,"names":[..]}    UI Automation ControlView walk of one window; bounds of the named elements
//   {"cmd":"invoke","hwnd":H,"name":N}     UIA InvokePattern on the named element (no input, no foreground)
//   {"cmd":"focus","hwnd":H,"name":N}      UIA SetFocus on the named element (may bring its window to the front)
//   {"cmd":"click","hwnd":H,"x":X,"y":Y}   SendInput left click at a physical screen point inside H, H in front
//   {"cmd":"type","hwnd":H,"text":T}       SendInput KEYEVENTF_UNICODE text, H in front
//   {"cmd":"key","hwnd":H,"vk":V}          SendInput one key down+up, H in front
//   {"cmd":"loop","tag":T,"intervalMs":I}  K5 stand-in: VK 0xE8 (unassigned) down+up tagged for the esc-hook helper
//                                          pid T (kind 3), which swallows it, every I ms until the process dies
//   {"cmd":"quit"}
// Every input command refuses unless H is the foreground window and (for click) the point lies inside H's rect.
// Its own keys carry dwExtraInfo 0x4448 << 48 ("DH"), which the esc hook does not treat as its own, so they pass to the
// app and the hook still reports their LLKHF_INJECTED flag. Imported by no product code.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class DmDesktopHelper {
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  delegate bool MonitorEnumProc(IntPtr monitor, IntPtr hdc, ref RECT rect, IntPtr data);

  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc fn, IntPtr data);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1, KEYEVENTF_KEYUP = 0x2, KEYEVENTF_UNICODE = 0x4;
  const uint MOUSEEVENTF_LEFTDOWN = 0x2, MOUSEEVENTF_LEFTUP = 0x4;
  static readonly IntPtr OwnTag = (IntPtr)(0x4448L << 48);
  static readonly object WriteLock = new object();

  public static long NowNs() { return (long)(Stopwatch.GetTimestamp() * (1e9 / Stopwatch.Frequency)); }

  static string Esc(string s) {
    StringBuilder b = new StringBuilder();
    foreach (char c in s ?? "") {
      if (c == '"' || c == '\\') b.Append('\\').Append(c);
      else if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.ToString();
  }

  static void Emit(string json) { lock (WriteLock) { Console.Out.Write(json + "\n"); Console.Out.Flush(); } }

  // A deliberately tiny reader for the flat command objects above: string, integer and string-array values only.
  static Dictionary<string, object> Parse(string line) {
    Dictionary<string, object> map = new Dictionary<string, object>();
    int i = 0;
    Func<string> str = () => {
      StringBuilder b = new StringBuilder(); i++;
      while (line[i] != '"') { if (line[i] == '\\') { i++; char e = line[i]; b.Append(e == 'n' ? '\n' : e == 't' ? '\t' : e); } else b.Append(line[i]); i++; }
      i++; return b.ToString();
    };
    Action ws = () => { while (i < line.Length && char.IsWhiteSpace(line[i])) i++; };
    ws(); i++;
    while (true) {
      ws(); if (line[i] == '}') break;
      string key = str(); ws(); i++; ws();
      object value;
      if (line[i] == '"') value = str();
      else if (line[i] == '[') {
        List<string> items = new List<string>(); i++;
        while (true) { ws(); if (line[i] == ']') { i++; break; } items.Add(str()); ws(); if (line[i] == ',') i++; }
        value = items;
      } else { int start = i; while (i < line.Length && (char.IsDigit(line[i]) || line[i] == '-')) i++; value = long.Parse(line.Substring(start, i - start)); }
      map[key] = value; ws(); if (line[i] == ',') i++;
    }
    return map;
  }

  static IntPtr Hwnd(Dictionary<string, object> c) { return (IntPtr)(long)c["hwnd"]; }

  static string Foreground(IntPtr target) {
    IntPtr fg = GetForegroundWindow();
    return GetAncestor(fg, 2) == target || fg == target ? null : "not-foreground:" + fg.ToInt64();
  }

  static uint Send(INPUT[] inputs) { return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))); }

  static INPUT Key(ushort vk, ushort scan, uint flags, IntPtr extra) {
    INPUT input = new INPUT(); input.type = INPUT_KEYBOARD;
    input.u.ki.wVk = vk; input.u.ki.wScan = scan; input.u.ki.dwFlags = flags; input.u.ki.dwExtraInfo = extra;
    return input;
  }

  static string Screenshot(Dictionary<string, object> c) {
    int x = GetSystemMetrics(76), y = GetSystemMetrics(77), w = GetSystemMetrics(78), h = GetSystemMetrics(79);
    List<string> monitors = new List<string>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr m, IntPtr hdc, ref RECT r, IntPtr d) => {
      monitors.Add("{\"x\":" + r.L + ",\"y\":" + r.T + ",\"width\":" + (r.R - r.L) + ",\"height\":" + (r.B - r.T) + "}"); return true;
    }, IntPtr.Zero);
    Stopwatch watch = Stopwatch.StartNew();
    using (Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
      using (Graphics g = Graphics.FromImage(bmp)) g.CopyFromScreen(x, y, 0, 0, new Size(w, h));
      double captureMs = watch.Elapsed.TotalMilliseconds;
      bmp.Save((string)c["path"], ImageFormat.Png);
      return "\"x\":" + x + ",\"y\":" + y + ",\"width\":" + w + ",\"height\":" + h + ",\"monitors\":[" + string.Join(",", monitors) + "],\"captureMs\":" + captureMs.ToString("0.0");
    }
  }

  static AutomationElement Find(IntPtr hwnd, string name) {
    AutomationElement root = AutomationElement.FromHandle(hwnd);
    return root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.NameProperty, name));
  }

  static string Uia(Dictionary<string, object> c) {
    List<string> names = c.ContainsKey("names") ? (List<string>)c["names"] : new List<string>();
    AutomationElement root = AutomationElement.FromHandle(Hwnd(c));
    TreeWalker walker = TreeWalker.ControlViewWalker;
    Stack<AutomationElement> stack = new Stack<AutomationElement>();
    stack.Push(root);
    int count = 0;
    List<string> found = new List<string>();
    while (stack.Count > 0 && count < 2000) {
      AutomationElement node = stack.Pop(); count++;
      string name = node.Current.Name;
      if (names.Contains(name)) {
        System.Windows.Rect r = node.Current.BoundingRectangle;
        found.Add("{\"name\":\"" + Esc(name) + "\",\"type\":\"" + Esc(node.Current.ControlType.ProgrammaticName) + "\",\"x\":" + (int)r.X + ",\"y\":" + (int)r.Y + ",\"width\":" + (int)r.Width + ",\"height\":" + (int)r.Height + "}");
      }
      for (AutomationElement child = walker.GetFirstChild(node); child != null; child = walker.GetNextSibling(child)) stack.Push(child);
    }
    return "\"nodes\":" + count + ",\"found\":[" + string.Join(",", found) + "]";
  }

  static string Invoke(Dictionary<string, object> c) {
    AutomationElement el = Find(Hwnd(c), (string)c["name"]);
    if (el == null) return null;
    ((InvokePattern)el.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
    return "\"invoked\":true";
  }

  static string Focus(Dictionary<string, object> c) {
    AutomationElement el = Find(Hwnd(c), (string)c["name"]);
    if (el == null) return null;
    el.SetFocus();
    return "\"foreground\":" + (Foreground(Hwnd(c)) == null ? "true" : "false");
  }

  static string Click(Dictionary<string, object> c) {
    int x = (int)(long)c["x"], y = (int)(long)c["y"];
    RECT r; GetWindowRect(Hwnd(c), out r);
    if (x < r.L || y < r.T || x >= r.R || y >= r.B) throw new InvalidOperationException("point-outside-window");
    SetCursorPos(x, y);
    INPUT down = new INPUT(); down.type = INPUT_MOUSE; down.u.mi.dwFlags = MOUSEEVENTF_LEFTDOWN; down.u.mi.dwExtraInfo = OwnTag;
    INPUT up = new INPUT(); up.type = INPUT_MOUSE; up.u.mi.dwFlags = MOUSEEVENTF_LEFTUP; up.u.mi.dwExtraInfo = OwnTag;
    return "\"sent\":" + Send(new INPUT[] { down, up });
  }

  static string TypeText(Dictionary<string, object> c) {
    List<INPUT> inputs = new List<INPUT>();
    foreach (char ch in (string)c["text"]) {
      inputs.Add(Key(0, ch, KEYEVENTF_UNICODE, OwnTag));
      inputs.Add(Key(0, ch, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, OwnTag));
    }
    return "\"sent\":" + Send(inputs.ToArray());
  }

  static string PressKey(Dictionary<string, object> c) {
    ushort vk = (ushort)(long)c["vk"];
    return "\"sent\":" + Send(new INPUT[] { Key(vk, 0, 0, OwnTag), Key(vk, 0, KEYEVENTF_KEYUP, OwnTag) }) + ",\"qpcNs\":" + NowNs();
  }

  static string Loop(Dictionary<string, object> c) {
    long tag = (long)c["tag"]; int interval = (int)(long)c["intervalMs"];
    IntPtr extra = (IntPtr)((0x444DL << 48) | (3L << 32) | (uint)tag);
    Thread t = new Thread(() => { while (true) { Send(new INPUT[] { Key(0xE8, 0, 0, extra), Key(0xE8, 0, KEYEVENTF_KEYUP, extra) }); Thread.Sleep(interval); } });
    t.IsBackground = true; t.Start();
    return "\"looping\":true,\"pid\":" + Process.GetCurrentProcess().Id;
  }

  static string Dispatch(string cmd, Dictionary<string, object> c) {
    switch (cmd) {
      case "screenshot": return Screenshot(c);
      case "uia": return Uia(c);
      case "invoke": return Invoke(c);
      case "focus": return Focus(c);
      case "loop": return Loop(c);
    }
    string refused = Foreground(Hwnd(c));
    if (refused != null) throw new InvalidOperationException(refused);
    switch (cmd) {
      case "click": return Click(c);
      case "type": return TypeText(c);
      case "key": return PressKey(c);
    }
    throw new InvalidOperationException("unknown-command");
  }

  public static int Run() {
    if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware();
    Emit("{\"ready\":true,\"pid\":" + Process.GetCurrentProcess().Id + ",\"qpcNs\":" + NowNs() + "}");
    StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
    string line;
    while ((line = input.ReadLine()) != null) {
      if (line.Trim().Length == 0) continue;
      string cmd = "?";
      Stopwatch watch = Stopwatch.StartNew();
      try {
        Dictionary<string, object> c = Parse(line);
        cmd = (string)c["cmd"];
        if (cmd == "quit") break;
        string body = Dispatch(cmd, c);
        double ms = watch.Elapsed.TotalMilliseconds;
        Emit(body == null
          ? "{\"cmd\":\"" + cmd + "\",\"ok\":false,\"error\":\"element-not-found\",\"ms\":" + ms.ToString("0.0") + "}"
          : "{\"cmd\":\"" + cmd + "\",\"ok\":true," + body + ",\"ms\":" + ms.ToString("0.0") + "}");
      } catch (Exception e) {
        Emit("{\"cmd\":\"" + cmd + "\",\"ok\":false,\"error\":\"" + Esc(e.GetType().Name + ": " + e.Message) + "\",\"ms\":" + watch.Elapsed.TotalMilliseconds.ToString("0.0") + "}");
      }
    }
    return 0;
  }
}
