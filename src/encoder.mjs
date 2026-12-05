import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

function toEven(value) {
  return Math.max(2, Math.floor(value / 2) * 2)
}

export function encodeRecording({
  frames,
  framesDir,
  crop,
  formats,
  poster,
  posterFrame = 'first',
  maxDurationSec,
  crfMp4 = 22,
  crfWebm = 34,
  holdLastMs = 800,
  outDir,
  baseName,
  ffmpegPath
}) {
  if (!frames || frames.length === 0) {
    throw new Error(`No frames were captured for "${baseName}".`)
  }

  fs.mkdirSync(outDir, { recursive: true })

  const evenW = toEven(crop.width)
  const evenH = toEven(crop.height)
  const cropFilter = `crop=${evenW}:${evenH}:${crop.x}:${crop.y}`

  const rawDeltas = []
  let rawTotalSec = 0
  for (let i = 0; i < frames.length - 1; i++) {
    const dt = Math.max(0.02, Math.min(2.0, frames[i + 1].timestampSec - frames[i].timestampSec))
    rawDeltas.push(dt)
    rawTotalSec += dt
  }

  const timeScale =
    maxDurationSec && rawTotalSec > maxDurationSec ? maxDurationSec / rawTotalSec : 1

  const ffconcatPath = path.join(framesDir, 'frames.ffconcat')
  const lines = ['ffconcat version 1.0']
  for (let i = 0; i < frames.length; i++) {
    const dt =
      i < frames.length - 1
        ? Math.max(0.02, rawDeltas[i] * timeScale)
        : Math.max(0.05, holdLastMs / 1000)
    lines.push(`file '${frames[i].file.replace(/\\/g, '/')}'`)
    lines.push(`duration ${dt.toFixed(4)}`)
  }
  lines.push(`file '${frames[frames.length - 1].file.replace(/\\/g, '/')}'`)
  fs.writeFileSync(ffconcatPath, lines.join('\n'), 'utf8')

  const outputs = []

  for (const format of formats) {
    if (format === 'mp4') {
      const outPath = path.join(outDir, `${baseName}.mp4`)
      execFileSync(
        ffmpegPath,
        [
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          ffconcatPath,
          '-vf',
          `${cropFilter},fps=24`,
          '-c:v',
          'libx264',
          '-preset',
          'slow',
          '-crf',
          String(crfMp4),
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          '-an',
          outPath
        ],
        { stdio: 'pipe' }
      )
      outputs.push({ path: outPath, bytes: fs.statSync(outPath).size })
    } else if (format === 'webm') {
      const outPath = path.join(outDir, `${baseName}.webm`)
      execFileSync(
        ffmpegPath,
        [
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          ffconcatPath,
          '-vf',
          `${cropFilter},fps=24`,
          '-c:v',
          'libvpx-vp9',
          '-crf',
          String(crfWebm),
          '-b:v',
          '0',
          '-deadline',
          'good',
          '-cpu-used',
          '4',
          '-pix_fmt',
          'yuv420p',
          '-an',
          outPath
        ],
        { stdio: 'pipe' }
      )
      outputs.push({ path: outPath, bytes: fs.statSync(outPath).size })
    } else if (format === 'gif') {
      const outPath = path.join(outDir, `${baseName}.gif`)
      execFileSync(
        ffmpegPath,
        [
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          ffconcatPath,
          '-vf',
          `${cropFilter},fps=12,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`,
          '-loop',
          '0',
          outPath
        ],
        { stdio: 'pipe' }
      )
      outputs.push({ path: outPath, bytes: fs.statSync(outPath).size })
    }
  }

  if (poster) {
    const posterSource =
      posterFrame === 'last' ? frames[frames.length - 1].file : frames[0].file
    const posterPath = path.join(outDir, `${baseName}-poster.png`)
    execFileSync(
      ffmpegPath,
      ['-y', '-i', posterSource, '-vf', cropFilter, '-frames:v', '1', posterPath],
      { stdio: 'pipe' }
    )
    outputs.push({ path: posterPath, bytes: fs.statSync(posterPath).size })
  }

  return outputs
}
