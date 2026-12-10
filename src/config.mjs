import fs from 'node:fs'
import path from 'node:path'
import { normalizeOverlayConfig } from './overlays.mjs'

const BUILTIN_DEFAULTS = {
  themes: ['dark'],
  themeMap: {
    dark: 'Default Dark Modern',
    light: 'Default Light Modern'
  },
  sidebar: true,
  window: {
    width: 1080,
    height: 600
  },
  crop: {
    region: 'workbench',
    width: 854,
    height: 354,
    offsetX: 0,
    offsetY: 0,
    includeHeader: false
  },
  settings: {},
  overlay: {
    cursor: {
      enabled: false,
      scale: 1,
      clickRipple: true,
      clickColor: null,
      smoothMove: true,
      moveDurationMs: 260
    },
    keys: {
      enabled: false,
      position: 'bottom-right',
      durationMs: 1300,
      fontSize: 14,
      shortcutsOnly: false,
      fontFamily: ''
    }
  },
  video: {
    fps: 20,
    quality: 100,
    formats: ['mp4', 'webm'],
    poster: true,
    crfMp4: 22,
    crfWebm: 34
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function deepMerge(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return override === undefined ? base : override
  }
  const out = { ...base }
  for (const [key, val] of Object.entries(override)) {
    if (val === undefined) continue
    if (isPlainObject(val) && isPlainObject(base[key])) {
      out[key] = deepMerge(base[key], val)
    } else {
      out[key] = val
    }
  }
  return out
}

function resolvePathProp(sceneObj, defaultsObj, sceneDir, defaultsDir, propName) {
  if (typeof sceneObj[propName] === 'string' && sceneObj[propName].length > 0) {
    return path.resolve(sceneDir, sceneObj[propName])
  }
  if (defaultsObj && typeof defaultsObj[propName] === 'string' && defaultsObj[propName].length > 0) {
    return path.resolve(defaultsDir, defaultsObj[propName])
  }
  return undefined
}

function findDefaultsFile(startDir) {
  const candidate = path.join(startDir, '_defaults.json')
  if (fs.existsSync(candidate)) {
    return {
      dir: startDir,
      data: JSON.parse(fs.readFileSync(candidate, 'utf8'))
    }
  }
  const parentDir = path.dirname(startDir)
  if (parentDir !== startDir) {
    const parentCandidate = path.join(parentDir, '_defaults.json')
    if (fs.existsSync(parentCandidate)) {
      return {
        dir: parentDir,
        data: JSON.parse(fs.readFileSync(parentCandidate, 'utf8'))
      }
    }
  }
  return null
}

function expandOverlayShorthand(obj) {
  if (!isPlainObject(obj) || !isPlainObject(obj.overlay)) return obj
  const overlay = { ...obj.overlay }
  if (typeof overlay.cursor === 'boolean') {
    overlay.cursor = { enabled: overlay.cursor }
  }
  if (typeof overlay.keys === 'boolean') {
    overlay.keys = { enabled: overlay.keys }
  }
  return { ...obj, overlay }
}

function loadSingleScene(filePath) {
  const absFile = path.resolve(filePath)
  const sceneDir = path.dirname(absFile)
  const rawScene = JSON.parse(fs.readFileSync(absFile, 'utf8'))
  const defaults = findDefaultsFile(sceneDir)

  let merged = deepMerge(BUILTIN_DEFAULTS, defaults ? expandOverlayShorthand(defaults.data) : {})
  merged = deepMerge(merged, expandOverlayShorthand(rawScene))
  merged.overlay = normalizeOverlayConfig(merged.overlay)

  const id = merged.id || path.basename(absFile, '.json')
  if (!Array.isArray(merged.steps) || merged.steps.length === 0) {
    throw new Error(`Scene "${id}" (${absFile}) must define a non-empty "steps" array.`)
  }

  const workspace = resolvePathProp(rawScene, defaults?.data, sceneDir, defaults?.dir, 'workspace')
  if (!workspace) {
    throw new Error(`Scene "${id}" (${absFile}) must define "workspace" (or inherit it from _defaults.json).`)
  }
  if (!fs.existsSync(workspace)) {
    throw new Error(`Workspace path for scene "${id}" does not exist: ${workspace}`)
  }

  const outputDir =
    resolvePathProp(rawScene, defaults?.data, sceneDir, defaults?.dir, 'outputDir') ||
    path.join(sceneDir, 'out')

  const extensionDevPath = resolvePathProp(
    rawScene,
    defaults?.data,
    sceneDir,
    defaults?.dir,
    'extensionDevPath'
  )

  const isolatedNikrunHome = resolvePathProp(
    rawScene,
    defaults?.data,
    sceneDir,
    defaults?.dir,
    'isolatedNikrunHome'
  )

  const extraCropsBaseDir = Array.isArray(rawScene.extraCrops) ? sceneDir : defaults?.dir || sceneDir
  const extraCrops = Array.isArray(merged.extraCrops)
    ? merged.extraCrops.map((extra) => ({
        ...extra,
        outputDir: path.resolve(extraCropsBaseDir, extra.outputDir)
      }))
    : []

  return {
    ...merged,
    id,
    sourcePath: absFile,
    workspace,
    outputDir,
    extensionDevPath,
    isolatedNikrunHome,
    extraCrops
  }
}

export function loadScenes(targetPath, options = {}) {
  const absTarget = path.resolve(targetPath)
  if (!fs.existsSync(absTarget)) {
    throw new Error(`Scene path does not exist: ${absTarget}`)
  }

  const stat = fs.statSync(absTarget)
  const sceneFiles = []

  if (stat.isFile()) {
    sceneFiles.push(absTarget)
  } else if (stat.isDirectory()) {
    const entries = fs.readdirSync(absTarget, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (!entry.name.endsWith('.json')) continue
      if (entry.name.startsWith('_') || entry.name.endsWith('.schema.json')) continue
      sceneFiles.push(path.join(absTarget, entry.name))
    }
    sceneFiles.sort()
  }

  let scenes = sceneFiles.map(loadSingleScene)

  if (options.only && options.only.length > 0) {
    const allow = new Set(options.only)
    scenes = scenes.filter((s) => allow.has(s.id))
  }

  if (options.themeOverride && options.themeOverride.length > 0) {
    scenes = scenes.map((s) => ({ ...s, themes: options.themeOverride }))
  }

  return scenes
}
