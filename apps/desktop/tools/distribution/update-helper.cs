using System;
using System.IO;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text.RegularExpressions;
[DataContract] public class UpdatePlan {
  [DataMember] public string directory;
  [DataMember] public string installer;
  [DataMember] public string exe;
  [DataMember] public string hostExe;
  [DataMember] public string version;
  [DataMember] public string sha256;
  [DataMember] public long bytes;
  [DataMember] public int pid;
}
[DataContract] public class UpdateResult {
  [DataMember] public bool success;
  [DataMember] public string version;
  [DataMember] public string error;
}
public class YomniUpdate {
  public static int Main(string[] args) {
    if (args.Length != 1) return 2;
    UpdatePlan plan;
    try { using (var input = File.OpenRead(args[0])) plan = (UpdatePlan)new DataContractJsonSerializer(typeof(UpdatePlan)).ReadObject(input); }
    catch { return 3; }
    string root = Path.GetFullPath(plan.directory), installer = Path.GetFullPath(plan.installer), exe = Path.GetFullPath(plan.exe);
    var result = new UpdateResult { version = plan.version, success = false };
    bool hostExited = false;
    try {
      string name = Path.GetFileName(exe);
      if (!installer.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || (!String.Equals(name, "Yomni.exe", StringComparison.OrdinalIgnoreCase) && !String.Equals(name, "PAL.exe", StringComparison.OrdinalIgnoreCase)) || !Regex.IsMatch(plan.version, @"^\d+\.\d+\.\d+$")) throw new Exception("Invalid update installation path");
      if (new FileInfo(installer).Length != plan.bytes) throw new Exception("Installer size changed");
      string digest;
      using (var algorithm = SHA256.Create()) using (var input = File.OpenRead(installer)) digest = BitConverter.ToString(algorithm.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
      if (digest != plan.sha256) throw new Exception("Installer checksum changed");
      Process host = null;
      try { host = Process.GetProcessById(plan.pid); if (!String.Equals(Path.GetFullPath(host.MainModule.FileName), Path.GetFullPath(plan.hostExe), StringComparison.OrdinalIgnoreCase)) throw new Exception("Update host identity changed"); }
      catch (ArgumentException) { hostExited = true; }
      File.WriteAllText(Path.Combine(root, "helper-ready"), "ready");
      if (host != null) { using (host) { if (!host.WaitForExit(120000)) throw new Exception("Application did not finish shutting down"); } hostExited = true; }
      string target = Path.GetDirectoryName(exe);
      if (target.IndexOf('"') >= 0 || target.IndexOf('\r') >= 0 || target.IndexOf('\n') >= 0) throw new Exception("Invalid installation directory");
      var setupInfo = new ProcessStartInfo(installer, "/S /currentuser /D=" + target) { UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden };
      using (var setup = Process.Start(setupInfo)) { setup.WaitForExit(); if (setup.ExitCode != 0) throw new Exception("Installer failed: " + setup.ExitCode); }
      string metadata = File.ReadAllText(Path.Combine(target, "resources", "app", "package.json"));
      var version = Regex.Match(metadata, "\"version\"\\s*:\\s*\"([^\"]+)\"");
      if (!version.Success || version.Groups[1].Value != plan.version) throw new Exception("Installed version does not match the update");
      result.success = true;
    } catch (Exception error) { result.error = error.Message; }
    using (var output = File.Create(Path.Combine(root, "install-result.json"))) new DataContractJsonSerializer(typeof(UpdateResult)).WriteObject(output, result);
    string restart = Path.Combine(Path.GetDirectoryName(exe), "Yomni.exe");
    if (!File.Exists(restart)) restart = exe;
    if (hostExited && File.Exists(restart)) { try { Process.Start(new ProcessStartInfo(restart) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(restart) }); } catch {} }
    return result.success ? 0 : 1;
  }
}
