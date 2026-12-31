import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Orcheflow - Choisir un dossier de projet de confiance'
$dialog.RootFolder = [Environment+SpecialFolder]::MyComputer
$dialog.SelectedPath = (Get-Location).Path
$dialog.ShowNewFolderButton = $false
$owner = New-Object System.Windows.Forms.Form
$owner.ShowInTaskbar = $false
$owner.Opacity = 0
$owner.TopMost = $true
$selectedPath = $null
try {
  $owner.Show()
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    $selectedPath = $dialog.SelectedPath
  }
} finally {
  $dialog.Dispose()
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
