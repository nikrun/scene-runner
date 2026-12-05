import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function findOnPath(cmd) {
  try {
    const locator = process.platform === 'win32' ? 'where.exe' : 'which'
    const out = execFileSync(locator, [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    const first = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean)
    return first && fs.existsSync(first) ? first : null
  } catch {
    return null
  }
}

export function resolveVsCodeExecutable() {
  if (process.env.SCENE_RUNNER_VSCODE && fs.existsSync(process.env.SCENE_RUNNER_VSCODE)) {
    return process.env.SCENE_RUNNER_VSCODE
  }

  const candidates = []
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
    candidates.push(
      path.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe'),
      path.join(programFiles, 'Microsoft VS Code', 'Code.exe')
    )
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Visual Studio Code.app/Contents/MacOS/Electron')
  } else {
    candidates.push('/usr/share/code/code', '/usr/bin/code')
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }

  throw new Error(
    'Could not locate VS Code executable. Set SCENE_RUNNER_VSCODE to the path of Code.exe / code.'
  )
}

export function resolveFfmpegExecutable(packageRoot) {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH
  }

  const onPath = findOnPath(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  if (onPath) return onPath

  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const candidates = [
    path.join(packageRoot, 'node_modules', '@ffmpeg-installer', `${process.platform}-${process.arch}`, exeName),
    path.join(packageRoot, 'node_modules', '@ffmpeg-installer', 'win32-x64', 'ffmpeg.exe'),
    path.join(packageRoot, 'node_modules', 'ffmpeg-static', exeName)
  ]

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }

  throw new Error(
    'Could not locate ffmpeg binary. Install ffmpeg on PATH, set FFMPEG_PATH, or install @ffmpeg-installer/win32-x64 in scene-runner.'
  )
}

export function resolveShellProfile() {
  if (process.platform === 'win32') {
    const pwsh = findOnPath('pwsh.exe') || findOnPath('powershell.exe') || 'powershell.exe'
    return {
      profileKey: 'terminal.integrated.profiles.windows',
      defaultKey: 'terminal.integrated.defaultProfile.windows',
      envKey: 'terminal.integrated.env.windows',
      name: 'SceneShell',
      profile: {
        path: pwsh,
        args: [
          '-NoLogo',
          '-NoProfile',
          '-NoExit',
          '-Command',
          '$ProgressPreference = "SilentlyContinue"; function prompt { [char]27 + "[38;5;39m" + [char]36 + [char]27 + "[0m " }; Clear-Host'
        ]
      },
      env: {}
    }
  }

  const bash = findOnPath('bash') || '/bin/bash'
  const osKey = process.platform === 'darwin' ? 'osx' : 'linux'
  return {
    profileKey: `terminal.integrated.profiles.${osKey}`,
    defaultKey: `terminal.integrated.defaultProfile.${osKey}`,
    envKey: `terminal.integrated.env.${osKey}`,
    name: 'SceneShell',
    profile: {
      path: bash,
      args: ['--norc', '--noprofile']
    },
    env: {
      PS1: '\\[\\e[38;5;39m\\]$\\[\\e[0m\\] '
    }
  }
}
