import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

// Listens to Windows itself, so that a window that shows for a moment is noticed too. Only windows of
// the watched program and what it started are reported, and any new console window, because Windows
// can open those in a program of their own. Titles are left out, since they can be private.
const WATCH = `
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class Watch {
  delegate void Hook(IntPtr hook, uint what, IntPtr window, int kind, int child, uint thread, uint time);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Entry {
    public int Size, Usage, Id; public IntPtr Heap; public int Module, Threads, Parent, Priority, Flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string File;
  }
  [DllImport("user32")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, Hook hook, uint process, uint thread, uint flags);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr window, uint kind);
  [DllImport("user32")] static extern int GetWindowThreadProcessId(IntPtr window, out int process);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int size);
  [DllImport("kernel32")] static extern IntPtr CreateToolhelp32Snapshot(int flags, int process);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  static Hook keep;
  static readonly HashSet<int> family = new HashSet<int>();
  static void Refresh() {
    var parents = new Dictionary<int, int>();
    IntPtr all = CreateToolhelp32Snapshot(2, 0);
    var entry = new Entry(); entry.Size = Marshal.SizeOf(typeof(Entry));
    for (bool more = Process32FirstW(all, ref entry); more; more = Process32NextW(all, ref entry)) parents[entry.Id] = entry.Parent;
    CloseHandle(all);
    for (bool grew = true; grew; ) {
      grew = false;
      foreach (var pair in parents) if (family.Contains(pair.Value) && family.Add(pair.Key)) grew = true;
    }
  }
  public static void Run(int root) {
    family.Add(root);
    keep = (hook, what, window, kind, child, thread, time) => {
      if (kind != 0 || window == IntPtr.Zero || GetAncestor(window, 2) != window) return;
      if (what != 3 && !IsWindowVisible(window)) return;
      int id; GetWindowThreadProcessId(window, out id);
      var name = new StringBuilder(200); GetClassNameW(window, name, 200);
      bool console = what != 3 && (name.ToString() == "ConsoleWindowClass" || name.ToString() == "CASCADIA_HOSTING_WINDOW_CLASS");
      if (!family.Contains(id)) Refresh();
      if (family.Contains(id) || console) Console.WriteLine((what == 3 ? "focus " : "window ") + name);
    };
    // 3 is a new foreground window, and 0x8002 a window that is shown.
    SetWinEventHook(3, 3, IntPtr.Zero, keep, 0, 0, 0);
    SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, keep, 0, 0, 0);
    var timer = new System.Windows.Forms.Timer(); timer.Interval = 100; timer.Tick += (a, b) => Refresh(); timer.Start();
    Console.WriteLine("ready");
    System.Windows.Forms.Application.Run();
  }
}
'@
[Watch]::Run(PID)`;

/** Resolves once it is watching. `stop` gives everything that the program with this id showed. */
export async function watchWindows(pid) {
  const encoded = Buffer.from(WATCH.replace("PID", pid), "utf16le").toString("base64");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  const seen = [];
  await new Promise((resolve, reject) => {
    child.once("exit", () => reject(new Error("The watcher ended.")));
    createInterface(child.stdout).on("line", (line) => (line === "ready" ? resolve() : seen.push(line)));
  });
  return {
    stop: async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      child.kill();
      return seen;
    },
  };
}
