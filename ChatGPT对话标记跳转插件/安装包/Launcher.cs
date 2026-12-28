using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;

[assembly: AssemblyTitle("ChatGPT 对话标记")]
[assembly: AssemblyProduct("ChatGPT 对话标记")]
[assembly: AssemblyVersion("3.0.0.0")]
internal class Launcher {
    [DllImport("user32.dll")]
    private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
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

    // 兼容已自行开启调试通道的原生启动入口。只在应用从未运行变为运行时尝试一次，
    // 手动退出助手后不会再拉起，也不会在登录时主动打开应用。
    static int Watch() {
        bool first;
        using (var stop = new EventWaitHandle(false, EventResetMode.ManualReset, StopEvent, out first)) {
            if (!first) return 0;
            bool seen = false;
            int session = Process.GetCurrentProcess().SessionId;
            do {
                bool active = false;
                foreach (var p in Process.GetProcessesByName("ChatGPT")) {
                    using(p) {
                        try { if (p.SessionId == session && !p.HasExited) active = true; }
                        catch (InvalidOperationException) {}
                        catch (System.ComponentModel.Win32Exception) {}
                    }
                }
                if (active && !seen) Launch("--attach");
                seen = active;
            } while (!stop.WaitOne(3000));
        }
        return 0;
    }
    [STAThread]
    static int Main(string[] args) {
        string mode = args.Length == 1 ? args[0] : "--open";
        try {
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
            return Launch("--launch");
        } catch (Exception) {
            if (mode == "--open") {
                try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {}
                MessageBox.Show("无法启动助手，请重新运行安装程序。", "ChatGPT 对话标记");
            }
            return 1;
        }
    }
}
