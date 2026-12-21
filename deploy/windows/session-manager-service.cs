// The Windows service that deploy\windows\service.ps1 builds and installs (`session-manager service
// install --mode service`).
//
// The worker has to run as the person, to use their AI CLIs' logins, and a Windows service can only
// run as them by storing their password. So the worker (or manager) is run by a scheduled task that
// needs no password, and this service looks after that task: it starts it when Windows starts,
// starts it again if the part exits, and ends it when the service is stopped. A task that is turned
// off (`session-manager service stop`) is left alone: the part was paused on purpose.
//
// Its command line names what to look after:
//   session-manager-service.exe --service <name> --task <task name> --script <full path of main.ts> --user-sid <SID>
// Only node processes of that account with that exact script as an argument are counted as the
// part, so another copy of Session Manager, another account's, or anything else running node on
// the same computer is left alone.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Management;
using System.ServiceProcess;
using System.Text.RegularExpressions;
using System.Threading;

public class SessionManagerService : ServiceBase
{
    static readonly string Schtasks = Environment.ExpandEnvironmentVariables(@"%SystemRoot%\System32\schtasks.exe");

    readonly string taskName;
    readonly string script;
    readonly string userSid;
    readonly Regex scriptArgument;
    readonly object gate = new object();
    Timer timer;
    bool stopping;
    bool startedLastCheck;
    string lastProblem = "";

    public SessionManagerService(string serviceName, string taskName, string script, string userSid)
    {
        ServiceName = serviceName;
        this.taskName = taskName;
        this.script = script;
        this.userSid = userSid;
        // The script as a whole argument: alone, or in quotes; never as part of a longer path.
        scriptArgument = new Regex(@"(^|[\s""'])" + Regex.Escape(script) + @"($|[\s""'])", RegexOptions.IgnoreCase);
    }

    public static void Main(string[] args)
    {
        string service = Option(args, "--service");
        string task = Option(args, "--task");
        string script = Option(args, "--script");
        string sid = Option(args, "--user-sid");
        if (service == null || task == null || script == null || sid == null || !Regex.IsMatch(sid, "^S-1-[0-9-]+$"))
        {
            Console.Error.WriteLine("Usage: session-manager-service.exe --service <name> --task <task name> --script <main.ts> --user-sid <SID>");
            Environment.Exit(2);
        }
        ServiceBase.Run(new SessionManagerService(service, task, script, sid));
    }

    static string Option(string[] args, string name)
    {
        for (int i = 0; i + 1 < args.Length; i++)
        {
            if (args[i] == name && args[i + 1].Length > 0) return args[i + 1];
        }
        return null;
    }

    protected override void OnStart(string[] args)
    {
        stopping = false;
        startedLastCheck = false;
        // Right away, then every 30 seconds.
        timer = new Timer(delegate { KeepRunning(); }, null, 0, 30000);
    }

    protected override void OnStop()
    {
        RequestAdditionalTime(60000);
        lock (gate)
        {
            stopping = true;
            timer.Dispose();
            try
            {
                RunSchtasks("/End");
                // Ending the task only ends its PowerShell wrapper, not node itself.
                foreach (int pid in PartPids())
                {
                    try { Process.GetProcessById(pid).Kill(); } catch { }
                }
            }
            catch (Exception e) { Problem("Could not stop it: " + e.Message); }
        }
    }

    void KeepRunning()
    {
        lock (gate)
        {
            if (stopping) return;
            try
            {
                if (PartPids().Count > 0)
                {
                    startedLastCheck = false;
                    lastProblem = "";
                    return;
                }
                if (TaskTurnedOff())
                {
                    startedLastCheck = false;
                    return;
                }
                if (startedLastCheck) Problem("It stops soon after it starts. Its log in the data folder says why.");
                int code = RunSchtasks("/Run");
                startedLastCheck = code == 0;
                if (code != 0) Problem("Could not start the scheduled task '" + taskName + "' (schtasks exit code " + code + ").");
            }
            catch (Exception e) { Problem("Could not check on it: " + e.Message); }
        }
    }

    // The task's own setting, from its XML (the same in every language): <Settings> holds
    // <Enabled>false</Enabled> only when it is turned off.
    static readonly Regex TurnedOff = new Regex(@"<Settings>(?:(?!</Settings>)[\s\S])*<Enabled>false</Enabled>", RegexOptions.IgnoreCase);

    bool TaskTurnedOff()
    {
        var info = new ProcessStartInfo(Schtasks, "/Query /XML /TN \"" + taskName.Replace("\"", "") + "\"");
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardOutput = true;
        using (var process = Process.Start(info))
        {
            string xml = process.StandardOutput.ReadToEnd();
            process.WaitForExit(30000);
            return process.ExitCode == 0 && TurnedOff.IsMatch(xml);
        }
    }

    int RunSchtasks(string verb)
    {
        var info = new ProcessStartInfo(Schtasks, verb + " /TN \"" + taskName.Replace("\"", "") + "\"");
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        using (var process = Process.Start(info))
        {
            if (process.WaitForExit(30000)) return process.ExitCode;
            try { process.Kill(); } catch { }
            return -1;
        }
    }

    /** The node processes of the configured account running this copy's script, by its full path. */
    List<int> PartPids()
    {
        var pids = new List<int>();
        using (var search = new ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'node.exe'"))
        {
            foreach (ManagementObject process in search.Get())
            {
                var commandLine = process["CommandLine"] as string;
                if (commandLine == null) continue;
                if (!scriptArgument.IsMatch(commandLine)) continue;
                if (OwnerSid(process) != userSid) continue;
                pids.Add(Convert.ToInt32(process["ProcessId"]));
            }
        }
        return pids;
    }

    static string OwnerSid(ManagementObject process)
    {
        try
        {
            var result = process.InvokeMethod("GetOwnerSid", null, null);
            return result == null ? null : result["Sid"] as string;
        }
        catch { return null; }
    }

    // Written to the Windows event log, once per problem rather than every 30 seconds.
    void Problem(string message)
    {
        if (message == lastProblem) return;
        lastProblem = message;
        try { EventLog.WriteEntry(message, EventLogEntryType.Warning); } catch { }
    }
}
