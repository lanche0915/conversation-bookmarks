using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
using System.Reflection;

[assembly: AssemblyTitle("ChatGPT 对话标记")]
[assembly: AssemblyProduct("ChatGPT 对话标记")]
[assembly: AssemblyVersion("2.0.0.0")]
internal class Launcher {
    [STAThread]
    static int Main(string[] args) {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        bool test = args.Length == 1 && args[0] == "--check";
        try {
            var info = new ProcessStartInfo {
                FileName = Path.Combine(dir, "node.exe"),
                Arguments = "\"桌面版\\ChatGPT标记助手.mjs\" --quiet " +
                    (test ? "--dry-run --no-wait --no-prompt --mutex-port 0" : "--launch"),
                WorkingDirectory = dir,
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using (var proc = Process.Start(info)) {
                if (!test) return 0;
                proc.WaitForExit();
                return proc.ExitCode;
            }
        } catch (Exception) {
            if (!test) MessageBox.Show("无法启动助手，请重新运行安装程序。", "ChatGPT 对话标记");
            return 1;
        }
    }
}
