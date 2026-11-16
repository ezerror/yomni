import { dirname, extname, isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { fileCommand } from "./files";

export type DefaultApplication = { name: string; icon?: string };

// Shell associations include the user's default application choice.
const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class FileAssociation {
  [DllImport("shlwapi.dll", CharSet=CharSet.Unicode)]
  static extern uint AssocQueryString(uint flags, uint kind, string extension, string verb, StringBuilder output, ref uint size);
  public static string Query(uint kind, string extension) {
    uint size = 32768;
    var output = new StringBuilder((int)size);
    return AssocQueryString(0, kind, extension, null, output, ref size) == 0 ? output.ToString() : null;
  }
}
'@
$extension = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__EXTENSION__'))
$name = [FileAssociation]::Query(4, $extension)
$exe = [FileAssociation]::Query(2, $extension)
if (!$name) { '{}' ; exit }
$result = @{name=$name}
if ($exe -and [IO.File]::Exists($exe) -and ([IO.Path]::GetFileName($exe) -notmatch '^(rundll32|ApplicationFrameHost)\.exe$')) {
  $icon = $null; $bitmap = $null; $stream = $null
  try {
    $icon = [Drawing.Icon]::ExtractAssociatedIcon($exe)
    if ($icon) {
      $bitmap = $icon.ToBitmap()
      $stream = New-Object IO.MemoryStream
      $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
      $result.icon = 'data:image/png;base64,' + [Convert]::ToBase64String($stream.ToArray())
    }
  } catch {} finally {
    if ($stream) { $stream.Dispose() }
    if ($bitmap) { $bitmap.Dispose() }
    if ($icon) { $icon.Dispose() }
  }
}
$result | ConvertTo-Json -Compress
`;

export async function defaultApplication(
  path: string,
  signal: AbortSignal,
): Promise<DefaultApplication | undefined> {
  if (process.platform !== "win32" || isRemotePath(path)) return;
  const extension = extname(path);
  if (!extension || extension.length > 128) return;
  const encoded = Buffer.from(
    script.replace("__EXTENSION__", Buffer.from(extension).toString("base64")),
    "utf16le",
  ).toString("base64");
  const resource = await fileCommand("yomni.process.start", {
    mode: "pipe",
    lifetime: "request",
    executable: "powershell.exe",
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    cwd: dirname(path),
    timeoutMs: 4000,
    maxBufferChars: 256 * 1024,
  });
  let cursor = 0, output = "", error = "";
  try {
    for (;;) {
      signal.throwIfAborted();
      const response = await fileCommand("yomni.process.read", {
        processId: resource.processId, cursor, maxChars: 65536, waitMs: 500,
      });
      cursor = response.nextCursor;
      if (response.lostOutput) throw new Error("Default application query output lost");
      for (const chunk of response.chunks)
        if (chunk.stream === "stdout") output += chunk.data;
        else error += chunk.data;
      if (output.length + error.length > 256 * 1024)
        throw new Error("Default application query output exceeded limit");
      if (response.status !== "exited" || response.hasMore) continue;
      if (response.exit?.code !== 0)
        throw new Error(error.trim() || "Default application query process failed");
      const value = JSON.parse(output.trim());
      if (typeof value.name !== "string" || !value.name.trim()) return;
      return {
        name: value.name.slice(0, 200),
        ...(typeof value.icon === "string" &&
        /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value.icon)
          ? { icon: value.icon } : {}),
      };
    }
  } finally {
    await fileCommand("yomni.process.release", { processId: resource.processId }).catch(() => {});
  }
}
