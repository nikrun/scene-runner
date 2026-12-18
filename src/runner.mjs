import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { _electron as electron } from 'playwright-core'
import { encodeRecording, encodeStill } from './encoder.mjs'
import { formatKeyTokens, normalizeOverlayConfig } from './overlays.mjs'
import {
  resolveFfmpegExecutable,
  resolveShellProfile,
  resolveVsCodeExecutable
} from './paths.mjs'

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val))
}

function recordMouseMove(rec, x, y) {
  if (!rec) return
  rec.events.push({ type: 'mouseMove', x, y, timestampSec: performance.now() / 1000 })
  rec.mousePos = { x, y }
}

function recordMouseClick(rec, x, y, clickCount = 1) {
  if (!rec) return
  const ts = performance.now() / 1000
  if (!rec.mousePos || Math.hypot(rec.mousePos.x - x, rec.mousePos.y - y) > 0.5) {
    rec.events.push({ type: 'mouseMove', x, y, timestampSec: ts })
    rec.mousePos = { x, y }
  }
  rec.events.push({ type: 'mouseClick', x, y, clickCount, timestampSec: ts })
}

function recordKeyEvent(rec, rawKey, step = {}) {
  if (!rec || step.showKey === false) return
  const labelSource = step.keyLabel ? step.keyLabel : rawKey
  const tokens = formatKeyTokens(labelSource)
  if (tokens.length === 0) return
  rec.events.push({
    type: 'keyPress',
    rawKey,
    tokens,
    forceShow: step.showKey === true || Boolean(step.keyLabel),
    durationMs: step.keyDurationMs,
    timestampSec: performance.now() / 1000
  })
}

async function moveMouseSmooth(window, rec, targetX, targetY, cropRect, overlayConfig, opts = {}) {
  const steps = Math.max(1, opts.steps ?? 14)
  if (!rec || !overlayConfig.cursor.enabled || !overlayConfig.cursor.smoothMove) {
    await window.mouse.move(targetX, targetY, steps > 1 ? { steps } : undefined)
    recordMouseMove(rec, targetX, targetY)
    return
  }

  let startX
  let startY
  if (rec.mousePos) {
    startX = rec.mousePos.x
    startY = rec.mousePos.y
  } else {
    const minX = cropRect ? cropRect.x + 24 : 24
    const maxX = cropRect ? cropRect.x + cropRect.width - 24 : targetX + 140
    const minY = cropRect ? cropRect.y + 24 : 24
    const maxY = cropRect ? cropRect.y + cropRect.height - 24 : targetY + 140
    startX = clamp(targetX - 110, minX, Math.max(minX, maxX))
    startY = clamp(targetY + 40, minY, Math.max(minY, maxY))
    await window.mouse.move(startX, startY)
    recordMouseMove(rec, startX, startY)
  }

  const dist = Math.hypot(targetX - startX, targetY - startY)
  if (dist < 1) {
    await window.mouse.move(targetX, targetY)
    recordMouseMove(rec, targetX, targetY)
    return
  }

  const durationMs = opts.durationMs ?? overlayConfig.cursor.moveDurationMs
  const stepDelay = steps > 0 && durationMs > 0 ? Math.max(8, Math.round(durationMs / steps)) : 0
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
    const x = startX + (targetX - startX) * eased
    const y = startY + (targetY - startY) * eased
    await window.mouse.move(x, y)
    recordMouseMove(rec, x, y)
    if (stepDelay > 0 && i < steps) {
      await sleep(stepDelay)
    }
  }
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
    return true
  }
  return false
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
  const vp =
    window.viewportSize() ||
    (await window
      .evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
      .catch(() => null)) || { width: 1080, height: 600 }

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
  const overlayConfig = normalizeOverlayConfig(scene.overlay)
  const createdOutputs = []

  try {
    electronApp = await electron.launch({
      executablePath: codeExe,
      env: cleanEnv,
      args
    })

    const window = await electronApp.firstWindow()
    await window.locator('.monaco-workbench').waitFor({ state: 'visible', timeout: 25000 })
    await electronApp.evaluate(
      ({ BrowserWindow }, { w, h }) => {
        const win = BrowserWindow.getAllWindows()[0]
        if (win) {
          win.setContentSize(w, h)
        }
      },
      { w: winWidth, h: winHeight }
    )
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
          const changed = await ensureSidebar(window, Boolean(step.visible))
          if (changed) {
            recordKeyEvent(activeRecording, 'Control+B', step)
          }
          break
        }

        case 'openFile': {
          await window.locator('.monaco-workbench').click({ position: { x: 400, y: 200 } }).catch(() => {})
          recordKeyEvent(activeRecording, 'Control+P', step)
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
          recordKeyEvent(activeRecording, 'Control+G', step)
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
          if (!activeRecording || !overlayConfig.cursor.enabled || !overlayConfig.cursor.smoothMove) {
            await window.mouse.move(Math.max(10, pt.x - 140), Math.max(10, pt.y - 40))
            await sleep(120)
            await moveMouseSmooth(window, activeRecording, pt.x, pt.y, cropRect, overlayConfig, {
              steps: step.moveSteps ?? 14
            })
          } else {
            if (
              activeRecording.mousePos &&
              Math.hypot(activeRecording.mousePos.x - pt.x, activeRecording.mousePos.y - pt.y) <= 12
            ) {
              await moveMouseSmooth(
                window,
                activeRecording,
                Math.max(cropRect.x + 12, pt.x - 90),
                Math.max(cropRect.y + 12, pt.y - 30),
                cropRect,
                overlayConfig,
                { steps: 6, durationMs: 100 }
              )
              await sleep(80)
            }
            await moveMouseSmooth(window, activeRecording, pt.x, pt.y, cropRect, overlayConfig, {
              steps: step.moveSteps ?? 14
            })
          }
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
            const cropRect = await computeCropRect(window, scene.crop)
            await moveMouseSmooth(window, activeRecording, pt.x, pt.y, cropRect, overlayConfig)
            await window.mouse.click(pt.x, pt.y)
            recordMouseClick(activeRecording, pt.x, pt.y, 1)
            await sleep(200)
          }
          recordKeyEvent(activeRecording, 'F12', step)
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
          if (step.showKey === true || Boolean(step.keyLabel)) {
            recordKeyEvent(activeRecording, step.keyLabel || step.command, step)
          }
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
          recordKeyEvent(activeRecording, 'F1', step)
          await runCommandPalette(window, step.command, step.waitMs ?? 400)
          break
        }

        case 'pressKey': {
          recordKeyEvent(activeRecording, step.key, step)
          await window.keyboard.press(step.key)
          if (step.waitMs) await sleep(step.waitMs)
          break
        }

        case 'typeText': {
          if (step.showKey === true || Boolean(step.keyLabel)) {
            recordKeyEvent(activeRecording, step.keyLabel || step.text, step)
          }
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
          const cropRect = await computeCropRect(window, scene.crop)
          const clickCount = step.clickCount ?? 1
          await moveMouseSmooth(window, activeRecording, pt.x, pt.y, cropRect, overlayConfig)
          await window.mouse.click(pt.x, pt.y, { clickCount })
          recordMouseClick(activeRecording, pt.x, pt.y, clickCount)
          if (step.waitMs) await sleep(step.waitMs)
          break
        }

        case 'hoverElement': {
          let loc = window.locator(step.selector)
          if (step.text) {
            const escaped = step.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            loc = loc.filter({ hasText: new RegExp(escaped, 'i') })
          }
          loc = loc.first()
          await loc.waitFor({ state: 'visible', timeout: 8000 })
          const box = await loc.boundingBox()
          if (!box) {
            throw new Error(`Element "${step.selector}" has no boundingBox for hoverElement.`)
          }
          const cropRect = await computeCropRect(window, scene.crop)
          await moveMouseSmooth(
            window,
            activeRecording,
            box.x + box.width / 2,
            box.y + box.height / 2,
            cropRect,
            overlayConfig,
            { steps: step.moveSteps ?? 14 }
          )
          await sleep(step.holdMs ?? 1500)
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
          const clickTarget = async () => {
            await loc.scrollIntoViewIfNeeded().catch(() => {})
            const box = await loc.boundingBox().catch(() => null)
            if (box) {
              const cx = box.x + box.width / 2
              const cy = box.y + box.height / 2
              const cropRect = await computeCropRect(window, scene.crop)
              await moveMouseSmooth(window, activeRecording, cx, cy, cropRect, overlayConfig)
              await window.mouse.click(cx, cy)
              recordMouseClick(activeRecording, cx, cy, 1)
            } else {
              await loc.click()
            }
          }
          if (step.optional) {
            try {
              await loc.waitFor({ state: 'visible', timeout: 1500 })
              await clickTarget()
              if (step.waitMs) await sleep(step.waitMs)
            } catch {
              // Optional UI element not present in current state
            }
          } else {
            await loc.waitFor({ state: 'visible', timeout: 8000 })
            await clickTarget()
            if (step.waitMs) await sleep(step.waitMs)
          }
          break
        }

        case 'screenshot': {
          const cropRect = await computeCropRect(window, scene.crop, step.region)
          const baseName = buildOutputBase(scene, themeKey, step.name)
          createdOutputs.push(
            encodeStill({
              ffmpegPath,
              input: await window.screenshot({ clip: cropRect }),
              outPath: path.join(scene.outputDir, `${baseName}.webp`),
              lossless: true
            })
          )
          for (const extra of scene.extraCrops || []) {
            const extraCrop = await computeCropRect(
              window,
              { ...scene.crop, ...extra },
              step.region || extra.region
            )
            createdOutputs.push(
              encodeStill({
                ffmpegPath,
                input: await window.screenshot({ clip: extraCrop }),
                outPath: path.join(extra.outputDir, `${baseName}.webp`),
                lossless: true
              })
            )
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
            frames: [],
            events: [],
            mousePos: null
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
            ffmpegPath,
            events: activeRecording.events,
            overlay: overlayConfig,
            themeKey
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
              ffmpegPath,
              events: activeRecording.events,
              overlay: overlayConfig,
              themeKey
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
