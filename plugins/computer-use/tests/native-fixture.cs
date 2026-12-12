using System;
using System.Drawing;
using System.IO;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Forms;
class YomniComputerUseFixture {
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr order, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr info);
  [STAThread]
  static void Main(string[] args) {
    if (args.Length == 3 && args[0] == "--snapshot-shortcut") {
      var handle = new IntPtr(long.Parse(args[2]));
      uint targetPid;
      GetWindowThreadProcessId(handle, out targetPid);
      if (handle == IntPtr.Zero || targetPid != uint.Parse(args[1])) {
        Environment.ExitCode = 3;
        return;
      }
      SetProcessDPIAware();
      var cursor = Cursor.Position;
      try {
        SetForegroundWindow(handle);
        if (GetForegroundWindow() != handle) {
          // Click only the blank client area of our own fixture after a fresh hit test.
          SetWindowPos(handle, new IntPtr(-1),0,0,0,0,0x13);
          var point = new Point(12,12);
          if (!ClientToScreen(handle, ref point)) { Environment.ExitCode = 4; return; }
          Cursor.Position = point;
          uint underPointer;
          GetWindowThreadProcessId(WindowFromPoint(Cursor.Position), out underPointer);
          if (underPointer != targetPid) { Environment.ExitCode = 5; return; }
          mouse_event(2,0,0,0,UIntPtr.Zero);
          mouse_event(4,0,0,0,UIntPtr.Zero);
          for (int wait = 0; wait < 20 && GetForegroundWindow() != handle; wait++)
            System.Threading.Thread.Sleep(50);
        }
        if (GetForegroundWindow() != handle) { Environment.ExitCode = 6; return; }
        SendKeys.SendWait("^+{F9}");
      } finally {
        SetWindowPos(handle,new IntPtr(-2),0,0,0,0,0x13);
        Cursor.Position = cursor;
      }
      return;
    }
    SetProcessDPIAware();
    var form = new Form { Text = "Yomni Computer Use Test " + Process.GetCurrentProcess().Id, Size = new Size(520,250), StartPosition = FormStartPosition.CenterScreen };
    var input = new TextBox { AccessibleName = "Test input", Location = new Point(24,28), Size = new Size(450,30) };
    var apply = new Button { Text = "Apply", AccessibleName = "Apply", Location = new Point(24,80), Size = new Size(120,36) };
    var result = new TextBox { Text = "Waiting", AccessibleName = "Result", ReadOnly = true, Location = new Point(24,140), Size = new Size(450,40) };
    apply.Click += (s,e) => result.Text = "Result: " + input.Text;
    form.Controls.AddRange(new Control[] {input,apply,result});
    form.Shown += (s,e) => {
      ShowWindow(form.Handle, 4);
      if (args.Length == 2) File.WriteAllText(args[1], form.Handle.ToInt64().ToString());
      File.WriteAllText(args[0], Process.GetCurrentProcess().Id.ToString());
    };
    Application.Run(form);
  }
}
