using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;

// Old PAL update helpers restart PAL.exe after installing the renamed product.
// Keep a tiny launcher, rather than a second Electron application or profile.
public static class LegacyYomniLauncher {
  private static string Quote(string value) {
    var result = new StringBuilder("\"");
    int slashes = 0;
    foreach (char c in value) {
      if (c == '\\') { slashes++; continue; }
      result.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
      result.Append(c);
      slashes = 0;
    }
    result.Append('\\', slashes * 2);
    return result.Append('"').ToString();
  }
  public static int Main(string[] args) {
    string directory = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
    string target = Path.Combine(directory, "Yomni.exe");
    if (!File.Exists(target)) return 2;
    try {
      var arguments = new string[args.Length];
      for (int i = 0; i < args.Length; i++) arguments[i] = Quote(args[i]);
      Process.Start(new ProcessStartInfo(target, String.Join(" ", arguments)) {
        UseShellExecute = false, WorkingDirectory = directory
      });
      return 0;
    } catch { return 1; }
  }
}
