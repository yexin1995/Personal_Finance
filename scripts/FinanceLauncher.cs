using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal static class FinanceLauncher
{
    private const string AppUrl = "http://127.0.0.1:4173";
    private const string LogFile = @"app\logs\startup.log";

    [STAThread]
    private static void Main()
    {
        Directory.SetCurrentDirectory(AppDomain.CurrentDomain.BaseDirectory);
        try
        {
            using (var launcher = new Mutex(false, @"Local\PersonalFinanceAssistantLauncher4173"))
            {
                try
                {
                    if (!launcher.WaitOne(TimeSpan.FromMinutes(2)))
                        throw new InvalidOperationException("记账助手仍在启动，请稍后再试。");
                }
                catch (AbandonedMutexException) { /* The previous launcher exited; this process now owns the mutex. */ }
                try { StartApp(); }
                finally { launcher.ReleaseMutex(); }
            }
        }
        catch (Exception failure)
        {
            string message = failure.Message;
            if (File.Exists(LogFile)) message += "\r\n\r\n日志：" + Path.GetFullPath(LogFile);
            MessageBox.Show(message, "个人财务助手", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private static void StartApp()
    {
        if (ServerReady())
        {
            OpenBrowser();
            return;
        }

        Directory.CreateDirectory(Path.GetDirectoryName(LogFile));
        using (var check = RunHidden("where node >nul 2>&1"))
        {
            check.WaitForExit();
            if (check.ExitCode != 0)
                throw new InvalidOperationException("找不到 Node.js。请安装 Node.js 22.5 或更新版本。");
        }
        if (!File.Exists(@"bookkeeping\node_modules\xlsx\package.json"))
        {
            using (var setup = RunHidden("npm.cmd run setup:imports >>" + LogFile + " 2>&1"))
            {
                setup.WaitForExit();
                if (setup.ExitCode != 0)
                    throw new InvalidOperationException("安装账单导入依赖失败，请检查启动日志。");
            }
        }

        using (var service = RunHidden(@"set FINANCE_APP_PORT=4173&&node app\src\server.js >>" + LogFile + " 2>&1"))
        {
            var elapsed = Stopwatch.StartNew();
            while (elapsed.Elapsed < TimeSpan.FromSeconds(30))
            {
                if (ServerReady())
                {
                    OpenBrowser();
                    return;
                }
                if (service.HasExited)
                    throw new InvalidOperationException("记账服务启动失败，请检查启动日志。");
                Thread.Sleep(500);
            }
        }
        throw new InvalidOperationException("等待记账服务启动超时，请检查启动日志。");
    }

    private static Process RunHidden(string command)
    {
        return Process.Start(new ProcessStartInfo
        {
            FileName = Environment.GetEnvironmentVariable("ComSpec"),
            Arguments = "/d /c " + command,
            UseShellExecute = false,
            CreateNoWindow = true
        });
    }

    private static bool ServerReady()
    {
        var request = (HttpWebRequest) WebRequest.Create(AppUrl + "/api/health");
        request.Proxy = null;
        request.Timeout = 800;
        request.ReadWriteTimeout = 800;
        request.AllowAutoRedirect = false;
        string body;
        try
        {
            using (var response = request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream()))
                body = reader.ReadToEnd();
        }
        catch (WebException error)
        {
            if (error.Status == WebExceptionStatus.ConnectFailure || error.Status == WebExceptionStatus.Timeout)
                return false;
            if (error.Response != null) error.Response.Dispose();
            throw new InvalidOperationException("端口 4173 已被其他服务占用。");
        }

        if (!Regex.IsMatch(body, "\"service\"\\s*:\\s*\"personal-finance-assistant\""))
            throw new InvalidOperationException("端口 4173 已被其他服务占用。");
        if (!Regex.IsMatch(body, "\"normalizesImportDirection\"\\s*:\\s*true"))
            throw new InvalidOperationException("旧版记账服务仍占用 4173 端口。请在任务管理器中结束该端口对应的 node.exe 进程，再双击本程序。");
        if (!Regex.IsMatch(body, "\"assetSnapshotDelete\"\\s*:\\s*true"))
            throw new InvalidOperationException("旧版记账服务仍占用 4173 端口，尚不支持删除历史快照。这个服务可能在后台隐藏运行。请先结束占用 4173 端口的 node.exe 进程，再双击本程序。");
        return true;
    }

    private static void OpenBrowser()
    {
        using (Process.Start(new ProcessStartInfo(AppUrl) { UseShellExecute = true })) { }
    }
}
