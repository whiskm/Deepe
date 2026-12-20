using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;

// Deepe sandbox helper v1 (прототип этапа 6, по умолчанию выключен).
// Запускает одну команду cmd.exe в изолированной копии проекта:
// - AppContainer без возможностей: нет сети, нет доступа к профилю, реестру пользователя и файлам без ACL контейнера;
// - запись разрешена только в каталог копии: ACL на него выдаётся SID контейнера;
// - Job Object: лимиты памяти, процессорного времени, числа процессов, KILL_ON_JOB_CLOSE, ограничения UI;
// - наследуются только дескрипторы stdin/stdout из списка PROC_THREAD_ATTRIBUTE_HANDLE_LIST;
// - окружение собирается заново: переменные хоста (в том числе секреты) не передаются.
//
// Командная строка:
//   deepe-sandbox.exe run --name <имя> --dir <копия> --command-b64 <base64 UTF-8>
//       [--memory-mb N] [--processes N] [--cpu-seconds N] [--wall-seconds N] [--output-bytes N]
//   deepe-sandbox.exe delete-profile --name <имя>
// Имя контейнера: Deepe.Sandbox.<буквы, цифры, точка, дефис>, не длиннее 64 символов.
// Ответ: одна строка JSON в stdout. Код выхода helper 0, если ответ записан; 2 при неверных аргументах.
class SandboxRunner
{
    const int VERSION = 1;

    static int Main(string[] args)
    {
        try
        {
            if (args.Length == 0) return Fail("нет команды", 2);
            var opts = ParseOptions(args);
            string name;
            if (!opts.TryGetValue("name", out name) || !ValidName(name)) return Fail("неверное имя контейнера", 2);
            if (args[0] == "delete-profile")
            {
                int hr = DeleteAppContainerProfile(name);
                Console.WriteLine("{\"ok\":true,\"version\":" + VERSION + ",\"deleted\":" + (hr == 0 ? "true" : "false") + "}");
                return 0;
            }
            if (args[0] != "run") return Fail("неизвестная команда", 2);
            string dir, commandB64;
            if (!opts.TryGetValue("dir", out dir) || !Directory.Exists(dir)) return Fail("нет каталога копии", 2);
            if (!opts.TryGetValue("command-b64", out commandB64)) return Fail("нет команды", 2);
            string command = Encoding.UTF8.GetString(Convert.FromBase64String(commandB64));
            if (command.IndexOf('\0') >= 0 || command.IndexOf('\n') >= 0 || command.IndexOf('\r') >= 0) return Fail("недопустимые символы в команде", 2);
            var limits = new Limits
            {
                MemoryMb = Num(opts, "memory-mb", 512, 16, 8192),
                Processes = Num(opts, "processes", 16, 1, 256),
                CpuSeconds = Num(opts, "cpu-seconds", 60, 1, 3600),
                WallSeconds = Num(opts, "wall-seconds", 60, 1, 3600),
                OutputBytes = Num(opts, "output-bytes", 65536, 1024, 4 * 1024 * 1024)
            };
            Console.WriteLine(Run(name, Path.GetFullPath(dir), command, limits));
            return 0;
        }
        catch (Exception e)
        {
            return Fail(e.GetType().Name + ": " + e.Message, 1);
        }
    }

    class Limits { public int MemoryMb, Processes, CpuSeconds, WallSeconds, OutputBytes; }

    static string Run(string name, string dir, string command, Limits limits)
    {
        IntPtr sid = IntPtr.Zero, job = IntPtr.Zero, port = IntPtr.Zero, attrs = IntPtr.Zero, caps = IntPtr.Zero, handleList = IntPtr.Zero;
        IntPtr inRead = IntPtr.Zero, inWrite = IntPtr.Zero, outRead = IntPtr.Zero, outWrite = IntPtr.Zero;
        var pi = new PROCESS_INFORMATION();
        bool createdProfile = false;
        try
        {
            int hr = CreateAppContainerProfile(name, name, "Deepe sandbox", IntPtr.Zero, 0, out sid);
            if (hr == unchecked((int)0x800700B7)) hr = DeriveAppContainerSidFromAppContainerName(name, out sid);
            else createdProfile = hr == 0;
            if (hr != 0) return Error("AppContainer недоступен: 0x" + hr.ToString("X8"));

            // Запись только в копию: полный доступ SID контейнера с наследованием на вложенные файлы.
            var container = new SecurityIdentifier(sid);
            var info = new DirectoryInfo(dir);
            var acl = info.GetAccessControl();
            acl.AddAccessRule(new FileSystemAccessRule(container, FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            info.SetAccessControl(acl);

            job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return Error("Job Object: " + Win32());
            var ext = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            ext.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_JOB_MEMORY |
                JOB_OBJECT_LIMIT_JOB_TIME | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
            ext.BasicLimitInformation.ActiveProcessLimit = (uint)limits.Processes;
            ext.BasicLimitInformation.PerJobUserTimeLimit = (long)limits.CpuSeconds * 10000000L;
            ext.JobMemoryLimit = new UIntPtr((ulong)limits.MemoryMb * 1024UL * 1024UL);
            if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref ext, (uint)Marshal.SizeOf(ext)))
                return Error("лимиты Job Object: " + Win32());
            var ui = new JOBOBJECT_BASIC_UI_RESTRICTIONS { UIRestrictionsClass = 0xFF };
            if (!SetInformationJobObject(job, JobObjectBasicUIRestrictions, ref ui, (uint)Marshal.SizeOf(ui)))
                return Error("ограничения UI: " + Win32());
            port = CreateIoCompletionPort(new IntPtr(-1), IntPtr.Zero, UIntPtr.Zero, 1);
            var assoc = new JOBOBJECT_ASSOCIATE_COMPLETION_PORT { CompletionKey = job, CompletionPort = port };
            if (port == IntPtr.Zero || !SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation, ref assoc, (uint)Marshal.SizeOf(assoc)))
                return Error("порт событий Job Object: " + Win32());

            // Каналы: дочерний процесс получает только чтение stdin (сразу закрытого) и запись stdout/stderr.
            var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = true };
            if (!CreatePipe(out inRead, out inWrite, ref sa, 0) || !CreatePipe(out outRead, out outWrite, ref sa, 0))
                return Error("каналы: " + Win32());
            SetHandleInformation(inWrite, HANDLE_FLAG_INHERIT, 0);
            SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);
            CloseHandle(inWrite); inWrite = IntPtr.Zero;

            var sc = new SECURITY_CAPABILITIES { AppContainerSid = sid, Capabilities = IntPtr.Zero, CapabilityCount = 0 };
            caps = Marshal.AllocHGlobal(Marshal.SizeOf(sc));
            Marshal.StructureToPtr(sc, caps, false);
            handleList = Marshal.AllocHGlobal(IntPtr.Size * 2);
            Marshal.WriteIntPtr(handleList, 0, inRead);
            Marshal.WriteIntPtr(handleList, IntPtr.Size, outWrite);
            IntPtr size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
            attrs = Marshal.AllocHGlobal(size);
            if (!InitializeProcThreadAttributeList(attrs, 2, 0, ref size)) return Error("атрибуты процесса: " + Win32());
            if (!UpdateProcThreadAttribute(attrs, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, caps, (IntPtr)Marshal.SizeOf(sc), IntPtr.Zero, IntPtr.Zero))
                return Error("SECURITY_CAPABILITIES: " + Win32());
            if (!UpdateProcThreadAttribute(attrs, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handleList, (IntPtr)(IntPtr.Size * 2), IntPtr.Zero, IntPtr.Zero))
                return Error("список дескрипторов: " + Win32());

            var si = new STARTUPINFOEX();
            si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
            si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            si.StartupInfo.hStdInput = inRead;
            si.StartupInfo.hStdOutput = outWrite;
            si.StartupInfo.hStdError = outWrite;
            si.lpAttributeList = attrs;

            string system = System.Environment.GetFolderPath(System.Environment.SpecialFolder.System);
            string windows = Path.GetDirectoryName(system);
            string cmd = Path.Combine(system, "cmd.exe");
            string tmp = Path.Combine(dir, ".tmp");
            Directory.CreateDirectory(tmp);
            string env = EnvBlock(new string[] {
                "SystemRoot=" + windows, "windir=" + windows, "ComSpec=" + cmd,
                "PATH=" + system + ";" + windows + ";" + Path.Combine(system, "Wbem") + ";" + Path.Combine(system, "WindowsPowerShell\\v1.0"),
                "PATHEXT=.COM;.EXE;.BAT;.CMD", "TEMP=" + tmp, "TMP=" + tmp,
                "USERPROFILE=" + dir, "HOMEDRIVE=" + Path.GetPathRoot(dir).TrimEnd('\\'), "HOMEPATH=" + dir.Substring(2),
                // Без LOCALAPPDATA CreateProcess в AppContainer отказал с ERROR_ENVVAR_NOT_FOUND (Windows CI).
                // Что видит контейнер, проверяет scripts/check-sandbox.cjs: только путь своей папки Packages\<имя>.
                "LOCALAPPDATA=" + System.Environment.GetFolderPath(System.Environment.SpecialFolder.LocalApplicationData),
                "NUMBER_OF_PROCESSORS=" + System.Environment.ProcessorCount, "DEEPE_SANDBOX=1"
            });
            string commandLine = "\"" + cmd + "\" /d /s /c \"" + command + "\"";
            uint flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW;
            var started = DateTime.UtcNow;
            if (!CreateProcess(null, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, true, flags, env, dir, ref si, out pi))
                return Error("запуск в AppContainer: " + Win32());
            if (!AssignProcessToJobObject(job, pi.hProcess))
            {
                TerminateProcess(pi.hProcess, 1);
                return Error("Job Object не принял процесс: " + Win32());
            }
            CloseHandle(inRead); inRead = IntPtr.Zero;
            CloseHandle(outWrite); outWrite = IntPtr.Zero;

            var output = new MemoryStream();
            bool truncated = false;
            var reader = new Thread(() =>
            {
                var buf = new byte[8192];
                uint n;
                while (ReadFile(outRead, buf, (uint)buf.Length, out n, IntPtr.Zero) && n > 0)
                {
                    int room = limits.OutputBytes - (int)output.Length;
                    if (room > 0) output.Write(buf, 0, (int)Math.Min((long)room, (long)n));
                    if (n > room) truncated = true;
                }
            });
            reader.IsBackground = true;
            reader.Start();
            ResumeThread(pi.hThread);

            bool timedOut = WaitForSingleObject(pi.hProcess, (uint)limits.WallSeconds * 1000) != 0;
            // Главный процесс завершился или время вышло: всё, что он запустил, завершается вместе с Job.
            TerminateJobObject(job, timedOut ? 0xDEE9u : 0u);
            uint exit;
            GetExitCodeProcess(pi.hProcess, out exit);
            reader.Join(5000);
            double seconds = (DateTime.UtcNow - started).TotalSeconds;

            string limit = null;
            uint code; UIntPtr key; IntPtr ov;
            // события Job приходят асинхронно: ждём до 300 мс после завершения
            while (GetQueuedCompletionStatus(port, out code, out key, out ov, 300))
            {
                if (code == JOB_OBJECT_MSG_END_OF_JOB_TIME) limit = "cpu";
                else if (code == JOB_OBJECT_MSG_ACTIVE_PROCESS_LIMIT) limit = "processes";
                else if (code == JOB_OBJECT_MSG_JOB_MEMORY_LIMIT || code == JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT) limit = "memory";
            }
            var after = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            uint got;
            QueryInformationJobObject(job, JobObjectExtendedLimitInformation, ref after, (uint)Marshal.SizeOf(after), out got);

            var sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"version\":").Append(VERSION);
            sb.Append(",\"exit\":").Append(timedOut ? "null" : exit.ToString());
            sb.Append(",\"timedOut\":").Append(timedOut ? "true" : "false");
            sb.Append(",\"limit\":").Append(limit == null ? "null" : "\"" + limit + "\"");
            sb.Append(",\"seconds\":").Append(seconds.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture));
            sb.Append(",\"peakMemoryMb\":").Append((after.PeakJobMemoryUsed.ToUInt64() / (1024UL * 1024UL)).ToString());
            sb.Append(",\"truncated\":").Append(truncated ? "true" : "false");
            sb.Append(",\"output\":\"").Append(Convert.ToBase64String(output.ToArray())).Append("\"");
            sb.Append(",\"profileCreated\":").Append(createdProfile ? "true" : "false").Append("}");
            return sb.ToString();
        }
        finally
        {
            if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
            foreach (var h in new[] { inRead, inWrite, outRead, outWrite, port }) if (h != IntPtr.Zero) CloseHandle(h);
            if (job != IntPtr.Zero) CloseHandle(job);
            if (attrs != IntPtr.Zero) { DeleteProcThreadAttributeList(attrs); Marshal.FreeHGlobal(attrs); }
            if (caps != IntPtr.Zero) Marshal.FreeHGlobal(caps);
            if (handleList != IntPtr.Zero) Marshal.FreeHGlobal(handleList);
            if (sid != IntPtr.Zero) FreeSid(sid);
            DeleteAppContainerProfile(name);
        }
    }

    // ---------- вспомогательное ----------

    static bool ValidName(string name)
    {
        if (name.Length > 64 || !name.StartsWith("Deepe.Sandbox.")) return false;
        foreach (char c in name) if (!(char.IsLetterOrDigit(c) && c < 128) && c != '.' && c != '-') return false;
        return true;
    }

    static Dictionary<string, string> ParseOptions(string[] args)
    {
        var d = new Dictionary<string, string>();
        for (int i = 1; i + 1 < args.Length; i += 2)
        {
            if (!args[i].StartsWith("--")) throw new ArgumentException("ожидался ключ: " + args[i]);
            d[args[i].Substring(2)] = args[i + 1];
        }
        return d;
    }

    static int Num(Dictionary<string, string> o, string key, int def, int min, int max)
    {
        string v;
        int n;
        if (!o.TryGetValue(key, out v)) return def;
        if (!int.TryParse(v, out n) || n < min || n > max) throw new ArgumentException("неверное значение " + key);
        return n;
    }

    static string EnvBlock(string[] vars)
    {
        Array.Sort(vars, StringComparer.OrdinalIgnoreCase);
        return string.Join("\0", vars) + "\0\0";
    }

    static string Win32()
    {
        int code = Marshal.GetLastWin32Error();
        return new Win32Exception(code).Message + " (код " + code + ")";
    }

    static string Error(string message)
    {
        return "{\"ok\":false,\"version\":" + VERSION + ",\"error\":\"" + Escape(message) + "\"}";
    }

    static int Fail(string message, int code)
    {
        Console.WriteLine(Error(message));
        return code;
    }

    static string Escape(string s)
    {
        var sb = new StringBuilder();
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.ToString();
    }

    // ---------- Win32 ----------

    const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000, CREATE_SUSPENDED = 0x4, CREATE_UNICODE_ENVIRONMENT = 0x400, CREATE_NO_WINDOW = 0x08000000;
    const int STARTF_USESTDHANDLES = 0x100;
    const uint HANDLE_FLAG_INHERIT = 1;
    const int PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x20002, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x20009;
    const int JobObjectBasicUIRestrictions = 4, JobObjectAssociateCompletionPortInformation = 7, JobObjectExtendedLimitInformation = 9;
    const uint JOB_OBJECT_LIMIT_JOB_TIME = 0x4, JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x8, JOB_OBJECT_LIMIT_JOB_MEMORY = 0x200,
        JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION = 0x400, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const uint JOB_OBJECT_MSG_END_OF_JOB_TIME = 1, JOB_OBJECT_MSG_ACTIVE_PROCESS_LIMIT = 3,
        JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT = 9, JOB_OBJECT_MSG_JOB_MEMORY_LIMIT = 10;

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public bool bInheritHandle; }

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_CAPABILITIES { public IntPtr AppContainerSid; public IntPtr Capabilities; public uint CapabilityCount; public uint Reserved; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb; public string lpReserved, lpDesktop, lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit;
        public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_UI_RESTRICTIONS { public uint UIRestrictionsClass; }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_ASSOCIATE_COMPLETION_PORT { public IntPtr CompletionKey, CompletionPort; }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int CreateAppContainerProfile(string name, string display, string description, IntPtr caps, uint count, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int DeleteAppContainerProfile(string name);
    [DllImport("advapi32.dll")]
    static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObject(IntPtr attrs, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_BASIC_UI_RESTRICTIONS info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_ASSOCIATE_COMPLETION_PORT info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint size, out uint ret);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateJobObject(IntPtr job, uint exit);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateIoCompletionPort(IntPtr file, IntPtr existing, UIntPtr key, uint threads);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetQueuedCompletionStatus(IntPtr port, out uint bytes, out UIntPtr key, out IntPtr overlapped, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CreatePipe(out IntPtr read, out IntPtr write, ref SECURITY_ATTRIBUTES sa, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr value, IntPtr size, IntPtr prev, IntPtr ret);
    [DllImport("kernel32.dll")]
    static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags,
        string env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReadFile(IntPtr h, byte[] buf, uint size, out uint read, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr h);
}
