import { dirname, extname, isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { fileCommand } from "./files";

export type OpenWithApplication = { id: string; label: string; icon?: string };

// Use Shell handlers so packaged applications and DelegateExecute registrations work too.
const source = String.raw`
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class OpenWithShell {
  [ComImport, Guid("973810ae-9599-4b88-9e4d-6ee98c9552da"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IEnumAssocHandlers {
    [PreserveSig] int Next(uint count, out IAssocHandler handler, out uint fetched);
  }
  [ComImport, Guid("f04061ac-1659-4a3f-a954-775aa57fc083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAssocHandler {
    void GetName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetUIName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetIconLocation([MarshalAs(UnmanagedType.LPWStr)] out string path, out int index);
    [PreserveSig] int IsRecommended();
    void MakeDefault([MarshalAs(UnmanagedType.LPWStr)] string description);
    void Invoke(IDataObject data);
    void CreateInvoker(IDataObject data, out object invoker);
  }
  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IBindCtx context, ref Guid handler, ref Guid iid, out IDataObject data);
  }
  [DllImport("shell32.dll", CharSet=CharSet.Unicode, PreserveSig=false)]
  static extern void SHAssocEnumHandlers(string extension, uint filter, out IEnumAssocHandlers handlers);
  [DllImport("shell32.dll", CharSet=CharSet.Unicode, PreserveSig=false)]
  static extern void SHCreateItemFromParsingName(string path, IBindCtx context, ref Guid iid, out IShellItem item);
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
  static extern uint ExtractIconEx(string path, int index, out IntPtr large, out IntPtr small, uint count);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
  public class App { public string id; public string label; public string icon; }
  public static App[] Read(string extension, string selected, string path) {
    if (String.IsNullOrEmpty(selected)) selected = null;
    IEnumAssocHandlers handlers;
    SHAssocEnumHandlers(extension, 1, out handlers);
    var apps = new List<App>();
    try {
      IAssocHandler handler; uint fetched;
      while (apps.Count < 64 && handlers.Next(1, out handler, out fetched) == 0 && fetched == 1) {
        try {
          string id, label;
          handler.GetName(out id); handler.GetUIName(out label);
          if (selected != null && id == selected) {
            var iid = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"); IShellItem item;
            SHCreateItemFromParsingName(path, null, ref iid, out item);
            IDataObject data = null;
            try {
              var bhid = new Guid("b8c0bd9f-ed24-455c-83e6-d5390c4fe8c4");
              var dataIid = new Guid("0000010e-0000-0000-c000-000000000046");
              item.BindToHandler(null, ref bhid, ref dataIid, out data);
              handler.Invoke(data);
              return new App[0];
            } finally {
              if (data != null) Marshal.ReleaseComObject(data);
              Marshal.ReleaseComObject(item);
            }
          }
          var app = new App { id=id, label=label };
          if (selected == null) {
            IntPtr large=IntPtr.Zero, small=IntPtr.Zero;
            try {
              string iconPath; int index; handler.GetIconLocation(out iconPath, out index);
              ExtractIconEx(Environment.ExpandEnvironmentVariables(iconPath), index, out large, out small, 1);
              if (small != IntPtr.Zero) {
                using (var icon = System.Drawing.Icon.FromHandle(small))
                using (var bitmap = icon.ToBitmap())
                using (var stream = new System.IO.MemoryStream()) {
                  bitmap.Save(stream, System.Drawing.Imaging.ImageFormat.Png);
                  app.icon = "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
                }
              }
            } catch {} finally {
              if (large != IntPtr.Zero) DestroyIcon(large);
              if (small != IntPtr.Zero) DestroyIcon(small);
            }
          }
          apps.Add(app);
        } catch { if (selected != null) throw; } finally { Marshal.ReleaseComObject(handler); }
      }
      if (selected != null) throw new Exception("Selected application is no longer registered");
      return apps.ToArray();
    } finally { Marshal.ReleaseComObject(handlers); }
  }
}
`;

export async function windowsOpenWith(
  path: string,
  signal: AbortSignal,
  selected?: string,
): Promise<OpenWithApplication[]> {
  if (process.platform !== "win32" || isRemotePath(path)) return [];
  const input = Buffer.from(
    JSON.stringify({
      path,
      extension: extname(path),
      selected: selected ?? null,
    }),
  ).toString("base64");
  const script = `$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)\nAdd-Type -AssemblyName System.Drawing\nAdd-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'\n${source}\n'@\n$value=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${input}')) | ConvertFrom-Json\n$apps=@([OpenWithShell]::Read($value.extension,$value.selected,$value.path))\nConvertTo-Json -InputObject $apps -Compress -Depth 3`;
  const resource = await fileCommand("yomni.process.start", {
    mode: "pipe",
    lifetime: "request",
    executable: "powershell.exe",
    args: [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    cwd: dirname(path),
    timeoutMs: 4000,
    maxBufferChars: 512 * 1024,
  });
  let cursor = 0,
    output = "",
    error = "";
  try {
    for (;;) {
      signal.throwIfAborted();
      const result = await fileCommand("yomni.process.read", {
        processId: resource.processId,
        cursor,
        maxChars: 65536,
        waitMs: 500,
      });
      cursor = result.nextCursor;
      if (result.lostOutput) throw new Error("Open with query output lost");
      for (const chunk of result.chunks)
        if (chunk.stream === "stdout") output += chunk.data;
        else error += chunk.data;
      if (output.length + error.length > 512 * 1024)
        throw new Error("Open with output limit exceeded");
      if (result.status !== "exited" || result.hasMore) continue;
      if (result.exit?.code !== 0)
        throw new Error(error.trim() || "Open with query failed");
      const apps: OpenWithApplication[] = JSON.parse(output);
      return apps
        .filter(
          (app) => typeof app.id === "string" && typeof app.label === "string",
        )
        .map((app) => ({
          id: app.id,
          label: app.label,
          ...(app.icon &&
          /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(app.icon)
            ? { icon: app.icon }
            : {}),
        }));
    }
  } finally {
    await fileCommand("yomni.process.release", {
      processId: resource.processId,
    }).catch(() => {});
  }
}
