import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadScenes } from '../src/config.mjs'
import { encodeRecording } from '../src/encoder.mjs'
import {
  buildVideoTimeline,
  escapeFfmpegFilterPath,
  formatAssTime,
  formatKeyTokens,
  generateOverlayAss,
  hexToAssColor,
  isShortcutKey,
  mapTimestampToVideoSec,
  normalizeOverlayConfig
} from '../src/overlays.mjs'
import { resolveFfmpegExecutable } from '../src/paths.mjs'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('normalizeOverlayConfig handles booleans, objects, and defaults', () => {
  const def = normalizeOverlayConfig()
  assert.equal(def.cursor.enabled, false)
  assert.equal(def.cursor.clickRipple, true)
  assert.equal(def.keys.enabled, false)
  assert.equal(def.keys.position, 'bottom-right')

  const shorthands = normalizeOverlayConfig({ cursor: true, keys: true })
  assert.equal(shorthands.cursor.enabled, true)
  assert.equal(shorthands.cursor.scale, 1)
  assert.equal(shorthands.keys.enabled, true)
  assert.equal(shorthands.keys.fontSize, 14)

  const custom = normalizeOverlayConfig({
    cursor: { enabled: true, scale: 1.5, clickRipple: false, clickColor: '#FF0088' },
    keys: { enabled: true, position: 'top-left', shortcutsOnly: true, fontSize: 18 }
  })
  assert.equal(custom.cursor.scale, 1.5)
  assert.equal(custom.cursor.clickRipple, false)
  assert.equal(custom.cursor.clickColor, '#FF0088')
  assert.equal(custom.keys.position, 'top-left')
  assert.equal(custom.keys.shortcutsOnly, true)
  assert.equal(custom.keys.fontSize, 18)
})

test('formatKeyTokens and isShortcutKey normalize Playwright key chords', () => {
  assert.deepEqual(formatKeyTokens('Control+Shift+Space', 'win32'), ['Ctrl', 'Shift', 'Space'])
  assert.deepEqual(formatKeyTokens('Meta+s', 'darwin'), ['Cmd', 'S'])
  assert.deepEqual(formatKeyTokens('Meta+s', 'win32'), ['Meta', 'S'])
  assert.deepEqual(formatKeyTokens('Escape'), ['Esc'])
  assert.deepEqual(formatKeyTokens('ArrowUp'), ['↑'])
  assert.deepEqual(formatKeyTokens('ArrowDown'), ['↓'])
  assert.deepEqual(formatKeyTokens('ArrowLeft'), ['←'])
  assert.deepEqual(formatKeyTokens('ArrowRight'), ['→'])
  assert.deepEqual(formatKeyTokens('Control++'), ['Ctrl', '+'])
  assert.deepEqual(formatKeyTokens('+'), ['+'])
  assert.deepEqual(formatKeyTokens('f12'), ['F12'])

  assert.equal(isShortcutKey('Control+S'), true)
  assert.equal(isShortcutKey('F12'), true)
  assert.equal(isShortcutKey('Escape'), true)
  assert.equal(isShortcutKey('ArrowDown'), false)
  assert.equal(isShortcutKey('+'), false)
})

test('hexToAssColor and formatAssTime produce valid ASS values', () => {
  assert.equal(hexToAssColor('#38BDF8', 0), '&H00F8BD38')
  assert.equal(hexToAssColor('#FFFFFF', 1), '&HFFFFFFFF')
  assert.equal(hexToAssColor('#000', 0), '&H00000000')

  assert.equal(formatAssTime(0), '0:00:00.00')
  assert.equal(formatAssTime(59.999), '0:01:00.00')
  assert.equal(formatAssTime(3661.25), '1:01:01.25')
})

test('buildVideoTimeline and mapTimestampToVideoSec preserve sync under clamped gaps and maxDurationSec', () => {
  const frames = [
    { file: 'f1.jpg', timestampSec: 10.0 },
    { file: 'f2.jpg', timestampSec: 10.5 },
    { file: 'f3.jpg', timestampSec: 15.5 }, // raw delta = 5.0s -> clamped to 2.0s
    { file: 'f4.jpg', timestampSec: 16.0 }
  ]
  // rawTotalSec = 0.5 + 2.0 + 0.5 = 3.0s; maxDurationSec = 1.5s => timeScale = 0.5
  const timeline = buildVideoTimeline(frames, { maxDurationSec: 1.5, holdLastMs: 500 })
  assert.equal(timeline.rawTotalSec, 3.0)
  assert.equal(timeline.timeScale, 0.5)
  assert.equal(timeline.frameStartVideoSec[0], 0)
  assert.ok(Math.abs(timeline.frameStartVideoSec[1] - 0.25) < 1e-6)
  assert.ok(Math.abs(timeline.frameStartVideoSec[2] - 1.25) < 1e-6)
  assert.ok(Math.abs(timeline.frameStartVideoSec[3] - 1.5) < 1e-6)
  assert.ok(Math.abs(timeline.totalVideoSec - 2.0) < 1e-6)

  assert.equal(mapTimestampToVideoSec(10.0, frames, timeline), 0)
  assert.ok(Math.abs(mapTimestampToVideoSec(10.25, frames, timeline) - 0.125) < 1e-6)
  assert.ok(Math.abs(mapTimestampToVideoSec(13.0, frames, timeline) - 0.75) < 1e-6)
  assert.ok(Math.abs(mapTimestampToVideoSec(16.0, frames, timeline) - 1.5) < 1e-6)
})

test('escapeFfmpegFilterPath escapes Windows drive letters and slashes', () => {
  assert.equal(
    escapeFfmpegFilterPath('C:\\tmp\\dir\\overlay.ass'),
    'C\\:/tmp/dir/overlay.ass'
  )
})

test('generateOverlayAss handles crop offsets, shortcutsOnly, overlap clipping, and extraCrops', () => {
  const frames = [
    { file: 'f1.jpg', timestampSec: 0 },
    { file: 'f2.jpg', timestampSec: 1.0 },
    { file: 'f3.jpg', timestampSec: 2.0 },
    { file: 'f4.jpg', timestampSec: 3.0 }
  ]
  const timeline = buildVideoTimeline(frames, { holdLastMs: 800 })
  const events = [
    { type: 'mouseMove', x: 300, y: 200, timestampSec: 0.2 },
    { type: 'mouseMove', x: 450, y: 260, timestampSec: 0.6 },
    { type: 'mouseClick', x: 450, y: 260, clickCount: 2, timestampSec: 0.7 },
    { type: 'keyPress', rawKey: 'ArrowDown', tokens: ['↓'], forceShow: false, timestampSec: 0.9 },
    { type: 'keyPress', rawKey: 'Control+Shift+Space', tokens: ['Ctrl', 'Shift', 'Space'], forceShow: false, timestampSec: 1.0 },
    { type: 'keyPress', rawKey: 'F12', tokens: ['F12'], forceShow: false, timestampSec: 1.4 }
  ]

  assert.equal(
    generateOverlayAss({
      events,
      frames,
      timeline,
      crop: { x: 100, y: 50 },
      outputWidth: 854,
      outputHeight: 354,
      overlay: { cursor: false, keys: false },
      themeKey: 'dark'
    }),
    null
  )

  const assSmall = generateOverlayAss({
    events,
    frames,
    timeline,
    crop: { x: 100, y: 50 },
    outputWidth: 854,
    outputHeight: 354,
    overlay: { cursor: true, keys: { enabled: true, shortcutsOnly: true, durationMs: 1300 } },
    themeKey: 'dark'
  })
  assert.ok(assSmall)
  assert.match(assSmall, /PlayResX: 854/)
  assert.match(assSmall, /\\move\(200\.0,150\.0,350\.0,210\.0\)/)
  // ArrowDown filtered out by shortcutsOnly
  assert.doesNotMatch(assSmall, /}↓/)
  assert.match(assSmall, /Ctrl/)
  assert.match(assSmall, /F12/)
  // Ctrl+Shift+Space at t=1.00 must be clipped before F12 at t=1.40 (1.37s)
  assert.match(assSmall, /Dialogue: 30,0:00:01\.00,0:00:01\.37,/)

  const assLarge = generateOverlayAss({
    events,
    frames,
    timeline,
    crop: { x: 50, y: 20 },
    outputWidth: 960,
    outputHeight: 540,
    overlay: { cursor: true, keys: true },
    themeKey: 'light'
  })
  assert.ok(assLarge)
  assert.match(assLarge, /PlayResX: 960/)
  assert.match(assLarge, /\\move\(250\.0,180\.0,400\.0,240\.0\)/)
  assert.match(assLarge, /}↓/)
})

test('config expands overlay boolean shorthands when merging _defaults.json and scene', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-runner-cfg-'))
  try {
    const wsDir = path.join(tmpDir, 'ws')
    fs.mkdirSync(wsDir, { recursive: true })
    fs.writeFileSync(
      path.join(tmpDir, '_defaults.json'),
      JSON.stringify({
        workspace: './ws',
        overlay: {
          cursor: { enabled: false, scale: 1.5 },
          keys: { enabled: true, position: 'top-right' }
        }
      })
    )
    fs.writeFileSync(
      path.join(tmpDir, 'demo.json'),
      JSON.stringify({
        overlay: { cursor: true },
        steps: [{ action: 'wait', ms: 100 }]
      })
    )

    const scenes = loadScenes(tmpDir)
    assert.equal(scenes.length, 1)
    assert.equal(scenes[0].overlay.cursor.enabled, true)
    assert.equal(scenes[0].overlay.cursor.scale, 1.5)
    assert.equal(scenes[0].overlay.keys.enabled, true)
    assert.equal(scenes[0].overlay.keys.position, 'top-right')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('encodeRecording renders mp4, webm, gif, and clean poster with dark & light overlays across crops', () => {
  const ffmpegPath = resolveFfmpegExecutable(packageRoot)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-runner-enc-'))

  try {
    const makeFrames = (dir, hexColor) => {
      fs.mkdirSync(dir, { recursive: true })
      const baseImg = path.join(dir, 'base.jpg')
      execFileSync(
        ffmpegPath,
        ['-y', '-f', 'lavfi', '-i', `color=c=${hexColor}:s=1120x720:d=0.1`, '-frames:v', '1', baseImg],
        { stdio: 'pipe' }
      )
      const frames = []
      for (let i = 0; i < 6; i++) {
        const f = path.join(dir, `frame-000${i + 1}.jpg`)
        fs.copyFileSync(baseImg, f)
        frames.push({ file: f, timestampSec: 100 + i * 0.4 })
      }
      return frames
    }

    const events = [
      { type: 'mouseMove', x: 260, y: 180, timestampSec: 100.1 },
      { type: 'mouseMove', x: 520, y: 260, timestampSec: 100.5 },
      { type: 'mouseClick', x: 520, y: 260, clickCount: 2, timestampSec: 100.6 },
      { type: 'keyPress', rawKey: 'Control+Shift+Space', tokens: ['Ctrl', 'Shift', 'Space'], timestampSec: 100.7 },
      { type: 'keyPress', rawKey: 'F12', tokens: ['F12'], timestampSec: 101.6 }
    ]

    for (const [themeKey, bg] of [
      ['dark', '#1E242E'],
      ['light', '#F4F6F9']
    ]) {
      const framesDir = path.join(tmpDir, `frames-${themeKey}`)
      const outPrimary = path.join(tmpDir, 'out-primary')
      const outExtra = path.join(tmpDir, 'out-extra')
      const frames = makeFrames(framesDir, bg)

      const primary = encodeRecording({
        frames,
        framesDir,
        crop: { x: 180, y: 90, width: 854, height: 354 },
        formats: ['mp4', 'webm', 'gif'],
        poster: true,
        posterFrame: 'first',
        holdLastMs: 600,
        outDir: outPrimary,
        baseName: `demo-${themeKey}`,
        ffmpegPath,
        events,
        overlay: { cursor: true, keys: true },
        themeKey
      })
      assert.equal(primary.length, 4)
      for (const item of primary) {
        assert.ok(fs.existsSync(item.path), `Expected output ${item.path}`)
        assert.ok(item.bytes > 0, `Expected non-empty output ${item.path}`)
      }
      assert.deepEqual(
        primary.map((item) => path.basename(item.path)),
        [`demo-${themeKey}.mp4`, `demo-${themeKey}.webm`, `demo-${themeKey}.gif`, `demo-${themeKey}-poster.webp`]
      )
      assert.equal(fs.readFileSync(primary[3].path).toString('ascii', 8, 12), 'WEBP')

      const extra = encodeRecording({
        frames,
        framesDir,
        crop: { x: 120, y: 60, width: 960, height: 540 },
        formats: ['mp4'],
        poster: false,
        holdLastMs: 600,
        outDir: outExtra,
        baseName: `demo-${themeKey}`,
        ffmpegPath,
        events,
        overlay: { cursor: true, keys: true },
        themeKey
      })
      assert.equal(extra.length, 1)
      assert.ok(extra[0].bytes > 0)
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
