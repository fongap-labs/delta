using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;

internal static class Program
{
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetConsoleWindow();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint GetConsoleProcessList([Out] uint[] processList, uint processCount);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr window, int command);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int MessageBox(IntPtr window, string text, string caption, uint type);

    private static void HidePrivateConsole()
    {
        IntPtr window = GetConsoleWindow();
        if (window == IntPtr.Zero) return;
        uint count = GetConsoleProcessList(new uint[8], 8);
        if (count == 1) ShowWindow(window, 0);
    }

    private static int Fail(string message, bool desktopLaunch)
    {
        if (desktopLaunch)
        {
            MessageBox(IntPtr.Zero, message, "Delta", 0x10);
        }
        else
        {
            Console.Error.WriteLine(message);
        }
        return 2;
    }

    private static string Quote(string value)
    {
        if (value.Length == 0) return "\"\"";
        StringBuilder builder = new StringBuilder();
        builder.Append('"');
        int backslashes = 0;
        foreach (char c in value)
        {
            if (c == '\\')
            {
                backslashes++;
                continue;
            }
            if (c == '"')
            {
                builder.Append('\\', backslashes * 2 + 1);
                builder.Append('"');
                backslashes = 0;
                continue;
            }
            builder.Append('\\', backslashes);
            backslashes = 0;
            builder.Append(c);
        }
        builder.Append('\\', backslashes * 2);
        builder.Append('"');
        return builder.ToString();
    }

    private static int Main(string[] args)
    {
        bool desktopLaunch = args.Length == 0;
        if (desktopLaunch) HidePrivateConsole();
        string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        string appDir = Directory.Exists(Path.Combine(exeDir, "App")) ? Path.Combine(exeDir, "App") : exeDir;
        string productRoot = Path.GetFileName(appDir).Equals("App", StringComparison.OrdinalIgnoreCase)
            ? Path.GetDirectoryName(appDir)
            : exeDir;
        if (desktopLaunch)
        {
            string electronPath = Path.Combine(appDir, "electron.exe");
            string appArchive = Path.Combine(appDir, "resources", "app.asar");
            if (!File.Exists(electronPath) || !File.Exists(appArchive))
            {
                return Fail("Delta could not start because its portable runtime is incomplete.", true);
            }
            ProcessStartInfo desktopInfo = new ProcessStartInfo();
            desktopInfo.FileName = electronPath;
            desktopInfo.Arguments = Quote(appArchive);
            desktopInfo.UseShellExecute = false;
            desktopInfo.WorkingDirectory = productRoot;
            desktopInfo.CreateNoWindow = true;
            if (String.IsNullOrEmpty(Environment.GetEnvironmentVariable("DELTA_PORTABLE_ROOT")))
            {
                desktopInfo.EnvironmentVariables["DELTA_PORTABLE_ROOT"] = productRoot;
            }
            try
            {
                using (Process process = Process.Start(desktopInfo))
                {
                    if (process == null) return Fail("Delta could not start its desktop process.", true);
                    process.WaitForExit();
                    return process.ExitCode == 0
                        ? 0
                        : Fail("Delta could not open the desktop interface. Restart Delta.", true);
                }
            }
            catch
            {
                return Fail("Delta could not start its desktop process.", true);
            }
        }
        string nodePath = Path.Combine(appDir, "runtime", "node.exe");
        string mainPath = Path.Combine(appDir, "resources", "app", "main.mjs");
        if (!File.Exists(nodePath) || !File.Exists(mainPath))
        {
            return Fail("Delta could not start because its portable runtime is incomplete.", desktopLaunch);
        }
        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = nodePath;
        StringBuilder arguments = new StringBuilder();
        arguments.Append(Quote(mainPath));
        foreach (string arg in args)
        {
            arguments.Append(' ');
            arguments.Append(Quote(arg));
        }
        info.Arguments = arguments.ToString();
        info.UseShellExecute = false;
        info.WorkingDirectory = productRoot;
        info.CreateNoWindow = args.Length == 0;
        if (String.IsNullOrEmpty(Environment.GetEnvironmentVariable("DELTA_PORTABLE_ROOT")))
        {
            info.EnvironmentVariables["DELTA_PORTABLE_ROOT"] = productRoot;
        }
        try
        {
            using (Process process = Process.Start(info))
            {
                if (process == null) return Fail("Delta could not start its child process.", desktopLaunch);
                process.WaitForExit();
                if (process.ExitCode == 0 || !desktopLaunch) return process.ExitCode;
                return Fail("Delta could not open the desktop interface. Restart Delta.", true);
            }
        }
        catch
        {
            return Fail("Delta could not start its child process.", desktopLaunch);
        }
    }
}
