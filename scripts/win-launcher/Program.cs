using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("NVI Hub")]
[assembly: AssemblyProduct("NVI Hub")]
[assembly: AssemblyDescription("NVI Hub launcher")]
[assembly: AssemblyVersion("1.0.0.0")]

namespace NviHubLauncher
{
    internal static class Program
    {
        private const string RuntimeExecutable = "NVI Hub Runtime.exe";
        private const int SandboxFallbackMinBuild = 26200;

        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                string directory = AppDomain.CurrentDomain.BaseDirectory;
                string runtimePath = Path.Combine(directory, RuntimeExecutable);
                if (!File.Exists(runtimePath))
                {
                    MessageBox.Show(
                        "Не найден " + RuntimeExecutable + " рядом с launcher.",
                        "NVI Hub",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                    return 1;
                }

                bool keepSandbox =
                    Environment.GetEnvironmentVariable("NVI_HUB_KEEP_SANDBOX") == "1";
                bool addNoSandbox = !keepSandbox && WindowsBuild() >= SandboxFallbackMinBuild;
                bool hasNoSandbox = false;
                foreach (string argument in args)
                {
                    if (string.Equals(argument, "--no-sandbox", StringComparison.OrdinalIgnoreCase))
                    {
                        hasNoSandbox = true;
                        break;
                    }
                }

                StringBuilder commandLine = new StringBuilder();
                if (addNoSandbox && !hasNoSandbox)
                {
                    commandLine.Append("--no-sandbox");
                }
                foreach (string argument in args)
                {
                    if (commandLine.Length > 0)
                    {
                        commandLine.Append(' ');
                    }
                    commandLine.Append(QuoteArgument(argument));
                }

                ProcessStartInfo startInfo = new ProcessStartInfo();
                startInfo.FileName = runtimePath;
                startInfo.Arguments = commandLine.ToString();
                startInfo.WorkingDirectory = directory;
                startInfo.UseShellExecute = false;
                startInfo.WindowStyle = ProcessWindowStyle.Normal;
                startInfo.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
                // Do not inherit the caller's stdout/stderr. When the launcher is
                // started from a terminal or from a job object that later closes
                // its pipes, Electron would otherwise keep writing to a broken
                // pipe and could spin on EPIPE instead of serving the window.
                startInfo.RedirectStandardOutput = true;
                startInfo.RedirectStandardError = true;
                Process runtime = Process.Start(startInfo);
                if (runtime == null)
                {
                    throw new InvalidOperationException("Не удалось создать процесс NVI Hub.");
                }
                // Drain both pipes so a chatty child can never block on a full
                // pipe buffer.
                runtime.OutputDataReceived += delegate { };
                runtime.ErrorDataReceived += delegate { };
                runtime.BeginOutputReadLine();
                runtime.BeginErrorReadLine();
                // Stay the parent of the runtime so Windows keeps the UI window
                // in the same process tree for the whole app session.
                runtime.WaitForExit();
                return runtime.ExitCode;
            }
            catch (Exception error)
            {
                MessageBox.Show(
                    "Не удалось запустить NVI Hub: " + error.Message,
                    "NVI Hub",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                return 1;
            }
        }

        private static int WindowsBuild()
        {
            try
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(
                    @"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
                {
                    if (key != null)
                    {
                        object value = key.GetValue("CurrentBuildNumber");
                        int build;
                        if (value != null && int.TryParse(value.ToString(), out build))
                        {
                            return build;
                        }
                    }
                }
            }
            catch
            {
                // Fall back to the runtime API below.
            }
            return Environment.OSVersion.Version.Build;
        }

        private static string QuoteArgument(string argument)
        {
            bool needsQuotes = argument.Length == 0;
            foreach (char character in argument)
            {
                if (char.IsWhiteSpace(character) || character == '"')
                {
                    needsQuotes = true;
                    break;
                }
            }
            if (!needsQuotes)
            {
                return argument;
            }

            StringBuilder result = new StringBuilder();
            result.Append('"');
            int backslashes = 0;
            foreach (char character in argument)
            {
                if (character == '\\')
                {
                    backslashes++;
                }
                else if (character == '"')
                {
                    result.Append('\\', backslashes * 2 + 1);
                    result.Append('"');
                    backslashes = 0;
                }
                else
                {
                    if (backslashes > 0)
                    {
                        result.Append('\\', backslashes);
                        backslashes = 0;
                    }
                    result.Append(character);
                }
            }
            if (backslashes > 0)
            {
                result.Append('\\', backslashes * 2);
            }
            result.Append('"');
            return result.ToString();
        }
    }
}
