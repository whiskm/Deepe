using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Deepe input helper: блокирует ввод пользователя и вводит команды от приложения.
// Протокол: построчно через stdin/stdout.
//   block 1 | block 0
//   move X Y
//   click X Y [left|right]
//   dblclick X Y
//   type <base64 UTF-8>
//   key <VK>
//   scroll <delta>
//   where
//   panic <VK> <ctrl 0|1> <alt 0|1> <shift 0|1>   — аварийная комбинация (VK 0 — выключить)
//   quit
// Ответы: {"event":"ready"...}, {"event":"tab"}, {"event":"panic"}, {"event":"pos","x":..}, {"event":"error",...}
// Во время блокировки глобальные хоткеи Windows не срабатывают (клавиши глотает хук),
// поэтому аварийную комбинацию ловит сам helper.
class InputHelper
{
    const int WH_KEYBOARD_LL = 13;
    const int WH_MOUSE_LL = 14;

    const uint WM_KEYDOWN = 0x0100;
    const uint WM_KEYUP = 0x0101;
    const uint WM_SYSKEYDOWN = 0x0104;
    const uint WM_SYSKEYUP = 0x0105;
    const uint WM_LBUTTONDOWN = 0x0201;
    const uint WM_LBUTTONUP = 0x0202;
    const uint WM_RBUTTONDOWN = 0x0204;
    const uint WM_RBUTTONUP = 0x0205;
    const uint WM_MBUTTONDOWN = 0x0207;
    const uint WM_MBUTTONUP = 0x0208;
    const uint WM_MOUSEWHEEL = 0x020A;

    const uint LLKHF_INJECTED = 0x10;
    const uint LLMHF_INJECTED = 0x01;
    const uint LLMHF_LOWER_IL_INJECTED = 0x02;

    const uint INPUT_MOUSE = 0;
    const uint INPUT_KEYBOARD = 1;

    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_UNICODE = 0x0004;

    const uint MOUSEEVENTF_MOVE = 0x0001;
    const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
    const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    const uint MOUSEEVENTF_LEFTUP = 0x0004;
    const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    const uint MOUSEEVENTF_WHEEL = 0x0800;

    delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MSLLHOOKSTRUCT
    {
        public POINT pt;
        public uint mouseData;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct POINT
    {
        public int x;
        public int y;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Explicit)]
    struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT
    {
        public uint type;
        public INPUTUNION u;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct RECT
    {
        public int left;
        public int top;
        public int right;
        public int bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MONITORINFO
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
    }

    [DllImport("user32.dll", SetLastError = true)]
    static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll")]
    static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll")]
    static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("user32.dll")]
    static extern int GetSystemMetrics(int index);

    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

    [DllImport("user32.dll")]
    static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);

    [DllImport("user32.dll")]
    static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);

    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);

    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", SetLastError = true)]
    static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    static extern bool GetCursorPos(out POINT pt);

    [DllImport("user32.dll")]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    static extern IntPtr DispatchMessage(ref MSG lpMsg);

    static HookProc _kbProc;
    static HookProc _msProc;
    static IntPtr _kbHook = IntPtr.Zero;
    static IntPtr _msHook = IntPtr.Zero;
    static volatile bool _blocking = false;
    static volatile bool _ctrl = false;
    static volatile bool _alt = false;
    static volatile bool _shift = false;
    static volatile int _panicVk = 0;
    static volatile bool _panicCtrl = false;
    static volatile bool _panicAlt = false;
    static volatile bool _panicShift = false;

    static void Emit(string json)
    {
        Console.Out.WriteLine(json);
        Console.Out.Flush();
    }

    static string Escape(string s)
    {
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"");
    }

    static void TrackModifiers(uint vk, bool down)
    {
        if (vk == 0x11 || vk == 0xA2 || vk == 0xA3) _ctrl = down;
        else if (vk == 0x12 || vk == 0xA4 || vk == 0xA5) _alt = down;
        else if (vk == 0x10 || vk == 0xA0 || vk == 0xA1) _shift = down;
    }

    static IntPtr KeyboardHook(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            KBDLLHOOKSTRUCT info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            bool injected = (info.flags & LLKHF_INJECTED) != 0;
            uint msg = (uint)wParam;
            bool down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
            bool up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
            if (!injected && (down || up)) TrackModifiers(info.vkCode, down);
            if (_blocking && !injected)
            {
                if (down && info.vkCode == 0x09)
                {
                    Emit("{\"event\":\"tab\"}");
                }
                else if (down && _panicVk != 0 && info.vkCode == (uint)_panicVk &&
                         _ctrl == _panicCtrl && _alt == _panicAlt && _shift == _panicShift)
                {
                    Emit("{\"event\":\"panic\"}");
                }
                return (IntPtr)1;
            }
        }
        return CallNextHookEx(_kbHook, nCode, wParam, lParam);
    }

    static IntPtr MouseHook(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && _blocking)
        {
            MSLLHOOKSTRUCT info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
            bool injected = (info.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED)) != 0;
            uint msg = (uint)wParam;
            bool blocked =
                msg == WM_LBUTTONDOWN || msg == WM_LBUTTONUP ||
                msg == WM_RBUTTONDOWN || msg == WM_RBUTTONUP ||
                msg == WM_MBUTTONDOWN || msg == WM_MBUTTONUP ||
                msg == WM_MOUSEWHEEL;
            if (!injected && blocked) return (IntPtr)1;
        }
        return CallNextHookEx(_msHook, nCode, wParam, lParam);
    }

    static INPUT Mouse(uint flags, int data)
    {
        INPUT input = new INPUT();
        input.type = INPUT_MOUSE;
        input.u.mi.dwFlags = flags;
        input.u.mi.mouseData = (uint)data;
        return input;
    }

    static void Send(INPUT[] inputs)
    {
        SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    static void MoveTo(int x, int y)
    {
        int width = GetSystemMetrics(0);
        int height = GetSystemMetrics(1);
        if (width <= 1 || height <= 1) return;
        int ax = (int)Math.Round(x * 65535.0 / (width - 1));
        int ay = (int)Math.Round(y * 65535.0 / (height - 1));
        INPUT input = new INPUT();
        input.type = INPUT_MOUSE;
        input.u.mi.dx = ax;
        input.u.mi.dy = ay;
        input.u.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE;
        Send(new INPUT[] { input });
    }

    static void Click(string button)
    {
        if (button == "right")
        {
            Send(new INPUT[] { Mouse(MOUSEEVENTF_RIGHTDOWN, 0), Mouse(MOUSEEVENTF_RIGHTUP, 0) });
        }
        else
        {
            Send(new INPUT[] { Mouse(MOUSEEVENTF_LEFTDOWN, 0), Mouse(MOUSEEVENTF_LEFTUP, 0) });
        }
    }

    static void TypeText(string text)
    {
        foreach (char ch in text)
        {
            INPUT down = new INPUT();
            down.type = INPUT_KEYBOARD;
            down.u.ki.wVk = 0;
            down.u.ki.wScan = ch;
            down.u.ki.dwFlags = KEYEVENTF_UNICODE;

            INPUT up = new INPUT();
            up.type = INPUT_KEYBOARD;
            up.u.ki.wVk = 0;
            up.u.ki.wScan = ch;
            up.u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;

            Send(new INPUT[] { down, up });
            Thread.Sleep(8);
        }
    }

    static void KeyPress(ushort vk)
    {
        INPUT down = new INPUT();
        down.type = INPUT_KEYBOARD;
        down.u.ki.wVk = vk;
        down.u.ki.dwFlags = 0;

        INPUT up = new INPUT();
        up.type = INPUT_KEYBOARD;
        up.u.ki.wVk = vk;
        up.u.ki.dwFlags = KEYEVENTF_KEYUP;

        Send(new INPUT[] { down, up });
    }

    static void Handle(string line)
    {
        string[] parts = line.Trim().Split(new char[] { ' ' }, 3);
        if (parts.Length == 0) return;
        string cmd = parts[0].ToLowerInvariant();

        switch (cmd)
        {
            case "block":
                _blocking = parts.Length > 1 && parts[1].Trim() == "1";
                break;
            case "move":
                if (parts.Length > 2)
                {
                    MoveTo(int.Parse(parts[1]), int.Parse(parts[2]));
                    Emit("{\"event\":\"moved\"}");
                }
                break;
            case "click":
                if (parts.Length > 2)
                {
                    MoveTo(int.Parse(parts[1]), int.Parse(parts[2]));
                    Thread.Sleep(60);
                    Click(parts.Length > 3 ? parts[3].Trim() : "left");
                }
                break;
            case "dblclick":
                if (parts.Length > 2)
                {
                    MoveTo(int.Parse(parts[1]), int.Parse(parts[2]));
                    Thread.Sleep(60);
                    Click("left");
                    Thread.Sleep(80);
                    Click("left");
                }
                break;
            case "type":
                if (parts.Length > 1)
                {
                    string payload = parts.Length > 2 ? parts[1] + " " + parts[2] : parts[1];
                    TypeText(Encoding.UTF8.GetString(Convert.FromBase64String(payload.Trim())));
                }
                break;
            case "key":
                if (parts.Length > 1) KeyPress(ushort.Parse(parts[1]));
                break;
            case "scroll":
                if (parts.Length > 1) Send(new INPUT[] { Mouse(MOUSEEVENTF_WHEEL, int.Parse(parts[1])) });
                break;
            case "setpos":
                bool setOk = SetCursorPos(int.Parse(parts[1]), int.Parse(parts[2]));
                Emit("{\"event\":\"setpos\",\"ok\":" + (setOk ? "true" : "false") + ",\"err\":" + Marshal.GetLastWin32Error() + "}");
                break;
            case "panic":
                if (parts.Length > 1)
                {
                    string[] pv = line.Trim().Split(new char[] { (char)32 });
                    _panicVk = pv.Length > 1 ? int.Parse(pv[1]) : 0;
                    _panicCtrl = pv.Length > 2 && pv[2] == "1";
                    _panicAlt = pv.Length > 3 && pv[3] == "1";
                    _panicShift = pv.Length > 4 && pv[4] == "1";
                }
                break;
            case "where":
                POINT p;
                GetCursorPos(out p);
                Emit("{\"event\":\"pos\",\"x\":" + p.x + ",\"y\":" + p.y + "}");
                break;
            case "quit":
                Environment.Exit(0);
                break;
        }
    }

    static void WatchForeground()
    {
        bool lastFullscreen = false;
        string lastTitle = "";
        Timer timer = new Timer(delegate(object state)
        {
            IntPtr hwnd = GetForegroundWindow();
            if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd)) return;
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid == (uint)Process.GetCurrentProcess().Id) return;

            RECT rect;
            if (!GetWindowRect(hwnd, out rect)) return;

            IntPtr monitor = MonitorFromWindow(hwnd, 2);
            MONITORINFO info = new MONITORINFO();
            info.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
            bool fullscreen = false;
            if (GetMonitorInfo(monitor, ref info))
            {
                int mw = info.rcMonitor.right - info.rcMonitor.left;
                int mh = info.rcMonitor.bottom - info.rcMonitor.top;
                int ww = rect.right - rect.left;
                int wh = rect.bottom - rect.top;
                fullscreen = ww >= mw - 4 && wh >= mh - 4 &&
                             rect.left <= info.rcMonitor.left + 2 && rect.top <= info.rcMonitor.top + 2;
            }

            StringBuilder sb = new StringBuilder(256);
            GetWindowText(hwnd, sb, sb.Capacity);
            string title = sb.ToString();

            if (fullscreen != lastFullscreen || title != lastTitle)
            {
                lastFullscreen = fullscreen;
                lastTitle = title;
                Emit("{\"event\":\"fg\",\"fullscreen\":" + (fullscreen ? "true" : "false") +
                     ",\"title\":\"" + Escape(title) + "\"}");
            }
        }, null, 2000, 2000);
        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            if (line.Trim() == "quit") break;
        }
        timer.Dispose();
    }

    static void Main(string[] args)
    {
        try { Console.OutputEncoding = new UTF8Encoding(false); } catch { }
        if (Array.IndexOf(args, "--watch") >= 0)
        {
            Emit("{\"event\":\"ready\",\"watch\":true}");
            WatchForeground();
            return;
        }
        if (Array.IndexOf(args, "--selftest") >= 0)
        {
            bool simple = SetCursorPos(500, 500);
            Emit("{\"event\":\"selftest\",\"ok\":" + (simple ? "true" : "false") + ",\"err\":" + Marshal.GetLastWin32Error() + "}");
            return;
        }
        bool noHooks = Array.IndexOf(args, "--no-hooks") >= 0;
        if (!noHooks)
        {
            _kbProc = KeyboardHook;
            _msProc = MouseHook;
            IntPtr module = GetModuleHandle(null);
            _kbHook = SetWindowsHookEx(WH_KEYBOARD_LL, _kbProc, module, 0);
            _msHook = SetWindowsHookEx(WH_MOUSE_LL, _msProc, module, 0);
        }

        Emit("{\"event\":\"ready\",\"version\":2,\"keyboard\":" + (_kbHook != IntPtr.Zero ? "true" : "false") +
             ",\"mouse\":" + (_msHook != IntPtr.Zero ? "true" : "false") +
             ",\"pid\":" + Process.GetCurrentProcess().Id + "}");

        Thread reader = new Thread(delegate()
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                try { Handle(line); }
                catch (Exception ex) { Emit("{\"event\":\"error\",\"message\":\"" + Escape(ex.Message) + "\"}"); }
            }
            Environment.Exit(0);
        });
        reader.IsBackground = true;
        reader.Start();

        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
        {
            TranslateMessage(ref msg);
            DispatchMessage(ref msg);
        }

        if (_kbHook != IntPtr.Zero) UnhookWindowsHookEx(_kbHook);
        if (_msHook != IntPtr.Zero) UnhookWindowsHookEx(_msHook);
    }
}
