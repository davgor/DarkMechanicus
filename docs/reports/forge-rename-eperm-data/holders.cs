// Names the processes that hold a file open, without elevation, for the DM-1065 rename-holder capture.
// Two independent sources: Restart Manager (RmGetList, with service names) and NTFS's own list of process ids
// using the file (NtQueryInformationFile, FileProcessIdsUsingFileInformation). This helper's own query handle is
// left out of both. Build with the .NET Framework compiler:
//   C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /out:holders.exe holders.cs
// Run `holders.exe <file>` once, or `holders.exe --serve <pipe>` to answer one path per line over a named pipe with
// one JSON line each, so a synchronous caller can ask within a millisecond of a refused rename.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

static class Holders
{
    [StructLayout(LayoutKind.Sequential)]
    struct RM_UNIQUE_PROCESS { public int dwProcessId; public long ProcessStartTime; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct RM_PROCESS_INFO
    {
        public int dwProcessId;
        public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
        public int ApplicationType;
        public uint AppStatus;
        public uint TSSessionId;
        [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_STATUS_BLOCK { public IntPtr Status; public IntPtr Information; }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmStartSession(out uint session, int flags, StringBuilder key);
    [DllImport("rstrtmgr.dll")]
    static extern int RmEndSession(uint session);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmRegisterResources(uint session, uint files, string[] names, uint apps, RM_UNIQUE_PROCESS[] procs, uint services, string[] serviceNames);
    [DllImport("rstrtmgr.dll")]
    static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] info, ref uint reasons);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationFile(SafeFileHandle file, out IO_STATUS_BLOCK status, IntPtr buffer, int length, int infoClass);

    const uint FILE_READ_ATTRIBUTES = 0x80, SHARE_ALL = 7, OPEN_EXISTING = 3;
    const int FileProcessIdsUsingFileInformation = 47, ERROR_MORE_DATA = 234;
    static readonly int Self = Process.GetCurrentProcess().Id;

    static string Name(int pid)
    {
        try { return Process.GetProcessById(pid).ProcessName; } catch { return "?"; }
    }

    static string Quote(string text)
    {
        var s = new StringBuilder("\"");
        foreach (var c in text ?? "")
        {
            if (c == '"' || c == '\\') s.Append('\\').Append(c);
            else if (c < ' ') s.Append("\\u").Append(((int)c).ToString("x4"));
            else s.Append(c);
        }
        return s.Append('"').ToString();
    }

    static string RestartManager(string path)
    {
        uint session;
        int error = RmStartSession(out session, 0, new StringBuilder(64));
        if (error != 0) return "{\"error\":" + error + "}";
        try
        {
            error = RmRegisterResources(session, 1, new[] { path }, 0, null, 0, null);
            if (error != 0) return "{\"error\":" + error + "}";
            uint needed, count = 0, reasons = 0;
            RM_PROCESS_INFO[] info = null;
            error = RmGetList(session, out needed, ref count, null, ref reasons);
            if (error == ERROR_MORE_DATA)
            {
                info = new RM_PROCESS_INFO[needed];
                count = needed;
                error = RmGetList(session, out needed, ref count, info, ref reasons);
            }
            if (error != 0) return "{\"error\":" + error + "}";
            var items = new List<string>();
            for (var i = 0; i < count; i++)
            {
                if (info[i].dwProcessId == Self) continue;
                items.Add("{\"pid\":" + info[i].dwProcessId + ",\"app\":" + Quote(info[i].strAppName) + ",\"service\":" + Quote(info[i].strServiceShortName) +
                    ",\"type\":" + info[i].ApplicationType + ",\"reasons\":" + reasons + "}");
            }
            return "{\"holders\":[" + string.Join(",", items) + "]}";
        }
        finally { RmEndSession(session); }
    }

    static string FileUsers(string path)
    {
        using (var file = CreateFileW(path, FILE_READ_ATTRIBUTES, SHARE_ALL, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero))
        {
            if (file.IsInvalid) return "{\"openError\":" + Marshal.GetLastWin32Error() + "}";
            const int size = 1 << 16;
            var buffer = Marshal.AllocHGlobal(size);
            try
            {
                IO_STATUS_BLOCK status;
                var nt = NtQueryInformationFile(file, out status, buffer, size, FileProcessIdsUsingFileInformation);
                if (nt != 0) return "{\"ntstatus\":\"0x" + nt.ToString("x8") + "\"}";
                var count = Marshal.ReadInt32(buffer);
                var items = new List<string>();
                for (var i = 0; i < count; i++)
                {
                    var pid = (int)Marshal.ReadIntPtr(buffer, IntPtr.Size + i * IntPtr.Size).ToInt64();
                    if (pid == Self) continue;
                    items.Add("{\"pid\":" + pid + ",\"name\":" + Quote(Name(pid)) + "}");
                }
                return "{\"holders\":[" + string.Join(",", items) + "]}";
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }
    }

    static string Capture(string path)
    {
        var watch = Stopwatch.StartNew();
        var users = FileUsers(path);
        var usersMs = watch.Elapsed.TotalMilliseconds;
        var rm = RestartManager(path);
        var culture = System.Globalization.CultureInfo.InvariantCulture;
        return "{\"fileUsers\":" + users + ",\"restartManager\":" + rm + ",\"fileUsersMs\":" + usersMs.ToString("0.0", culture) +
            ",\"queryMs\":" + watch.Elapsed.TotalMilliseconds.ToString("0.0", culture) + "}";
    }

    static int Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--serve")
        {
            using (var pipe = new NamedPipeServerStream(args[1], PipeDirection.InOut, 1, PipeTransmissionMode.Byte))
            {
                pipe.WaitForConnection();
                var reader = new StreamReader(pipe, new UTF8Encoding(false));
                var writer = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
                string line;
                while ((line = reader.ReadLine()) != null && line.Length > 0) writer.WriteLine(Capture(line));
            }
            return 0;
        }
        if (args.Length != 1)
        {
            Console.Error.WriteLine("usage: holders <file> | holders --serve <pipe>");
            return 2;
        }
        Console.WriteLine(Capture(args[0]));
        return 0;
    }
}
