// The desktop helper of an Antigravity chat's desktop control (docs/reports/antigravity-desktop-backend.md, K2).
// scripts/desktopHelperAssembly.mjs compiles it once at build time; desktopHelper.ts starts it from memory in a
// PowerShell host and is its only client. Main decides who may act (desktopActions.ts): this process decides nothing.
//
// One JSON object per line, UTF-8 both ways. It first writes {"ready":true}; then each request {"id":N,"cmd":C,...}
// gets one reply {"id":N,"ok":true,"data":{...}} or {"id":N,"ok":false,"code":"no_window"|"desktop_blocked"|"computer_failed"}:
//   screenshot {area:"window"|"desktop",maxEdge,maxBytes}  the foreground window's visible frame or every monitor, as PNG
//   tree       {maxElements,maxMs}                         the foreground window's UI Automation elements
//   click      {x,y,button,count}   scroll {x,y,dx,dy}   drag {x,y,toX,toY}
//   type       {text}               key {codes:[vk,...]}   held down in order, released in reverse
//   release    {button:"left"|"right"}                     a button that a terminated helper left pressed
// A drag writes {"held":"left"|"right"} before it presses the button and {"held":null} once it has released it, so main
// knows what a helper it terminated left pressed.
// Every coordinate is a physical pixel of the virtual screen: the process is per-monitor DPI aware. A screenshot leaves
// in its reply, never through a file. Its input carries dwExtraInfo 0x4448 << 48 ("DH"), which the Escape hook does not
// take for its own, so the hook sees an injected key and lets it pass.
//
// Main stops it with TerminateProcess. Long input goes out in short pieces, so nothing much is left queued at that
// moment, and the end of stdin (main is gone) ends the process at once, even in the middle of an action.
using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

public static class DmDesktopHelper {
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }

  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out RECT value, int size);

  const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
  const uint KEYEVENTF_EXTENDEDKEY = 0x1, KEYEVENTF_KEYUP = 0x2, KEYEVENTF_UNICODE = 0x4;
  const uint MOUSEEVENTF_LEFTDOWN = 0x2, MOUSEEVENTF_RIGHTDOWN = 0x8, MOUSEEVENTF_MIDDLEDOWN = 0x20, MOUSEEVENTF_WHEEL = 0x800, MOUSEEVENTF_HWHEEL = 0x1000;
  const int SM_SWAPBUTTON = 23, SM_XVIRTUALSCREEN = 76, SM_YVIRTUALSCREEN = 77, SM_CXVIRTUALSCREEN = 78, SM_CYVIRTUALSCREEN = 79;
  const int DWMWA_EXTENDED_FRAME_BOUNDS = 9, WHEEL_DELTA = 120;
  const int VK_LBUTTON = 0x01, VK_RBUTTON = 0x02;
  const ushort VK_TAB = 0x09, VK_RETURN = 0x0D;
  const int TYPE_CHUNK = 20, DRAG_STEPS = 12;
  static readonly IntPtr PerMonitorV2 = (IntPtr)(-4);
  static readonly IntPtr OwnTag = (IntPtr)(0x4448L << 48);
  static StreamWriter output;

  sealed class Refusal : Exception {
    public readonly string Code;
    public Refusal(string code) : base(code) { Code = code; }
  }

  static int Int(Dictionary<string, object> c, string key) { return Convert.ToInt32(c[key]); }

  // ---- The foreground window ----

  /// Title and process of a window, or null when none is in front.
  static Dictionary<string, object> Describe(IntPtr window) {
    if (window == IntPtr.Zero) return null;
    StringBuilder title = new StringBuilder(201);
    GetWindowText(window, title, title.Capacity);
    uint pid;
    GetWindowThreadProcessId(window, out pid);
    string process = "";
    try { using (Process owner = Process.GetProcessById((int)pid)) process = owner.ProcessName; } catch (Exception) { }
    return new Dictionary<string, object> { { "title", title.ToString() }, { "process", process } };
  }

  static Dictionary<string, object> InFront(IntPtr window) {
    return new Dictionary<string, object> { { "window", Describe(window) } };
  }

  /// A click may bring another window to the front, a moment after the input is sent.
  static Dictionary<string, object> AfterMouse() {
    Thread.Sleep(50);
    return InFront(GetForegroundWindow());
  }

  // ---- Seeing ----

  static Rectangle VirtualScreen() {
    return new Rectangle(GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN), GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN));
  }

  /// The visible frame, without the invisible resize border GetWindowRect includes; clipped to the screen.
  static Rectangle VisibleFrame(IntPtr window) {
    RECT r;
    if (window == IntPtr.Zero || DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT))) != 0) return Rectangle.Empty;
    return Rectangle.Intersect(VirtualScreen(), Rectangle.FromLTRB(r.L, r.T, r.R, r.B));
  }

  static byte[] Png(Bitmap full, int width, int height) {
    using (MemoryStream bytes = new MemoryStream()) {
      if (width == full.Width && height == full.Height) full.Save(bytes, ImageFormat.Png);
      else using (Bitmap scaled = new Bitmap(width, height, PixelFormat.Format24bppRgb)) {
        using (Graphics g = Graphics.FromImage(scaled)) {
          g.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g.PixelOffsetMode = PixelOffsetMode.HighQuality;
          g.DrawImage(full, new Rectangle(0, 0, width, height));
        }
        scaled.Save(bytes, ImageFormat.Png);
      }
      return bytes.ToArray();
    }
  }

  static Dictionary<string, object> Screenshot(Dictionary<string, object> c) {
    IntPtr front = GetForegroundWindow();
    Rectangle area = (string)c["area"] == "desktop" ? VirtualScreen() : VisibleFrame(front);
    if (area.Width <= 0 || area.Height <= 0) throw new Refusal("no_window");
    int maxBytes = Int(c, "maxBytes");
    double scale = Math.Min(1.0, Int(c, "maxEdge") / (double)Math.Max(area.Width, area.Height));
    using (Bitmap full = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb)) {
      using (Graphics g = Graphics.FromImage(full)) g.CopyFromScreen(area.X, area.Y, 0, 0, area.Size);
      while (true) {
        int width = Math.Max(1, (int)Math.Round(area.Width * scale)), height = Math.Max(1, (int)Math.Round(area.Height * scale));
        byte[] png = Png(full, width, height);
        // A frame that compresses badly (a photo on a large monitor) shrinks until it fits what a chat image may hold.
        if (png.Length > maxBytes) { scale *= 0.75; continue; }
        Dictionary<string, object> data = InFront(front);
        data["png"] = Convert.ToBase64String(png);
        data["width"] = width;
        data["height"] = height;
        data["screen"] = Box(area.X, area.Y, area.Width, area.Height);
        return data;
      }
    }
  }

  static Dictionary<string, object> Box(int x, int y, int width, int height) {
    return new Dictionary<string, object> { { "x", x }, { "y", y }, { "width", width }, { "height", height } };
  }

  /// A nameless container says nothing a model can use; a nameless text box does.
  static bool Worth(string name, ControlType type) {
    return name.Length > 0 || !(type == ControlType.Pane || type == ControlType.Group || type == ControlType.Custom || type == ControlType.Window);
  }

  static Dictionary<string, object> Tree(Dictionary<string, object> c) {
    IntPtr front = GetForegroundWindow();
    if (front == IntPtr.Zero) throw new Refusal("no_window");
    int maxElements = Int(c, "maxElements"), maxMs = Int(c, "maxMs");
    Stopwatch watch = Stopwatch.StartNew();
    List<object> elements = new List<object>();
    bool truncated = false;
    CacheRequest cache = new CacheRequest();
    cache.Add(AutomationElement.NameProperty);
    cache.Add(AutomationElement.ControlTypeProperty);
    cache.Add(AutomationElement.BoundingRectangleProperty);
    cache.Add(AutomationElement.IsOffscreenProperty);
    using (cache.Activate()) {
      Queue<AutomationElement> queue = new Queue<AutomationElement>();
      queue.Enqueue(AutomationElement.FromHandle(front));
      while (queue.Count > 0) {
        if (elements.Count >= maxElements || watch.ElapsedMilliseconds >= maxMs) { truncated = true; break; }
        AutomationElement node = queue.Dequeue();
        try {
          AutomationElement.AutomationElementInformation info = node.Cached;
          System.Windows.Rect r = info.BoundingRectangle;
          string name = info.Name ?? "";
          if (!info.IsOffscreen && !r.IsEmpty && r.Width >= 1 && r.Height >= 1 && Worth(name, info.ControlType)) {
            Dictionary<string, object> element = Box((int)r.X, (int)r.Y, (int)r.Width, (int)r.Height);
            element["name"] = name.Length > 120 ? name.Substring(0, 120) : name;
            element["type"] = info.ControlType.ProgrammaticName.Replace("ControlType.", "");
            elements.Add(element);
          }
          foreach (AutomationElement child in node.FindAll(TreeScope.Children, Automation.ControlViewCondition)) queue.Enqueue(child);
        } catch (ElementNotAvailableException) { /* It closed while the tree was read. */ }
      }
    }
    Dictionary<string, object> data = InFront(front);
    data["elements"] = elements;
    data["truncated"] = truncated;
    return data;
  }

  // ---- Acting ----

  static void Send(List<INPUT> inputs) {
    if (SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(INPUT))) != inputs.Count) throw new Refusal("desktop_blocked");
  }

  static void MoveTo(int x, int y) {
    if (!SetCursorPos(x, y)) throw new Refusal("desktop_blocked");
  }

  static INPUT Mouse(uint flags, int data) {
    INPUT input = new INPUT();
    input.type = INPUT_MOUSE;
    input.u.mi.dwFlags = flags;
    input.u.mi.mouseData = unchecked((uint)data);
    input.u.mi.dwExtraInfo = OwnTag;
    return input;
  }

  /// The down flag of a button as the person has set it up: SendInput takes physical buttons, which Windows may swap.
  static uint Down(string button) {
    if (button == "middle") return MOUSEEVENTF_MIDDLEDOWN;
    return (button == "right") != (GetSystemMetrics(SM_SWAPBUTTON) != 0) ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN;
  }

  /// Every button's up flag is its down flag shifted by one.
  static INPUT Release(uint down) { return Mouse(down << 1, 0); }

  static Dictionary<string, object> Click(Dictionary<string, object> c) {
    uint down = Down((string)c["button"]);
    List<INPUT> inputs = new List<INPUT>();
    for (int i = Int(c, "count"); i > 0; i--) { inputs.Add(Mouse(down, 0)); inputs.Add(Release(down)); }
    MoveTo(Int(c, "x"), Int(c, "y"));
    Send(inputs);
    return AfterMouse();
  }

  static Dictionary<string, object> Scroll(Dictionary<string, object> c) {
    int dx = Int(c, "dx"), dy = Int(c, "dy");
    List<INPUT> inputs = new List<INPUT>();
    if (dy != 0) inputs.Add(Mouse(MOUSEEVENTF_WHEEL, -dy * WHEEL_DELTA)); // A positive wheel turn scrolls up.
    if (dx != 0) inputs.Add(Mouse(MOUSEEVENTF_HWHEEL, dx * WHEEL_DELTA));
    MoveTo(Int(c, "x"), Int(c, "y"));
    Send(inputs);
    return AfterMouse();
  }

  static Dictionary<string, object> Drag(Dictionary<string, object> c) {
    int x = Int(c, "x"), y = Int(c, "y"), toX = Int(c, "toX"), toY = Int(c, "toY");
    uint down = Down("left");
    MoveTo(x, y);
    output.WriteLine(down == MOUSEEVENTF_LEFTDOWN ? "{\"held\":\"left\"}" : "{\"held\":\"right\"}");
    try { Send(new List<INPUT> { Mouse(down, 0) }); } catch (Refusal) { output.WriteLine("{\"held\":null}"); throw; }
    try {
      for (int step = 1; step <= DRAG_STEPS; step++) {
        Thread.Sleep(10);
        MoveTo(x + (toX - x) * step / DRAG_STEPS, y + (toY - y) * step / DRAG_STEPS);
      }
      Thread.Sleep(30); // A drop target must see the pointer arrive before the release.
    } finally {
      Send(new List<INPUT> { Release(down) }); // Refused, the button is still held.
      output.WriteLine("{\"held\":null}");
    }
    return AfterMouse();
  }

  /// Only a button that is still down: the person may have pressed and released it since.
  static Dictionary<string, object> ReleaseHeld(Dictionary<string, object> c) {
    bool left = (string)c["button"] == "left";
    if ((GetAsyncKeyState(left ? VK_LBUTTON : VK_RBUTTON) & 0x8000) != 0) Send(new List<INPUT> { Release(left ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_RIGHTDOWN) });
    return new Dictionary<string, object>();
  }

  /// The keys that share a code with the numeric pad and need the extended flag to mean themselves.
  static bool Extended(int vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5D; }

  static INPUT Key(int vk, bool up) {
    INPUT input = new INPUT();
    input.type = INPUT_KEYBOARD;
    input.u.ki.wVk = (ushort)vk;
    input.u.ki.wScan = (ushort)MapVirtualKey((uint)vk, 0);
    input.u.ki.dwFlags = (Extended(vk) ? KEYEVENTF_EXTENDEDKEY : 0) | (up ? KEYEVENTF_KEYUP : 0);
    input.u.ki.dwExtraInfo = OwnTag;
    return input;
  }

  static INPUT Unicode(char unit, bool up) {
    INPUT input = new INPUT();
    input.type = INPUT_KEYBOARD;
    input.u.ki.wScan = unit;
    input.u.ki.dwFlags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0);
    input.u.ki.dwExtraInfo = OwnTag;
    return input;
  }

  static Dictionary<string, object> TypeText(Dictionary<string, object> c) {
    string text = (string)c["text"];
    Dictionary<string, object> window = InFront(GetForegroundWindow());
    for (int start = 0, end; start < text.Length; start = end) {
      if (start > 0) Thread.Sleep(10);
      end = Math.Min(text.Length, start + TYPE_CHUNK);
      if (end < text.Length && char.IsHighSurrogate(text[end - 1])) end++; // Both halves of a character go together.
      List<INPUT> inputs = new List<INPUT>();
      for (int i = start; i < end; i++) {
        char unit = text[i];
        if (unit == '\n' || unit == '\t') {
          int vk = unit == '\n' ? VK_RETURN : VK_TAB;
          inputs.Add(Key(vk, false)); inputs.Add(Key(vk, true));
        } else { inputs.Add(Unicode(unit, false)); inputs.Add(Unicode(unit, true)); }
      }
      Send(inputs);
    }
    return window;
  }

  static Dictionary<string, object> PressKey(Dictionary<string, object> c) {
    Dictionary<string, object> window = InFront(GetForegroundWindow());
    List<INPUT> inputs = new List<INPUT>();
    foreach (object code in (IEnumerable)c["codes"]) inputs.Add(Key(Convert.ToInt32(code), false));
    for (int i = inputs.Count - 1; i >= 0; i--) inputs.Add(Key(inputs[i].u.ki.wVk, true));
    Send(inputs); // One call: a modifier can never be left held down.
    return window;
  }

  // ---- The protocol ----

  static Dictionary<string, object> Dispatch(Dictionary<string, object> c) {
    switch ((string)c["cmd"]) {
      case "screenshot": return Screenshot(c);
      case "tree": return Tree(c);
      case "click": return Click(c);
      case "type": return TypeText(c);
      case "key": return PressKey(c);
      case "scroll": return Scroll(c);
      case "drag": return Drag(c);
      case "release": return ReleaseHeld(c);
    }
    throw new Refusal("computer_failed");
  }

  static Dictionary<string, object> Answer(Dictionary<string, object> request) {
    Dictionary<string, object> reply = new Dictionary<string, object> { { "id", request["id"] }, { "ok", false } };
    try {
      reply["data"] = Dispatch(request);
      reply["ok"] = true;
    } catch (Refusal refusal) { reply["code"] = refusal.Code;
    } catch (ElementNotAvailableException) { reply["code"] = "no_window";
    } catch (Win32Exception) { reply["code"] = "desktop_blocked"; // A locked or switched desktop cannot be captured.
    } catch (Exception) { reply["code"] = "computer_failed"; }
    return reply;
  }

  public static int Run() {
    if (!SetProcessDpiAwarenessContext(PerMonitorV2)) SetThreadDpiAwarenessContext(PerMonitorV2);
    JavaScriptSerializer json = new JavaScriptSerializer();
    json.MaxJsonLength = int.MaxValue;
    BlockingCollection<string> requests = new BlockingCollection<string>();
    Thread reader = new Thread(() => {
      StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
      string line;
      while ((line = input.ReadLine()) != null) requests.Add(line);
      Process.GetCurrentProcess().Kill();
    });
    reader.IsBackground = true;
    reader.Start();
    // Console.Out would write in the console's code page.
    output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
    output.NewLine = "\n";
    output.AutoFlush = true;
    output.WriteLine("{\"ready\":true}");
    foreach (string line in requests.GetConsumingEnumerable()) {
      output.WriteLine(json.Serialize(Answer((Dictionary<string, object>)json.DeserializeObject(line))));
    }
    return 0;
  }
}
