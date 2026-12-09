import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { _electron as electron } from 'playwright-core'
import { encodeRecording } from './encoder.mjs'
import {
  resolveFfmpegExecutable,
  resolveShellProfile,
  resolveVsCodeExecutable
} from './paths.mjs'

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function buildOutputBase(scene, themeKey, customName) {
  const base = customName || scene.id
  const useSuffix =
    typeof scene.themeSuffix === 'boolean' ? scene.themeSuffix : scene.themes.length > 1
  return useSuffix ? `${base}-${themeKey}` : base
}

async function runCommandPalette(window, commandText, waitMs = 300) {
  await window.keyboard.press('F1')
  await sleep(250)
  await window.keyboard.type(commandText, { delay: 18 })
  await sleep(250)
  await window.keyboard.press('Enter')
  if (waitMs > 0) await sleep(waitMs)
}

async function ensureSidebar(window, visible) {
  const sidebar = window.locator('.part.sidebar')
  const currentlyVisible = await sidebar.isVisible().catch(() => false)
  if (currentlyVisible !== visible) {
    await window.keyboard.press('Control+B')
    await sleep(300)
  }
}

async function resizeSidebar(window, targetWidth) {
  const sidebar = window.locator('.part.sidebar')
  const box = await sidebar.boundingBox().catch(() => null)
  if (!box) return

  const clamped = Math.max(170, Math.round(targetWidth))
  if (Math.abs(box.width - clamped) <= 2) return

  const edgeX = box.x + box.width
  const y = box.y + Math.round(box.height / 2)
  const sashX = await window
    .evaluate((targetX) => {
      let bestX = null
      let bestDist = Infinity
      for (const el of document.querySelectorAll('.monaco-sash.vertical')) {
        const r = el.getBoundingClientRect()
        if (r.height < 100) continue
        const cx = r.left + r.width / 2
        const dist = Math.abs(cx - targetX)
        if (dist < bestDist) {
          bestDist = dist
          bestX = cx
        }
      }
      return bestDist <= 12 ? bestX : null
    }, edgeX)
    .catch(() => null)

  const startX = sashX ?? edgeX
  await window.mouse.move(startX, y)
  await window.mouse.down()
  await window.mouse.move(box.x + clamped, y, { steps: 10 })
  await window.mouse.up()
  await sleep(250)
}

async function computeCropRect(window, cropConfig, regionOverride) {
  const region = regionOverride || cropConfig.region || 'workbench'
  const vp = window.viewportSize() || { width: 1080, height: 600 }

  let baseX = 0
  let baseY = 0

  if (region === 'workbench') {
    const sidebar = window.locator('.part.sidebar')
    const sidebarVisible = await sidebar.isVisible().catch(() => false)
    const sidebarBox = sidebarVisible ? await sidebar.boundingBox() : null
    const editorBox = await window.locator('.part.editor').boundingBox()
    baseX = sidebarBox ? sidebarBox.x : (editorBox?.x ?? 48)
    baseY = editorBox?.y ?? 35
  } else if (region === 'editor') {
    const editorBox = await window.locator('.part.editor').boundingBox()
    baseX = editorBox?.x ?? 48
    baseY = editorBox?.y ?? 35
  } else if (region === 'terminal') {
    const selector = cropConfig.includeHeader
      ? '.part.panel'
      : '.part.panel .terminal-outer-container, .part.panel .xterm'
    const box = await window.locator(selector).first().boundingBox()
    baseX = box?.x ?? 48
    baseY = box?.y ?? 35
  }

  const x = Math.max(0, Math.round(baseX + (cropConfig.offsetX || 0)))
  const y = Math.max(0, Math.round(baseY + (cropConfig.offsetY || 0)))
  const width = Math.max(100, Math.min(cropConfig.width || 854, vp.width - x))
  const height = Math.max(80, Math.min(cropConfig.height || 354, vp.height - y))

  return { x, y, width, height }
}

async function findSymbolPoint(window, text, occurrence = 1) {
  return await window.evaluate(
    ({ targetText, targetOcc }) => {
      const lines = Array.from(document.querySelectorAll('.monaco-editor .view-line'))
      let seen = 0
      for (const line of lines) {
        if (!line.textContent || !line.textContent.includes(targetText)) continue
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
        let node
        while ((node = walker.nextNode())) {
          let searchFrom = 0
          while (true) {
            const idx = node.textContent?.indexOf(targetText, searchFrom) ?? -1
            if (idx < 0) break
            seen += 1
            if (seen === targetOcc) {
              const range = document.createRange()
              const startOffset = Math.min(idx + 1, node.textContent.length - 1)
              const endOffset = Math.min(idx + Math.max(2, targetText.length - 1), node.textContent.length)
              range.setStart(node, startOffset)
              range.setEnd(node, endOffset)
              const rect = range.getBoundingClientRect()
              if (rect.width > 0 && rect.height > 0) {
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
              }
            }
            searchFrom = idx + targetText.length
          }
        }
      }
      return null
    },
    { targetText: text, targetOcc: occurrence }
  )
}

async function scrollPointIntoCropBand(window, getYFn, cropRect) {
  const editorBox = await window.locator('.monaco-editor .view-lines').first().boundingBox()
  if (!editorBox) return

  const minY = cropRect.y + 85
  const maxY = cropRect.y + cropRect.height - 55
  const idealY = cropRect.y + Math.round(cropRect.height * 0.56)

  for (let attempt = 0; attempt < 4; attempt++) {
    const y = await getYFn()
    if (y === null) return
    if (y >= minY && y <= maxY) return
    const deltaY = Math.round(y - idealY)
    await window.mouse.move(editorBox.x + editorBox.width / 2, editorBox.y + editorBox.height / 2)
    await window.mouse.wheel(0, deltaY)
    await sleep(250)
  }
}

async function runSceneForTheme(scene, themeKey, packageRoot, ffmpegPath) {
  const codeExe = resolveVsCodeExecutable()
  const shell = resolveShellProfile()
  const colorTheme = scene.themeMap?.[themeKey] || themeKey

  const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), `nikrun-scene-${scene.id}-${themeKey}-`))
  const userDataDir = path.join(runRoot, 'user-data')
  const extensionsDir = path.join(runRoot, 'extensions')
  const settingsDir = path.join(userDataDir, 'User')
  const framesDir = path.join(runRoot, 'frames')

  fs.mkdirSync(settingsDir, { recursive: true })
  fs.mkdirSync(extensionsDir, { recursive: true })
  fs.mkdirSync(framesDir, { recursive: true })
  fs.mkdirSync(scene.outputDir, { recursive: true })
  for (const extra of scene.extraCrops || []) {
    fs.mkdirSync(extra.outputDir, { recursive: true })
  }

  if (scene.isolatedNikrunHome) {
    fs.rmSync(scene.isolatedNikrunHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    fs.mkdirSync(scene.isolatedNikrunHome, { recursive: true })
  }

  const shellEnv = {
    ...(shell.env || {}),
    ...(scene.env || {}),
    ...(scene.isolatedNikrunHome ? { NIKRUN_HOME: scene.isolatedNikrunHome } : {})
  }

  const settings = {
    'workbench.colorTheme': colorTheme,
    'workbench.startupEditor': 'none',
    'workbench.tips.enabled': false,
    'workbench.welcomePage.walkthroughs.openOnInstall': false,
    'workbench.secondarySideBar.defaultVisibility': 'hidden',
    'workbench.layoutControl.enabled': false,
    'workbench.editor.enablePreview': false,
    'window.menuBarVisibility': 'hidden',
    'window.commandCenter': false,
    'chat.commandCenter.enabled': false,
    'editor.minimap.enabled': false,
    'editor.fontSize': 14,
    'editor.lineHeight': 22,
    'terminal.integrated.fontSize': 13,
    'terminal.integrated.gpuAcceleration': 'off',
    [shell.profileKey]: {
      [shell.name]: shell.profile
    },
    [shell.defaultKey]: shell.name,
    [shell.envKey]: shellEnv,
    'security.workspace.trust.enabled': false,
    'extensions.ignoreRecommendations': true,
    'git.enabled': false,
    'update.mode': 'none',
    'telemetry.telemetryLevel': 'off',
    ...(scene.settings || {})
  }

  fs.writeFileSync(path.join(settingsDir, 'settings.json'), JSON.stringify(settings, null, 2), 'utf8')

  const cleanEnv = { ...process.env, ...(scene.env || {}) }
  delete cleanEnv.ELECTRON_RUN_AS_NODE
  if (scene.isolatedNikrunHome) {
    cleanEnv.NIKRUN_HOME = scene.isolatedNikrunHome
  }

  const args = [
    `--user-data-dir=${userDataDir}`,
    `--extensions-dir=${extensionsDir}`,
    '--new-window',
    '--disable-workspace-trust',
    '--skip-welcome',
    '--skip-release-notes',
    '--disable-updates'
  ]
  if (scene.extensionDevPath) {
    args.push(`--extensionDevelopmentPath=${scene.extensionDevPath}`)
  }
  args.push(scene.workspace)

  const winWidth = scene.window?.width || 1080
  const winHeight = scene.window?.height || 600

  let electronApp
  let activeRecording = null
  const createdOutputs = []

  try {
    electronApp = await electron.launch({
      executablePath: codeExe,
      env: cleanEnv,
      args
    })

    const window = await electronApp.firstWindow()
    await electronApp.evaluate(
      ({ BrowserWindow }, { w, h }) => {
        const win = BrowserWindow.getAllWindows()[0]
        if (win) {
          win.setContentSize(w, h)
          win.center()
        }
      },
      { w: winWidth, h: winHeight }
    )
    await window.setViewportSize({ width: winWidth, height: winHeight })

    await window.locator('.monaco-workbench').waitFor({ state: 'visible', timeout: 25000 })
    await sleep(1200)
    await window.keyboard.press('Escape')

    if (scene.sidebar === false) {
      await ensureSidebar(window, false)
    } else if (typeof scene.sidebarWidth === 'number') {
      await resizeSidebar(window, scene.sidebarWidth)
    }

    for (const step of scene.steps) {
      switch (step.action) {
        case 'toggleSidebar': {
          await ensureSidebar(window, Boolean(step.visible))
          break
        }

        case 'openFile': {
          await window.locator('.monaco-workbench').click({ position: { x: 400, y: 200 } }).catch(() => {})
          await window.keyboard.press('Control+P')
          const quickInput = window.locator('.quick-input-box input').first()
          await quickInput.waitFor({ state: 'visible', timeout: 8000 })
          await quickInput.fill(step.path)
          await window.locator('.quick-input-list .monaco-list-row').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {})
          await sleep(200)
          await window.keyboard.press('Enter')
          await window.locator('.monaco-editor .view-lines').first().waitFor({ state: 'visible', timeout: 15000 })
          await sleep(350)
          if (step.line) {
            await window.keyboard.press('Control+G')
            await sleep(200)
            await window.keyboard.type(String(step.line), { delay: 20 })
            await window.keyboard.press('Enter')
            await sleep(300)
            const cropRect = await computeCropRect(window, scene.crop)
            await scrollPointIntoCropBand(
              window,
              async () =>
                window.evaluate(() => {
                  const cur = document.querySelector('.monaco-editor .cursor')
                  if (!cur) return null
                  const rect = cur.getBoundingClientRect()
                  return rect.height > 0 ? rect.top + rect.height / 2 : null
                }),
              cropRect
            )
          }
          if (step.waitMs) await sleep(step.waitMs)
          break
        }

        case 'gotoLine': {
          await window.keyboard.press('Control+G')
          await sleep(200)
          await window.keyboard.type(String(step.line), { delay: 20 })
          await window.keyboard.press('Enter')
          await sleep(300)
          const cropRect = await computeCropRect(window, scene.crop)
          await scrollPointIntoCropBand(
            window,
            async () =>
              window.evaluate(() => {
                const cur = document.querySelector('.monaco-editor .cursor')
                if (!cur) return null
                const rect = cur.getBoundingClientRect()
                return rect.height > 0 ? rect.top + rect.height / 2 : null
              }),
            cropRect
          )
          if (step.waitMs) await sleep(step.waitMs)
          break
        }

        case 'waitForLsp': {
          const timeoutMs = step.timeoutMs ?? 10000
          const settleMs = step.settleMs ?? 1200
          try {
            await window
              .locator('.statusbar-item')
              .filter({ hasText: /FPC|nik/i })
              .first()
              .waitFor({ state: 'visible', timeout: timeoutMs })
          } catch {
            // Continue gracefully if status bar text differs or extension already loaded
          }
          if (settleMs > 0) await sleep(settleMs)
          break
        }

        case 'hoverSymbol': {
          const occ = step.occurrence || 1
          const cropRect = await computeCropRect(window, scene.crop)
          await scrollPointIntoCropBand(
            window,
            async () => {
              const pt = await findSymbolPoint(window, step.text, occ)
              return pt ? pt.y : null
            },
            cropRect
          )
          const pt = await findSymbolPoint(window, step.text, occ)
          if (!pt) {
            throw new Error(`Symbol "${step.text}" (occurrence ${occ}) not visible in editor.`)
          }
          await window.mouse.move(Math.max(10, pt.x - 140), Math.max(10, pt.y - 40))
          await sleep(120)
          await window.mouse.move(pt.x, pt.y, { steps: step.moveSteps ?? 14 })
          if (step.waitForHover !== false) {
            try {
              await window.locator('.monaco-hover:visible').first().waitFor({ state: 'visible', timeout: 6000 })
            } catch {
              // Proceed even if hover tooltip was delayed
            }
          }
          await sleep(step.holdMs ?? 1200)
          break
        }

        case 'gotoDefinition': {
          if (step.text) {
            const pt = await findSymbolPoint(window, step.text, step.occurrence || 1)
            if (!pt) {
              throw new Error(`Symbol "${step.text}" not found for gotoDefinition.`)
            }
            await window.mouse.click(pt.x, pt.y)
            await sleep(200)
          }
          await window.keyboard.press('F12')
          await sleep(step.holdMs ?? 1500)
          break
        }

        case 'openTerminal': {
          await runCommandPalette(window, 'Terminal: Create New Terminal', 800)
          await window.locator('.part.panel .xterm').first().waitFor({ state: 'visible', timeout: 15000 })
          await sleep(1200)
          if (step.maximized !== false) {
            await runCommandPalette(window, 'View: Toggle Maximized Panel', 400)
          }
          await window.locator('.part.panel .xterm-helper-textarea').first().focus()
          if (step.waitMs) await sleep(step.waitMs)
          break
        }

        case 'runCommand': {
          await window.locator('.part.panel .xterm-helper-textarea').first().focus()
          const prefix =
            step.clearBefore === false
              ? ''
              : process.platform === 'win32'
                ? 'Clear-Host; '
                : 'clear && '
          await window.keyboard.type(`${prefix}${step.command}`, { delay: step.typeDelayMs ?? 25 })
          await window.keyboard.press('Enter')
          if (step.waitForText) {
            await window.waitForFunction(
              (needle) => {
                const el = document.querySelector('.part.panel .xterm-rows')
                return Boolean(el && el.textContent && el.textContent.includes(needle))
              },
              step.waitForText,
              { timeout: step.timeoutMs ?? 120000 }
            )
            await sleep(step.waitMs ?? 1200)
          } else {
            await sleep(step.waitMs ?? 2500)
          }
          break
        }

        case 'commandPalette': {
          await runCommandPalette(window, step.command, step.waitMs ?? 400)
          break
        }

        case 'pressKey': {
          await window.keyboard.press(step.key)
          if (step.waitMs) await sleep(step.waitMs)
          break
        }

        case 'typeText': {
          await window.keyboard.type(step.text, { delay: step.delayMs ?? 25 })
          break
        }

        case 'wait': {
          await sleep(step.ms)
          break
        }

        case 'waitForSelector': {
          await window
            .locator(step.selector)
            .first()
            .waitFor({ state: step.state || 'visible', timeout: step.timeoutMs ?? 20000 })
          if (step.settleMs) await sleep(step.settleMs)
          break
        }

        case 'clickSymbol': {
          const occ = step.occurrence || 1
          const pt = await findSymbolPoint(window, step.text, occ)
          if (!pt) {
            throw new Error(`Symbol "${step.text}" (occurrence ${occ}) not found for clickSymbol.`)
          }
          await window.mouse.click(pt.x, pt.y, { clickCount: step.clickCount ?? 1 })
          if (step.waitMs) await sleep(step.waitMs)
          break
        }

        case 'clickElement': {
          let loc = window.locator(step.selector)
          if (step.text) {
            const escaped = step.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            loc = loc.filter({ hasText: new RegExp(escaped, 'i') })
          }
          loc = loc.first()
          if (step.subSelector) {
            loc = loc.locator(step.subSelector).first()
          }
          if (step.optional) {
            try {
              await loc.waitFor({ state: 'visible', timeout: 1500 })
              await loc.click()
              if (step.waitMs) await sleep(step.waitMs)
            } catch {
              // Optional UI element not present in current state
            }
          } else {
            await loc.waitFor({ state: 'visible', timeout: 8000 })
            await loc.click()
            if (step.waitMs) await sleep(step.waitMs)
          }
          break
        }

        case 'screenshot': {
          const cropRect = await computeCropRect(window, scene.crop, step.region)
          const baseName = buildOutputBase(scene, themeKey, step.name)
          const outPath = path.join(scene.outputDir, `${baseName}.png`)
          await window.screenshot({ path: outPath, clip: cropRect })
          createdOutputs.push({ path: outPath, bytes: fs.statSync(outPath).size })
          for (const extra of scene.extraCrops || []) {
            const extraCrop = await computeCropRect(
              window,
              { ...scene.crop, ...extra },
              step.region || extra.region
            )
            const extraPath = path.join(extra.outputDir, `${baseName}.png`)
            await window.screenshot({ path: extraPath, clip: extraCrop })
            createdOutputs.push({ path: extraPath, bytes: fs.statSync(extraPath).size })
          }
          break
        }

        case 'recordStart': {
          if (activeRecording) {
            throw new Error(`Recording already active in scene "${scene.id}".`)
          }
          const runFramesDir = path.join(framesDir, `rec-${Date.now()}`)
          fs.mkdirSync(runFramesDir, { recursive: true })
          const recState = {
            name: step.name,
            framesDir: runFramesDir,
            frames: []
          }
          activeRecording = recState
          await window.screencast.start({
            size: { width: winWidth, height: winHeight },
            quality: step.quality ?? scene.video?.quality ?? 100,
            fps: step.fps ?? scene.video?.fps ?? 20,
            onFrame: async ({ data }) => {
              const idx = String(recState.frames.length + 1).padStart(4, '0')
              const file = path.join(runFramesDir, `frame-${idx}.jpg`)
              fs.writeFileSync(file, data)
              recState.frames.push({ file, timestampSec: performance.now() / 1000 })
            }
          })
          break
        }

        case 'recordStop': {
          if (!activeRecording) {
            throw new Error(`recordStop called without active recording in scene "${scene.id}".`)
          }
          await window.screencast.stop()
          const cropRect = await computeCropRect(window, scene.crop, step.region)
          const baseName = buildOutputBase(scene, themeKey, activeRecording.name)
          const encoded = encodeRecording({
            frames: activeRecording.frames,
            framesDir: activeRecording.framesDir,
            crop: cropRect,
            formats: step.formats ?? scene.video?.formats ?? ['mp4', 'webm'],
            poster: step.poster ?? scene.video?.poster ?? true,
            posterFrame: step.posterFrame ?? 'first',
            maxDurationSec: step.maxDurationSec,
            crfMp4: scene.video?.crfMp4 ?? 22,
            crfWebm: scene.video?.crfWebm ?? 34,
            holdLastMs: step.holdLastMs ?? 800,
            outDir: scene.outputDir,
            baseName,
            ffmpegPath
          })
          createdOutputs.push(...encoded)
          for (const extra of scene.extraCrops || []) {
            const extraCrop = await computeCropRect(
              window,
              { ...scene.crop, ...extra },
              step.region || extra.region
            )
            const extraEncoded = encodeRecording({
              frames: activeRecording.frames,
              framesDir: activeRecording.framesDir,
              crop: extraCrop,
              formats: step.formats ?? scene.video?.formats ?? ['mp4', 'webm'],
              poster: step.poster ?? scene.video?.poster ?? true,
              posterFrame: step.posterFrame ?? 'first',
              maxDurationSec: step.maxDurationSec,
              crfMp4: scene.video?.crfMp4 ?? 22,
              crfWebm: scene.video?.crfWebm ?? 34,
              holdLastMs: step.holdLastMs ?? 800,
              outDir: extra.outputDir,
              baseName,
              ffmpegPath
            })
            createdOutputs.push(...extraEncoded)
          }
          activeRecording = null
          break
        }

        default:
          throw new Error(`Unknown scene action "${step.action}" in scene "${scene.id}".`)
      }
    }
  } finally {
    if (electronApp) {
      await electronApp.close().catch(() => {})
    }
    await sleep(300)
    fs.rmSync(runRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    if (scene.isolatedNikrunHome) {
      fs.rmSync(scene.isolatedNikrunHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  }

  return createdOutputs
}

export async function runScenes(scenes, packageRoot) {
  const ffmpegPath = resolveFfmpegExecutable(packageRoot)
  const results = []

  for (const scene of scenes) {
    for (const themeKey of scene.themes) {
      console.log(`› Running scene "${scene.id}" [${themeKey}]...`)
      const outputs = await runSceneForTheme(scene, themeKey, packageRoot, ffmpegPath)
      for (const out of outputs) {
        const kb = (out.bytes / 1024).toFixed(1)
        console.log(`  ✓ ${out.path} (${kb} KB)`)
      }
      results.push({ sceneId: scene.id, theme: themeKey, outputs })
    }
  }

  return results
}
