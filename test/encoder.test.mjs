import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { encodeStill, STILL_POSTER_QUALITY } from '../src/encoder.mjs'
import { resolveFfmpegExecutable } from '../src/paths.mjs'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ffmpegPath = resolveFfmpegExecutable(packageRoot)

function webpChunk(file) {
  const bytes = fs.readFileSync(file)
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF')
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP')
  return bytes.toString('ascii', 12, 16)
}

function decodeRgb(file) {
  return execFileSync(ffmpegPath, ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {
    maxBuffer: 64 * 1024 * 1024
  })
}

function renderPng(file) {
  // testsrc2 has sharp edges and many colours, close to UI text in a screenshot.
  execFileSync(
    ffmpegPath,
    ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=0.1', '-frames:v', '1', file],
    { stdio: 'pipe' }
  )
}

test('ffmpeg used by scene-runner ships the libwebp encoder', () => {
  const encoders = execFileSync(ffmpegPath, ['-hide_banner', '-encoders'], { encoding: 'utf8' })
  assert.match(encoders, /\blibwebp\b/)
})

test('encodeStill writes a lossless WebP from a screenshot buffer, pixel for pixel', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-runner-still-'))
  try {
    const pngPath = path.join(tmpDir, 'source.png')
    renderPng(pngPath)
    const outPath = path.join(tmpDir, 'shot.webp')

    const result = encodeStill({ ffmpegPath, input: fs.readFileSync(pngPath), outPath, lossless: true })

    assert.deepEqual(result, { path: outPath, bytes: fs.statSync(outPath).size })
    assert.equal(webpChunk(outPath), 'VP8L')
    assert.ok(decodeRgb(outPath).equals(decodeRgb(pngPath)), 'lossless WebP must match the PNG exactly')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('encodeStill writes a cropped lossy WebP poster from a frame file', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-runner-still-'))
  try {
    const pngPath = path.join(tmpDir, 'frame.png')
    renderPng(pngPath)
    const outPath = path.join(tmpDir, 'demo-poster.webp')

    const result = encodeStill({
      ffmpegPath,
      input: pngPath,
      outPath,
      lossless: false,
      filter: 'crop=160:90:20:10'
    })

    assert.equal(result.path, outPath)
    assert.ok(result.bytes > 0)
    assert.equal(webpChunk(outPath), 'VP8 ')
    assert.equal(decodeRgb(outPath).length, 160 * 90 * 3)
    assert.equal(STILL_POSTER_QUALITY, 90)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
