#!/usr/bin/env node
/**
 * Builds the Windows launcher that starts the Electron runtime with the
 * sandbox workaround required by Chromium 126 on Windows 11 build 26200+.
 *
 * The Electron executable is renamed to "NVI Hub Runtime.exe"; "NVI Hub.exe"
 * becomes a small native launcher, so the usual double-click still works.
 */
const { execFileSync } = require('child_process')
const { existsSync, renameSync, rmSync } = require('fs')
const path = require('path')

const LAUNCHER_NAME = 'NVI Hub.exe'
const RUNTIME_NAME = 'NVI Hub Runtime.exe'
const SOURCE_PATH = path.join(__dirname, 'win-launcher', 'Program.cs')
const ICON_PATH = path.join(__dirname, '..', 'build', 'icon.ico')

/**
 * A build workspace can carry a low-integrity label (for example when the
 * project is built inside an agent sandbox). Windows then starts the exe at low
 * integrity, and Electron cannot create its profile/lock file in %APPDATA%.
 * Normal desktop executables need the ordinary Medium integrity level.
 */
function setNormalIntegrity(filePath) {
  try {
    execFileSync('icacls.exe', [filePath, '/setintegritylevel', 'Medium'], {
      stdio: 'ignore',
      windowsHide: true
    })
  } catch {
    throw new Error(`Не удалось установить уровень целостности Medium для ${filePath}`)
  }
}

function findCsc() {
  const windowsDir = process.env['WINDIR'] || process.env['SystemRoot'] || 'C:\\Windows'
  const candidates = [
    path.join(windowsDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(windowsDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  ]
  const csc = candidates.find((candidate) => existsSync(candidate))
  if (!csc) {
    throw new Error('Не найден компилятор C# (csc.exe из .NET Framework 4.x), нужный для Windows launcher')
  }
  return csc
}

function installWindowsLauncher(appOutDir) {
  if (process.platform !== 'win32') {
    throw new Error('Windows launcher можно собрать только на Windows')
  }
  if (!existsSync(SOURCE_PATH)) throw new Error(`Не найден исходник launcher: ${SOURCE_PATH}`)
  if (!existsSync(ICON_PATH)) throw new Error(`Не найдена иконка launcher: ${ICON_PATH}`)

  const launcherPath = path.join(appOutDir, LAUNCHER_NAME)
  const runtimePath = path.join(appOutDir, RUNTIME_NAME)

  // Idempotent: after the first packaging pass the runtime already has its own name.
  if (!existsSync(runtimePath)) {
    if (!existsSync(launcherPath)) {
      throw new Error(`Не найден Electron executable для упаковки: ${launcherPath}`)
    }
    renameSync(launcherPath, runtimePath)
  }
  setNormalIntegrity(runtimePath)

  const temporaryLauncher = path.join(appOutDir, '.NVI Hub Launcher.exe')
  rmSync(temporaryLauncher, { force: true })
  try {
    execFileSync(
      findCsc(),
      [
        '/nologo',
        '/target:winexe',
        '/optimize+',
        '/codepage:65001',
        `/win32icon:${ICON_PATH}`,
        '/r:System.dll',
        '/r:System.Windows.Forms.dll',
        `/out:${temporaryLauncher}`,
        SOURCE_PATH
      ],
      { stdio: 'inherit', windowsHide: true }
    )
    rmSync(launcherPath, { force: true })
    renameSync(temporaryLauncher, launcherPath)
  } catch (error) {
    rmSync(temporaryLauncher, { force: true })
    throw error
  }
  setNormalIntegrity(launcherPath)

  return launcherPath
}

module.exports = { installWindowsLauncher, LAUNCHER_NAME, RUNTIME_NAME }

if (require.main === module) {
  try {
    const appOutDir = process.argv[2]
      ? path.resolve(process.argv[2])
      : path.join(__dirname, '..', 'dist', 'win-unpacked')
    console.log(`Windows launcher готов: ${installWindowsLauncher(appOutDir)}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
