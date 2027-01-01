import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
// FolderBrowserDialog n'affiche que l'ancienne arborescence sous Windows PowerShell 5.1. IFileOpenDialog ouvre la
// fenêtre de l'Explorateur, avec sa barre d'adresse. L'ordre des méthodes COM est imposé par Windows (shobjidl_core.h).
const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellItem {
  void BindToHandler(); void GetParent();
  void GetDisplayName(uint form, [MarshalAs(UnmanagedType.LPWStr)] out string name);
}
[ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFileDialog {
  [PreserveSig] int Show(IntPtr owner);
  void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise();
  void SetOptions(uint options); void GetOptions(out uint options);
  void SetDefaultFolder(); void SetFolder(IShellItem folder); void GetFolder(); void GetCurrentSelection();
  void SetFileName(); void GetFileName(); void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
  void SetOkButtonLabel(); void SetFileNameLabel(); void GetResult(out IShellItem item);
}
public static class FolderPicker {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr context, [In] ref Guid id, out IShellItem item);
  public static string Pick(IntPtr owner, string title, string start) {
    var dialog = (IFileDialog)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")));
    try {
      uint options;
      dialog.GetOptions(out options);
      dialog.SetOptions(options | 0x20 | 0x40 | 0x800); // PICKFOLDERS, FORCEFILESYSTEM, PATHMUSTEXIST
      dialog.SetTitle(title);
      IShellItem item;
      try {
        var id = typeof(IShellItem).GUID;
        SHCreateItemFromParsingName(start, IntPtr.Zero, ref id, out item);
        dialog.SetFolder(item);
      } catch (Exception) { } // Le dossier de départ n'est qu'une commodité.
      int status = dialog.Show(owner);
      if (status == unchecked((int)0x800704C7)) return null; // Annulation
      Marshal.ThrowExceptionForHR(status);
      dialog.GetResult(out item);
      string path;
      item.GetDisplayName(0x80058000, out path); // FILESYSPATH
      return path;
    } finally { Marshal.FinalReleaseComObject(dialog); }
  }
}
'@
[System.Windows.Forms.Application]::EnableVisualStyles()
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$owner = New-Object System.Windows.Forms.Form
$owner.ShowInTaskbar = $false
$owner.Opacity = 0
$owner.TopMost = $true
try {
  $owner.Show()
  $owner.Activate()
  $selectedPath = [FolderPicker]::Pick($owner.Handle, 'Orcheflow - Choisir un dossier de projet de confiance', (Get-Location).ProviderPath)
} finally {
  $owner.Dispose()
}
ConvertTo-Json -Compress -InputObject @{ path = $selectedPath }
`;

export async function pickWindowsFolder(signal: AbortSignal): Promise<string | undefined> {
  const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // The host runs fixed code. No request values are interpolated into PowerShell.
  const { stdout } = await execute(shell, [
    "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64"),
  ], { encoding: "utf8", windowsHide: true, signal, timeout: 180_000, maxBuffer: 16_384 });
  const result: { path?: unknown } = JSON.parse(stdout);
  if (result.path === null) return undefined;
  if (typeof result.path === "string" && result.path) return result.path;
  throw new Error("Le sélecteur Windows n’a pas renvoyé un dossier valide.");
}
