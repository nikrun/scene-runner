import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { buildVideoTimeline, escapeFfmpegFilterPath, generateOverlayAss } from './overlays.mjs'

// Still images are WebP. Screenshots stand on their own and carry small UI
// text, so they stay lossless; posters only bridge until the (lossy) video
// plays, so they use lossy quality 90.
export const STILL_POSTER_QUALITY = 90

export function encodeStill({ ffmpegPath, input, outPath, lossless, filter }) {
  const fromBuffer = Buffer.isBuffer(input)
  const args = ['-y', '-hide_banner', '-loglevel', 'error']
  args.push(...(fromBuffer ? ['-f', 'image2pipe', '-i', '-'] : ['-i', input]))
  if (filter) args.push('-vf', filter)
  args.push('-frames:v', '1', '-c:v', 'libwebp', '-compression_level', '6')
  args.push(...(lossless ? ['-lossless', '1'] : ['-quality', String(STILL_POSTER_QUALITY)]))
  args.push(outPath)
  execFileSync(ffmpegPath, args, { stdio: 'pipe', input: fromBuffer ? input : undefined })
  return { path: outPath, bytes: fs.statSync(outPath).size }
}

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
  ffmpegPath,
  events = [],
  overlay = null,
  themeKey = 'dark'
}) {
  if (!frames || frames.length === 0) {
    throw new Error(`No frames were captured for "${baseName}".`)
  }

  fs.mkdirSync(outDir, { recursive: true })

  const evenW = toEven(crop.width)
  const evenH = toEven(crop.height)
  const cropFilter = `crop=${evenW}:${evenH}:${crop.x}:${crop.y}`

  const timeline = buildVideoTimeline(frames, { maxDurationSec, holdLastMs })

  const ffconcatPath = path.join(framesDir, 'frames.ffconcat')
  const lines = ['ffconcat version 1.0']
  for (let i = 0; i < frames.length; i++) {
    const dt = timeline.frameDurations[i]
    lines.push(`file '${frames[i].file.replace(/\\/g, '/')}'`)
    lines.push(`duration ${dt.toFixed(4)}`)
  }
  lines.push(`file '${frames[frames.length - 1].file.replace(/\\/g, '/')}'`)
  fs.writeFileSync(ffconcatPath, lines.join('\n'), 'utf8')

  const assContent = generateOverlayAss({
    events,
    frames,
    timeline,
    crop,
    outputWidth: evenW,
    outputHeight: evenH,
    overlay,
    themeKey
  })
  let assFilter = ''
  if (assContent) {
    const assPath = path.join(framesDir, `overlay-${evenW}x${evenH}-${crop.x}x${crop.y}.ass`)
    fs.writeFileSync(assPath, assContent, 'utf8')
    assFilter = `,ass='${escapeFfmpegFilterPath(assPath)}'`
  }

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
          `${cropFilter},fps=24${assFilter}`,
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
          `${cropFilter},fps=24${assFilter}`,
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
          `${cropFilter},fps=12${assFilter},split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`,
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
    outputs.push(
      encodeStill({
        ffmpegPath,
        input: posterSource,
        outPath: path.join(outDir, `${baseName}-poster.webp`),
        lossless: false,
        filter: cropFilter
      })
    )
  }

  return outputs
}
