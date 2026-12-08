using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Windows.Forms;

internal static class DeltaPortableLauncher
{
    [STAThread]
    private static int Main(string[] args)
    {
        string appDirectory = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        DirectoryInfo parent = Directory.GetParent(appDirectory);
        string root = parent == null ? appDirectory : parent.FullName;
        string data = Path.Combine(root, "Data");
        bool smoke = args.Length == 1 && args[0] == "--delta-portable-smoke";
        try
        {
            foreach (string path in new[] { "UserData", "Session", "Logs", "Temp", "Home" })
                Directory.CreateDirectory(Path.Combine(data, path));

            var start = new ProcessStartInfo
            {
                FileName = Path.Combine(appDirectory, "DeltaApp.exe"),
                Arguments = JoinArguments(args),
                WorkingDirectory = root,
                UseShellExecute = false
            };
            string userData = Path.Combine(data, "UserData");
            string home = Path.Combine(data, "Home");
            string temporary = Path.Combine(data, "Temp");
            start.EnvironmentVariables["DELTA_PORTABLE"] = "1";
            start.EnvironmentVariables["DELTA_PORTABLE_ROOT"] = root;
            start.EnvironmentVariables["DSH_HOME"] = home;
            start.EnvironmentVariables["DSH_DESKTOP_USER_DATA_DIR"] = userData;
            start.EnvironmentVariables["APPDATA"] = userData;
            start.EnvironmentVariables["LOCALAPPDATA"] = userData;
            start.EnvironmentVariables["TEMP"] = temporary;
            start.EnvironmentVariables["TMP"] = temporary;
            start.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");

            using (Process child = Process.Start(start))
            {
                if (child == null) throw new InvalidOperationException("Delta process was not created.");
                if (!smoke) return 0;
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            if (!smoke)
            {
                string message = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"
                    ? "Delta 无法启动。\n\n" + error.Message
                    : "Delta could not start.\n\n" + error.Message;
                MessageBox.Show(message, "Delta", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            return 1;
        }
    }

    private static string JoinArguments(string[] args)
    {
        var result = new StringBuilder();
        for (int index = 0; index < args.Length; index++)
        {
            if (index > 0) result.Append(' ');
            result.Append(Quote(args[index]));
        }
        return result.ToString();
    }

    private static string Quote(string value)
    {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char character in value)
        {
            if (character == '\\')
            {
                slashes++;
                continue;
            }
            if (character == '"')
            {
                result.Append('\\', slashes * 2 + 1);
                result.Append('"');
                slashes = 0;
                continue;
            }
            result.Append('\\', slashes);
            result.Append(character);
            slashes = 0;
        }
        result.Append('\\', slashes * 2);
        result.Append('"');
        return result.ToString();
    }
}
