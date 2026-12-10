const DEFAULT_OVERLAY_CONFIG = {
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
}

const KEY_LABELS = {
  control: 'Ctrl',
  controlormeta: 'Ctrl',
  ctrl: 'Ctrl',
  shift: 'Shift',
  alt: 'Alt',
  escape: 'Esc',
  esc: 'Esc',
  enter: 'Enter',
  return: 'Enter',
  backspace: 'Backspace',
  delete: 'Del',
  del: 'Del',
  space: 'Space',
  tab: 'Tab',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  home: 'Home',
  end: 'End',
  insert: 'Ins'
}

const VALID_KEY_POSITIONS = new Set([
  'bottom-right',
  'bottom-left',
  'bottom-center',
  'top-right',
  'top-left'
])

export function normalizeOverlaySection(sectionValue, defaults) {
  if (typeof sectionValue === 'boolean') {
    return { ...defaults, enabled: sectionValue }
  }
  if (sectionValue && typeof sectionValue === 'object' && !Array.isArray(sectionValue)) {
    return { ...defaults, ...sectionValue }
  }
  return { ...defaults }
}

export function normalizeOverlayConfig(overlay) {
  const raw = overlay && typeof overlay === 'object' && !Array.isArray(overlay) ? overlay : {}
  const cursor = normalizeOverlaySection(raw.cursor, DEFAULT_OVERLAY_CONFIG.cursor)
  const keys = normalizeOverlaySection(raw.keys, DEFAULT_OVERLAY_CONFIG.keys)

  cursor.enabled = Boolean(cursor.enabled)
  cursor.scale = typeof cursor.scale === 'number' && cursor.scale > 0 ? cursor.scale : 1
  cursor.clickRipple = cursor.clickRipple !== false
  cursor.clickColor = typeof cursor.clickColor === 'string' && cursor.clickColor.trim() ? cursor.clickColor.trim() : null
  cursor.smoothMove = cursor.smoothMove !== false
  cursor.moveDurationMs =
    typeof cursor.moveDurationMs === 'number' && cursor.moveDurationMs >= 0
      ? cursor.moveDurationMs
      : DEFAULT_OVERLAY_CONFIG.cursor.moveDurationMs

  keys.enabled = Boolean(keys.enabled)
  keys.position = VALID_KEY_POSITIONS.has(keys.position) ? keys.position : 'bottom-right'
  keys.durationMs =
    typeof keys.durationMs === 'number' && keys.durationMs >= 100
      ? keys.durationMs
      : DEFAULT_OVERLAY_CONFIG.keys.durationMs
  keys.fontSize =
    typeof keys.fontSize === 'number' && keys.fontSize >= 8 ? keys.fontSize : DEFAULT_OVERLAY_CONFIG.keys.fontSize
  keys.shortcutsOnly = Boolean(keys.shortcutsOnly)
  keys.fontFamily = typeof keys.fontFamily === 'string' ? keys.fontFamily.trim() : ''

  return { cursor, keys }
}

export function formatKeyTokens(rawKey, platform = process.platform) {
  const input = String(rawKey ?? '')
  if (!input) return []

  let parts
  if (input === '+') {
    parts = ['+']
  } else if (input.endsWith('++')) {
    parts = [...input.slice(0, -2).split('+').filter(Boolean), '+']
  } else {
    parts = input.split('+').filter(Boolean)
  }

  return parts.map((token) => {
    if (token === ' ') return 'Space'
    const trimmed = token.trim()
    const lower = trimmed.toLowerCase()
    if (lower === 'meta') {
      return platform === 'darwin' ? 'Cmd' : 'Meta'
    }
    if (KEY_LABELS[lower]) {
      return KEY_LABELS[lower]
    }
    if (/^f([1-9]|1[0-2])$/i.test(trimmed)) {
      return trimmed.toUpperCase()
    }
    if (trimmed.length === 1 && /[a-z]/i.test(trimmed)) {
      return trimmed.toUpperCase()
    }
    return trimmed
  })
}

export function isShortcutKey(rawKey) {
  const key = String(rawKey ?? '').trim()
  if (!key) return false
  if (key.length > 1 && key.includes('+')) return true
  if (/^f([1-9]|1[0-2])$/i.test(key)) return true
  if (key.toLowerCase() === 'escape' || key.toLowerCase() === 'esc') return true
  return false
}

function parseHexRgb(hex) {
  let clean = String(hex || '').trim().replace(/^#/, '')
  if (clean.length === 3) {
    clean = clean
      .split('')
      .map((c) => c + c)
      .join('')
  }
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Invalid hex color "${hex}". Expected #RRGGBB or #RGB.`)
  }
  const r = clean.slice(0, 2).toUpperCase()
  const g = clean.slice(2, 4).toUpperCase()
  const b = clean.slice(4, 6).toUpperCase()
  return { r, g, b }
}

export function hexToAssColor(hex, alpha = 0) {
  const { r, g, b } = parseHexRgb(hex)
  const clamped = Math.max(0, Math.min(1, Number(alpha) || 0))
  const aa = Math.round(clamped * 255)
    .toString(16)
    .toUpperCase()
    .padStart(2, '0')
  return `&H${aa}${b}${g}${r}`
}

function hexToAssBgrTag(hex) {
  const { r, g, b } = parseHexRgb(hex)
  return `&H${b}${g}${r}&`
}

function alphaToAssTag(alpha) {
  const clamped = Math.max(0, Math.min(1, Number(alpha) || 0))
  const aa = Math.round(clamped * 255)
    .toString(16)
    .toUpperCase()
    .padStart(2, '0')
  return `&H${aa}&`
}

export function formatAssTime(seconds) {
  const totalCs = Math.max(0, Math.round(seconds * 100))
  const cs = totalCs % 100
  const totalSec = Math.floor(totalCs / 100)
  const sec = totalSec % 60
  const totalMin = Math.floor(totalSec / 60)
  const min = totalMin % 60
  const hr = Math.floor(totalMin / 60)
  return `${hr}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

export function buildVideoTimeline(frames, { maxDurationSec, holdLastMs = 800 } = {}) {
  if (!Array.isArray(frames) || frames.length === 0) {
    return {
      rawDeltas: [],
      rawTotalSec: 0,
      timeScale: 1,
      frameDurations: [],
      frameStartVideoSec: [],
      totalVideoSec: 0
    }
  }

  const rawDeltas = []
  let rawTotalSec = 0
  for (let i = 0; i < frames.length - 1; i++) {
    const dt = Math.max(0.02, Math.min(2.0, frames[i + 1].timestampSec - frames[i].timestampSec))
    rawDeltas.push(dt)
    rawTotalSec += dt
  }

  const timeScale =
    maxDurationSec && rawTotalSec > maxDurationSec ? maxDurationSec / rawTotalSec : 1

  const frameDurations = []
  const frameStartVideoSec = []
  let cursorSec = 0

  for (let i = 0; i < frames.length; i++) {
    frameStartVideoSec.push(cursorSec)
    const dt =
      i < frames.length - 1
        ? Math.max(0.02, rawDeltas[i] * timeScale)
        : Math.max(0.05, holdLastMs / 1000)
    frameDurations.push(dt)
    cursorSec += dt
  }

  return {
    rawDeltas,
    rawTotalSec,
    timeScale,
    frameDurations,
    frameStartVideoSec,
    totalVideoSec: cursorSec
  }
}

export function mapTimestampToVideoSec(timestampSec, frames, timeline) {
  if (!frames || frames.length === 0 || !timeline || timeline.totalVideoSec <= 0) {
    return 0
  }

  if (frames.length === 1) {
    const delta = timestampSec - frames[0].timestampSec
    return Math.max(0, Math.min(timeline.totalVideoSec, delta))
  }

  if (timestampSec <= frames[0].timestampSec) {
    return 0
  }

  const lastIdx = frames.length - 1
  if (timestampSec >= frames[lastIdx].timestampSec) {
    const lastStart = timeline.frameStartVideoSec[lastIdx]
    const lastDuration = timeline.frameDurations[lastIdx]
    const extra = (timestampSec - frames[lastIdx].timestampSec) * timeline.timeScale
    return Math.max(0, Math.min(timeline.totalVideoSec, lastStart + Math.min(lastDuration, extra)))
  }

  let lo = 0
  let hi = lastIdx - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (timestampSec < frames[mid].timestampSec) {
      hi = mid - 1
    } else if (timestampSec > frames[mid + 1].timestampSec) {
      lo = mid + 1
    } else {
      const span = frames[mid + 1].timestampSec - frames[mid].timestampSec
      const frac = span > 0 ? (timestampSec - frames[mid].timestampSec) / span : 0
      const videoSpan = timeline.frameStartVideoSec[mid + 1] - timeline.frameStartVideoSec[mid]
      return timeline.frameStartVideoSec[mid] + frac * videoSpan
    }
  }

  return 0
}

export function escapeFfmpegFilterPath(filePath) {
  return String(filePath).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")
}

// \p4 scales coordinates by 8x integer subpixels for maximum libass compatibility.
const P4_SCALE = 8
function p4(val) {
  return Math.round(val * P4_SCALE)
}

function buildRoundedRectPath(w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  const k = radius * 0.5522847498
  return [
    `m ${p4(radius)} 0`,
    `l ${p4(w - radius)} 0`,
    `b ${p4(w - radius + k)} 0 ${p4(w)} ${p4(radius - k)} ${p4(w)} ${p4(radius)}`,
    `l ${p4(w)} ${p4(h - radius)}`,
    `b ${p4(w)} ${p4(h - radius + k)} ${p4(w - radius + k)} ${p4(h)} ${p4(w - radius)} ${p4(h)}`,
    `l ${p4(radius)} ${p4(h)}`,
    `b ${p4(radius - k)} ${p4(h)} 0 ${p4(h - radius + k)} 0 ${p4(h - radius)}`,
    `l 0 ${p4(radius)}`,
    `b 0 ${p4(radius - k)} ${p4(radius - k)} 0 ${p4(radius)} 0`
  ].join(' ')
}

function buildCirclePath(radius) {
  const d = radius * 2
  const k = radius * 0.5522847498
  return [
    `m ${p4(radius)} 0`,
    `b ${p4(radius + k)} 0 ${p4(d)} ${p4(radius - k)} ${p4(d)} ${p4(radius)}`,
    `b ${p4(d)} ${p4(radius + k)} ${p4(radius + k)} ${p4(d)} ${p4(radius)} ${p4(d)}`,
    `b ${p4(radius - k)} ${p4(d)} 0 ${p4(radius + k)} 0 ${p4(radius)}`,
    `b 0 ${p4(radius - k)} ${p4(radius - k)} 0 ${p4(radius)} 0`
  ].join(' ')
}

function buildCursorArrowPath(scale) {
  const pts = [
    [0, 0],
    [0, 18],
    [4.5, 14],
    [7.5, 20.5],
    [10.2, 19.3],
    [7.2, 12.8],
    [13, 12.8]
  ]
  const [first, ...rest] = pts.map(([x, y]) => [p4(x * scale), p4(y * scale)])
  return `m ${first[0]} ${first[1]} ` + rest.map(([x, y]) => `l ${x} ${y}`).join(' ')
}

function estimateTextWidth(text, fontSize) {
  let width = 0
  for (const ch of String(text)) {
    if ('ilI1|!.,:;\'"`'.includes(ch)) {
      width += fontSize * 0.34
    } else if ('mwMW@%'.includes(ch)) {
      width += fontSize * 0.86
    } else if ('↑↓←→'.includes(ch)) {
      width += fontSize * 0.72
    } else if (ch >= 'A' && ch <= 'Z') {
      width += fontSize * 0.68
    } else if (ch === ' ') {
      width += fontSize * 0.35
    } else {
      width += fontSize * 0.58
    }
  }
  return width
}

function defaultFontForPlatform(platform = process.platform) {
  if (platform === 'win32') return 'Segoe UI'
  if (platform === 'darwin') return 'Helvetica Neue'
  return 'DejaVu Sans'
}

function getThemePalette(themeKey, customClickColor) {
  const isLight = String(themeKey || '').toLowerCase().includes('light')
  if (isLight) {
    return {
      isLight: true,
      rippleColor: customClickColor || '#0284C7',
      pillFill: '#FFFFFF',
      pillAlpha: 0.06,
      pillBorder: '#D0D7DE',
      capFill: '#F6F8FA',
      capAlpha: 0.02,
      capBorder: '#AFB8C1',
      keyText: '#1F2328',
      plusText: '#57606A'
    }
  }
  return {
    isLight: false,
    rippleColor: customClickColor || '#38BDF8',
    pillFill: '#161B22',
    pillAlpha: 0.1,
    pillBorder: '#30363D',
    capFill: '#21262D',
    capAlpha: 0.04,
    capBorder: '#484F58',
    keyText: '#F0F6FC',
    plusText: '#8B949E'
  }
}

export function generateOverlayAss({
  events = [],
  frames = [],
  timeline,
  crop = { x: 0, y: 0 },
  outputWidth,
  outputHeight,
  overlay,
  themeKey = 'dark'
}) {
  const cfg = normalizeOverlayConfig(overlay)
  if (!cfg.cursor.enabled && !cfg.keys.enabled) return null
  if (!frames || frames.length === 0 || !timeline || timeline.totalVideoSec <= 0) return null
  if (!events || events.length === 0) return null

  const palette = getThemePalette(themeKey, cfg.cursor.clickColor)
  const fontFamily = cfg.keys.fontFamily || defaultFontForPlatform()
  const dialogues = []

  // --- 1. Mouse Cursor (Layer 20) & Click Ripple (Layer 10) ---
  if (cfg.cursor.enabled) {
    const mouseMoves = []
    const mouseClicks = []

    for (const ev of events) {
      if (ev.type === 'mouseMove') {
        mouseMoves.push({
          cx: ev.x - crop.x,
          cy: ev.y - crop.y,
          t: mapTimestampToVideoSec(ev.timestampSec, frames, timeline)
        })
      } else if (ev.type === 'mouseClick') {
        const cx = ev.x - crop.x
        const cy = ev.y - crop.y
        const t = mapTimestampToVideoSec(ev.timestampSec, frames, timeline)
        mouseClicks.push({ cx, cy, t, clickCount: ev.clickCount || 1 })
        if (
          mouseMoves.length === 0 ||
          Math.hypot(mouseMoves[mouseMoves.length - 1].cx - cx, mouseMoves[mouseMoves.length - 1].cy - cy) > 0.5
        ) {
          mouseMoves.push({ cx, cy, t })
        }
      }
    }

    if (mouseMoves.length > 0) {
      mouseMoves.sort((a, b) => a.t - b.t)
      const arrowPath = buildCursorArrowPath(cfg.cursor.scale)
      const borderWidth = (1.6 * cfg.cursor.scale).toFixed(2)
      const cursorTagPrefix = `\\an7\\bord${borderWidth}\\shad1.5\\1c&H141414&\\3c&HFFFFFF&\\4c&H000000&\\1a&H00&\\3a&H00&\\4a&H70&`

      const segments = []
      for (let i = 0; i < mouseMoves.length; i++) {
        const curr = mouseMoves[i]
        const next = mouseMoves[i + 1]
        const startT = curr.t
        const endT = next ? next.t : timeline.totalVideoSec
        if (endT - startT < 0.005) continue

        const isFirst = segments.length === 0
        const fad = isFirst ? '\\fad(80,0)' : ''
        const moved =
          next && (Math.abs(next.cx - curr.cx) >= 0.5 || Math.abs(next.cy - curr.cy) >= 0.5)
        const posTag = moved
          ? `\\move(${curr.cx.toFixed(1)},${curr.cy.toFixed(1)},${next.cx.toFixed(1)},${next.cy.toFixed(1)})`
          : `\\pos(${curr.cx.toFixed(1)},${curr.cy.toFixed(1)})`

        segments.push(
          `Dialogue: 20,${formatAssTime(startT)},${formatAssTime(endT)},Overlay,,0,0,0,,{${cursorTagPrefix}${posTag}${fad}\\p4}${arrowPath}{\\p0}`
        )
      }

      if (segments.length === 0) {
        const only = mouseMoves[mouseMoves.length - 1]
        const startT = Math.max(0, Math.min(only.t, timeline.totalVideoSec - 0.05))
        segments.push(
          `Dialogue: 20,${formatAssTime(startT)},${formatAssTime(timeline.totalVideoSec)},Overlay,,0,0,0,,{${cursorTagPrefix}\\pos(${only.cx.toFixed(1)},${only.cy.toFixed(1)})\\fad(80,0)\\p4}${arrowPath}{\\p0}`
        )
      }

      dialogues.push(...segments)
    }

    if (cfg.cursor.clickRipple && mouseClicks.length > 0) {
      const circlePath = buildCirclePath(16)
      const rippleColorTag = hexToAssBgrTag(palette.rippleColor)

      for (const click of mouseClicks) {
        const count = Math.min(3, Math.max(1, click.clickCount || 1))
        for (let n = 0; n < count; n++) {
          const startT = click.t + n * 0.11
          if (startT >= timeline.totalVideoSec) continue
          const endT = Math.min(timeline.totalVideoSec, startT + 0.36)
          const animMs = Math.max(60, Math.round((endT - startT) * 1000))
          const tags = [
            `\\an5`,
            `\\pos(${click.cx.toFixed(1)},${click.cy.toFixed(1)})`,
            `\\1c${rippleColorTag}`,
            `\\3c${rippleColorTag}`,
            `\\bord2.4`,
            `\\shad0`,
            `\\1a&HD8&`,
            `\\3a&H18&`,
            `\\fscx35\\fscy35`,
            `\\t(0,${animMs},0.55,\\fscx175\\fscy175\\1a&HFF&\\3a&HFF&)`,
            `\\p4`
          ].join('')
          dialogues.push(
            `Dialogue: 10,${formatAssTime(startT)},${formatAssTime(endT)},Overlay,,0,0,0,,{${tags}}${circlePath}{\\p0}`
          )
        }
      }
    }
  }

  // --- 2. Keystroke Badges (Layers 30, 31, 32) ---
  if (cfg.keys.enabled) {
    const rawKeyEvents = events.filter((ev) => {
      if (ev.type !== 'keyPress') return false
      if (cfg.keys.shortcutsOnly && !ev.forceShow) {
        return isShortcutKey(ev.rawKey)
      }
      return true
    })

    const keySegments = rawKeyEvents
      .map((ev) => {
        const tokens =
          Array.isArray(ev.tokens) && ev.tokens.length > 0 ? ev.tokens : formatKeyTokens(ev.rawKey)
        const startSec = mapTimestampToVideoSec(ev.timestampSec, frames, timeline)
        const durationSec = (ev.durationMs ?? cfg.keys.durationMs) / 1000
        const endSec = Math.min(timeline.totalVideoSec, startSec + durationSec)
        return { tokens, startSec, endSec }
      })
      .filter((seg) => seg.tokens.length > 0 && seg.startSec < timeline.totalVideoSec)
      .sort((a, b) => a.startSec - b.startSec)

    for (let i = 0; i < keySegments.length - 1; i++) {
      const curr = keySegments[i]
      const next = keySegments[i + 1]
      curr.endSec = Math.min(curr.endSec, Math.max(curr.startSec + 0.14, next.startSec - 0.03))
    }

    const fontSize = cfg.keys.fontSize
    const capPadX = Math.round(fontSize * 0.65)
    const minCapW = Math.round(fontSize * 1.9)
    const capH = Math.round(fontSize * 1.85)
    const plusGapW = Math.round(fontSize * 1.05)
    const pillPadX = 10
    const pillPadY = 7
    const pillRadius = 10
    const capRadius = 6
    const marginX = 16
    const marginY = 14

    const pillFillTag = hexToAssBgrTag(palette.pillFill)
    const pillAlphaTag = alphaToAssTag(palette.pillAlpha)
    const pillBorderTag = hexToAssBgrTag(palette.pillBorder)
    const capFillTag = hexToAssBgrTag(palette.capFill)
    const capAlphaTag = alphaToAssTag(palette.capAlpha)
    const capBorderTag = hexToAssBgrTag(palette.capBorder)
    const keyTextTag = hexToAssBgrTag(palette.keyText)
    const plusTextTag = hexToAssBgrTag(palette.plusText)

    for (const seg of keySegments) {
      if (seg.endSec - seg.startSec < 0.04) continue

      const capWidths = seg.tokens.map((tok) =>
        Math.max(minCapW, Math.round(estimateTextWidth(tok, fontSize) + capPadX * 2))
      )
      const capsRowW =
        capWidths.reduce((acc, w) => acc + w, 0) + Math.max(0, seg.tokens.length - 1) * plusGapW
      const pillW = capsRowW + pillPadX * 2
      const pillH = capH + pillPadY * 2

      let pillX
      let pillY
      switch (cfg.keys.position) {
        case 'bottom-left':
          pillX = marginX
          pillY = outputHeight - marginY - pillH
          break
        case 'bottom-center':
          pillX = Math.round((outputWidth - pillW) / 2)
          pillY = outputHeight - marginY - pillH
          break
        case 'top-right':
          pillX = outputWidth - marginX - pillW
          pillY = marginY
          break
        case 'top-left':
          pillX = marginX
          pillY = marginY
          break
        case 'bottom-right':
        default:
          pillX = outputWidth - marginX - pillW
          pillY = outputHeight - marginY - pillH
          break
      }

      pillX = Math.max(4, Math.min(outputWidth - pillW - 4, pillX))
      pillY = Math.max(4, Math.min(outputHeight - pillH - 4, pillY))

      const startStr = formatAssTime(seg.startSec)
      const endStr = formatAssTime(seg.endSec)
      const fadeMs = Math.min(70, Math.round((seg.endSec - seg.startSec) * 250))
      const fadeOutMs = Math.min(150, Math.round((seg.endSec - seg.startSec) * 400))
      const fadTag = `\\fad(${fadeMs},${fadeOutMs})`

      // Layer 30: Outer container pill
      const pillPath = buildRoundedRectPath(pillW, pillH, pillRadius)
      const pillShadow = palette.isLight ? '\\shad2\\4c&H000000&\\4a&HC8&' : '\\shad2\\4c&H000000&\\4a&H80&'
      dialogues.push(
        `Dialogue: 30,${startStr},${endStr},Overlay,,0,0,0,,{\\an7\\pos(${pillX},${pillY})\\bord1\\1c${pillFillTag}\\1a${pillAlphaTag}\\3c${pillBorderTag}\\3a&H10&${pillShadow}${fadTag}\\p4}${pillPath}{\\p0}`
      )

      // Layers 31 & 32: Individual keycaps + text + '+' separators
      let cursorX = pillX + pillPadX
      const capY = pillY + pillPadY
      const capCenterY = capY + capH / 2

      for (let i = 0; i < seg.tokens.length; i++) {
        const capW = capWidths[i]
        const capPath = buildRoundedRectPath(capW, capH, capRadius)
        dialogues.push(
          `Dialogue: 31,${startStr},${endStr},Overlay,,0,0,0,,{\\an7\\pos(${cursorX},${capY})\\bord1\\shad0\\1c${capFillTag}\\1a${capAlphaTag}\\3c${capBorderTag}\\3a&H10&${fadTag}\\p4}${capPath}{\\p0}`
        )

        const capCenterX = cursorX + capW / 2
        const safeText = seg.tokens[i].replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}')
        dialogues.push(
          `Dialogue: 32,${startStr},${endStr},KeyText,,0,0,0,,{\\an5\\pos(${capCenterX.toFixed(1)},${capCenterY.toFixed(1)})\\fs${fontSize}\\b1\\bord0\\shad0\\1c${keyTextTag}\\1a&H00&${fadTag}}${safeText}`
        )

        cursorX += capW
        if (i < seg.tokens.length - 1) {
          const plusCenterX = cursorX + plusGapW / 2
          const plusFontSize = Math.max(10, fontSize - 1)
          dialogues.push(
            `Dialogue: 32,${startStr},${endStr},KeyText,,0,0,0,,{\\an5\\pos(${plusCenterX.toFixed(1)},${capCenterY.toFixed(1)})\\fs${plusFontSize}\\b0\\bord0\\shad0\\1c${plusTextTag}\\1a&H00&${fadTag}}+`
          )
          cursorX += plusGapW
        }
      }
    }
  }

  if (dialogues.length === 0) return null

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${outputWidth}`,
    `PlayResY: ${outputHeight}`,
    'ScaledBorderAndShadow: yes',
    'WrapStyle: 2',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Overlay,${fontFamily},${cfg.keys.fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    `Style: KeyText,${fontFamily},${cfg.keys.fontSize},${hexToAssColor(palette.keyText, 0)},&H000000FF,&H00000000,&H00000000,1,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...dialogues
  ]

  return header.join('\n') + '\n'
}
