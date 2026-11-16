using System;
using System.Drawing;
using System.IO;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Forms;
class YomniComputerUseFixture {
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [STAThread]
  static void Main(string[] args) {
    SetProcessDPIAware();
    var form = new Form { Text = "Yomni Computer Use Test " + Process.GetCurrentProcess().Id, Size = new Size(520,250), StartPosition = FormStartPosition.CenterScreen };
    var input = new TextBox { AccessibleName = "Test input", Location = new Point(24,28), Size = new Size(450,30) };
    var apply = new Button { Text = "Apply", AccessibleName = "Apply", Location = new Point(24,80), Size = new Size(120,36) };
    var result = new TextBox { Text = "Waiting", AccessibleName = "Result", ReadOnly = true, Location = new Point(24,140), Size = new Size(450,40) };
    apply.Click += (s,e) => result.Text = "Result: " + input.Text;
    form.Controls.AddRange(new Control[] {input,apply,result});
    form.Shown += (s,e) => { ShowWindow(form.Handle, 4); File.WriteAllText(args[0], Process.GetCurrentProcess().Id.ToString()); };
    Application.Run(form);
  }
}
