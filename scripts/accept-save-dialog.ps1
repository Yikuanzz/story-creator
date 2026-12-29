param(
    [Parameter(Mandatory=$true)][int]$ProcessId,
    [Parameter(Mandatory=$true)][string]$Path
)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class TestWindows {
    private delegate bool Callback(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Callback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, Callback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hwnd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr w, string text);
    [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
    public static IntPtr[] ForProcess(uint processId) {
        var handles = new List<IntPtr>();
        EnumWindows((hwnd, data) => {
            uint id;
            GetWindowThreadProcessId(hwnd, out id);
            if (id == processId) handles.Add(hwnd);
            return true;
        }, IntPtr.Zero);
        return handles.ToArray();
    }
    public static IntPtr[] Children(IntPtr parent) {
        var handles = new List<IntPtr>();
        EnumChildWindows(parent, (hwnd, data) => { handles.Add(hwnd); return true; }, IntPtr.Zero);
        return handles.ToArray();
    }
    public static string Title(IntPtr hwnd) {
        var s = new StringBuilder(256); GetWindowText(hwnd, s, s.Capacity); return s.ToString();
    }
    public static string Class(IntPtr hwnd) {
        var s = new StringBuilder(128); GetClassName(hwnd, s, s.Capacity); return s.ToString();
    }
    public static void SetText(IntPtr hwnd, string text) { SendMessage(hwnd, 0x000C, IntPtr.Zero, text); }
    public static void Click(IntPtr hwnd) { SendMessage(hwnd, 0x00F5, IntPtr.Zero, IntPtr.Zero); }
}
'@
$deadline = (Get-Date).AddSeconds(20)
$observed = @()
while ((Get-Date) -lt $deadline) {
    foreach ($window in [TestWindows]::ForProcess($ProcessId)) {
        if ([TestWindows]::Title($window) -ne "导出正文") { continue }
        $children = [TestWindows]::Children($window)
        $observed = @($children | ForEach-Object { "$([TestWindows]::Class($_)):$([TestWindows]::GetDlgCtrlID($_))" })
        $fileName = [IntPtr]::Zero
        $save = [IntPtr]::Zero
        foreach ($child in $children) {
            $class = [TestWindows]::Class($child)
            $id = [TestWindows]::GetDlgCtrlID($child)
            if ($class -eq "Edit" -and ($id -eq 1001 -or $id -eq 1152)) { $fileName = $child }
            if ($class -eq "Button" -and $id -eq 1) { $save = $child }
        }
        if ($fileName -ne [IntPtr]::Zero -and $save -ne [IntPtr]::Zero) {
            [TestWindows]::SetText($fileName, $Path)
            [TestWindows]::Click($save)
            exit 0
        }
    }
    Start-Sleep -Milliseconds 250
}
throw "未找到测试保存对话框控件。控件类型和编号 $($observed -join ', ')"
