#!/usr/bin/env node
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadScenes } from '../src/config.mjs'
import { runScenes } from '../src/runner.mjs'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function printHelp() {
  console.log(`Nikrun Scene Runner

Usage:
  scene-runner <scenes-dir-or-file> [options]

Options:
  --only <id1,id2>     Run only the specified scene IDs
  --theme <dark|light> Override configured themes (comma-separated)
  --list               List resolved scenes without launching VS Code
  -h, --help           Show this help message

Environment:
  SCENE_RUNNER_VSCODE  Override path to VS Code binary (Code.exe / code)
  FFMPEG_PATH          Override path to ffmpeg binary
`)
}

function parseArgs(argv) {
  const opts = {
    target: null,
    only: [],
    themeOverride: [],
    list: false,
    help: false
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '--list') {
      opts.list = true
    } else if (arg === '--only' && i + 1 < argv.length) {
      opts.only.push(
        ...argv[++i]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    } else if (arg === '--theme' && i + 1 < argv.length) {
      opts.themeOverride.push(
        ...argv[++i]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    } else if (!arg.startsWith('-') && !opts.target) {
      opts.target = arg
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`)
    }
  }

  return opts
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help || !opts.target) {
    printHelp()
    process.exit(opts.help ? 0 : 2)
  }

  const scenes = loadScenes(opts.target, {
    only: opts.only,
    themeOverride: opts.themeOverride
  })

  if (scenes.length === 0) {
    console.log('No matching scenes found.')
    return
  }

  if (opts.list) {
    for (const s of scenes) {
      console.log(
        `${s.id}  themes=[${s.themes.join(',')}]  crop=${s.crop.region}:${s.crop.width}x${s.crop.height}  -> ${s.outputDir}`
      )
    }
    return
  }

  await runScenes(scenes, packageRoot)
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
