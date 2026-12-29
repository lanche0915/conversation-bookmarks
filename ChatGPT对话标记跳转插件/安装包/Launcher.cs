using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;

[assembly: AssemblyTitle("ChatGPT 对话标记")]
[assembly: AssemblyProduct("ChatGPT 对话标记")]
[assembly: AssemblyVersion("3.2.1.0")]
internal class Launcher {
    [DllImport("user32.dll")]
    private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")]
    static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    static extern IntPtr GetWindowDpiAwarenessContext(IntPtr hwnd);
    [DllImport("user32.dll")]
    static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);

    // 使用实际窗口验证每块屏幕的有效 DPI。探测窗口不显示，不更改系统配置。
    static int CheckDisplay() {
        var screens = Screen.AllScreens;
        bool ok = screens.Length > 0;
        foreach (var screen in screens) {
            var bounds = screen.Bounds;
            using (var probe = new Form()) {
                probe.StartPosition = FormStartPosition.Manual;
                probe.FormBorderStyle = FormBorderStyle.None;
                probe.ShowInTaskbar = false;
                probe.SetBounds(bounds.Left + bounds.Width / 2 - 16, bounds.Top + bounds.Height / 2 - 16, 32, 32);
                IntPtr hwnd = probe.Handle;
                uint dpi = GetDpiForWindow(hwnd);
                int awareness = GetAwarenessFromDpiAwarenessContext(GetWindowDpiAwarenessContext(hwnd));
                bool valid = bounds.Width > 0 && bounds.Height > 0 && dpi > 0 &&
                    awareness == 2 && Screen.FromHandle(hwnd).DeviceName == screen.DeviceName;
                Console.WriteLine("{0}x{1} @ {2:0}% ({3} DPI) {4}", bounds.Width, bounds.Height,
                    dpi * 100.0 / 96, dpi, valid ? "OK" : "CHECK");
                ok &= valid;
            }
        }
        return ok ? 0 : 2;
    }

    const string StopEvent = @"Local\ChatGPTBookmarks.Watcher.Stop";
    static int Launch(string mode) {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        var info = new ProcessStartInfo {
            FileName = Path.Combine(dir, "node.exe"),
            Arguments = "\"桌面版\\ChatGPT标记助手.mjs\" --quiet " + mode,
            WorkingDirectory = dir, UseShellExecute = false, CreateNoWindow = true
        };
        using (var proc = Process.Start(info)) {
            if (!mode.StartsWith("--dry-run")) return 0;
            proc.WaitForExit();
            return proc.ExitCode;
        }
    }

    // 桌面入口直接启动助手。登录时的等待进程意外退出时，一并恢复它。
    static void EnsureWatcher() {
        EventWaitHandle existing;
        if (EventWaitHandle.TryOpenExisting(StopEvent, out existing)) {
            existing.Dispose();
            return;
        }
        using (Process.Start(new ProcessStartInfo {
            FileName = Application.ExecutablePath, Arguments = "--watch",
            WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory,
            UseShellExecute = false, CreateNoWindow = true
        })) {}
    }

    // 比较进程编号，快速重开时即使没采样到空窗口期，也能发现新的一次启动。
    // 同一批应用进程仍在时，不自动撤销用户的「退出助手」操作。
    static int Watch() {
        bool first;
        using (var stop = new EventWaitHandle(false, EventResetMode.ManualReset, StopEvent, out first)) {
            if (!first) return 0;
            var seen = new HashSet<int>();
            int session = Process.GetCurrentProcess().SessionId;
            do {
                try {
                    var active = new HashSet<int>();
                    foreach (var p in Process.GetProcessesByName("ChatGPT")) {
                        using(p) {
                            try { if (p.SessionId == session && !p.HasExited) active.Add(p.Id); }
                            catch (InvalidOperationException) {}
                            catch (System.ComponentModel.Win32Exception) {}
                        }
                    }
                    seen.IntersectWith(active);
                    if (active.Count > 0 && seen.Count == 0) {
                        Launch("--attach");
                        seen = active;
                    }
                } catch (InvalidOperationException) {
                    // 枚举进程暂时失败时，下轮继续。
                } catch (System.ComponentModel.Win32Exception) {
                    // 应用刚更新或正在退出时，稍后重试。
                }
            } while (!stop.WaitOne(3000));
        }
        return 0;
    }
    [STAThread]
    static int Main(string[] args) {
        string mode = args.Length == 1 ? args[0] : "--open";
        try {
            if (mode == "--check-display") return CheckDisplay();
            if (mode == "--check") return Launch("--dry-run --no-wait --no-prompt --mutex-port 0");
            if (mode == "--watch") return Watch();
            if (mode == "--stop-watch") {
                EventWaitHandle signal;
                if (EventWaitHandle.TryOpenExisting(StopEvent, out signal)) {
                    using(signal) signal.Set();
                    Thread.Sleep(400);
                }
                return 0;
            }
            int result = Launch("--launch");
            try { EnsureWatcher(); } catch (System.ComponentModel.Win32Exception) {}
            return result;
        } catch (Exception) {
            if (mode == "--open") {
                try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {}
                MessageBox.Show("无法启动助手，请重新运行安装程序。", "ChatGPT 对话标记");
            }
            return 1;
        }
    }
}
