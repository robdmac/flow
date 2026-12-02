// REVISION: flow-v195-system
//
// The system: the agent's work as a diagram of where it goes, after Aleksei
// Volodin's lot-map (MIT, github.com/alexeyw/lot-map), drawn as a systems
// diagram is: boxes on thin lines that run straight and turn square, over the
// terminal's own background, in lot-map's colors: greys, and gold for what's
// at work. A hub, CLAUDE (or the model) inside, its box filling round from the
// top as the context window does (amber past 70%, red past 90%), the share on
// its top and the model on its bottom; and a box for each kind of work, its
// name and how often the work has reached it inside: you, the model, reading,
// editing, the shell, any other tool, subagents. Only the work moves it,
// never the level: each piece of work (`work`, Activity's log) sends a gold
// light out along the line to its box, which lights gold and glows as it
// arrives; a subagent's own work goes as a smaller one. A line wears
// brighter with the traffic along it, heavy once well worn, and cools again
// over a minute or so; a box whose work failed turns red till you next speak.
// Every box has a track of its own from the hub, never shared, running behind
// the boxes between.
// Nothing happening, nothing moves. Each subagent runs out along the line to
// the agents box and round its edge while it works (crew.ts): still while it
// rests, blinking while it waits on you, home along the line when it's done
// (or dropping away, red, when it failed). While Claude waits on you your box
// breathes, a lamp through the sepia. In the band the tracks leave the hub's
// sides a row each (the farthest over its top, dropping into its box); in the
// spine they run down side by side from the hub, each into its own box from
// above (a trunk, a ring and a name for each, where the pane is too short for
// boxes). With no work fed to it (a
// preview, the picker's thumbnail) it makes up its own, as busy as the level.
// No layers: it's silent.

import type { Station, WorkEvent } from './activity'
import type { AgentDial } from './agents'
import { Rng, type Cells } from './cells'
import { beckon, Crew, failed, finished, type AgentMark } from './crew'
import { PixelScene, type Dials, type Painter } from './pixel-scene'
import { clamp, grey, mix } from './pixels'
import { defineScene } from './scene-def'

const STATIONS: readonly Station[] = ['you', 'model', 'read', 'edit', 'shell', 'tools', 'agents']
const AGENTS = STATIONS.indexOf('agents')
const YOU = STATIONS.indexOf('you')
const at = (s: Station) => STATIONS.indexOf(s)

/** lot-map's: greys at rest, gold at work. */
const GOLD = 0xf0b45a
const GOLD_DIM = 0x9a7740
/** The glow inside a box the work just reached (its cells' background). */
const GLOW = 0x4a3a1e
const GLOW_FAINT = 0x1d1a16
const GLOW_BAD = 0x4a1e1e
/** A line at rest, and fully worn. */
const LINE = 0x3f4552
const LINE_WORN = 0x8d939f
const RING = 0x6f7581
const NAME = 0x8b919c
const NAME_LIT = 0xf2ede2
const COUNT = 0x5d6470
const HUB_TEXT = 0xd9dce2
/** The hub's edge as the context fills: pale, amber past 70%, red past 90%; and the rest of it. */
const CONTEXT = [0xd8dbe2, 0xf2b84e, 0xff5a4f] as const
const HUB_DIM = 0x3f4552
const ERROR = 0xff5a4f
/** The companions' colors, by slot. */
const MATE = [0x9ad0ff, 0xffd27f, 0xb5f28a, 0xff9ecb, 0xc7b3ff, 0x7fe0d0] as const
/** The tints: everything grey and dimmed (smoke), or cast blue (blue). */
const SMOKE = 0x404040
const BLUE = 0x8fb4ff

/** Which ways a cell's line goes: up, right, down, left. */
const UP = 1
const RIGHT = 2
const DOWN = 4
const LEFT = 8
/** A line's glyph for the ways it goes, light and (well worn) heavy. */
const LIGHT = ' │─╰││╭├─╯─┴╮┤┬┼'
const HEAVY = ' ┃━┗┃┃┏┣━┛━┻┓┫┳╋'
const DOT = 0x25cf
const SMALL = 0x2022
/** A station too tight for a box: a ring at rest, a ring lit. */
const STOP = 0x25cb
const STOP_LIT = 0x25c9

/** A light's pace along its line, in cells a frame. */
const PULSE_PACE = 1.6
/** How long a station stays lit after a light reaches it (its glow fades by this a frame: about 2 s). */
const LIT_FADE = 0.035
/** How fast a line's wear cools (a frame): about a minute to fade at 14 fps. */
const WEAR_COOL = 0.9975
/** Wear at which a line is as bright as it gets, and heavy. */
const WORN = 12
/** Lights at once, at most: a burst past it lights its stations without a run out. */
const PULSES = 40
/** Made-up work a frame at level 10 (no work fed: a preview, a thumbnail). */
const DEMO_RATE = 0.12
/** The made-up work's kinds, weighted as a session's run (the model and reads most). */
const DEMO: readonly Station[] = ['model', 'model', 'model', 'read', 'read', 'read', 'edit', 'edit', 'shell', 'shell', 'tools']
/** A box's width over its name's: its sides, a space either side, and room for a count. */
const BOX_PAD = 8
/** Where a box sits in the band and how its track reaches it: on the line, under it, level with the hub, or dropping in from over the hub. */
type Place = 'top' | 'bottom' | 'middle' | 'drop'
/** The band's boxes, columns outward from the hub, left then right; a column's boxes as wide. */
const BAND: readonly (readonly (readonly (readonly [Station, Place])[])[])[] = [
  [[['agents', 'top'], ['model', 'bottom']], [['you', 'middle']]],
  [[['read', 'top'], ['edit', 'bottom']], [['shell', 'middle']], [['tools', 'drop']]],
]

interface Pulse {
  /** The station it runs to. */
  to: number
  /** Where it is along the line, 0 (the hub) .. 1 (its station), and which way it's going. */
  p: number
  back: boolean
  sub: boolean
  failed: boolean
}

interface Box {
  l: number
  t: number
  r: number
  b: number
}

/** A station as laid out: its box (or, too tight, a ring at `node`), its name's place, its edge clockwise. */
interface Stop {
  box?: Box
  node: number
  name: { row: number; col: number; width: number; right: boolean }
  edge: number[]
}

/** A cell, as column and row. */
type Cell = readonly [number, number]

export class SystemMap extends PixelScene {
  agents?: readonly AgentDial[]
  work?: readonly WorkEvent[]
  context?: number
  model?: string
  private readonly rng: Rng
  private readonly crew = new Crew(MATE.length, 24, 36)
  private across = 0
  private down = 0
  private spine = false
  /** The hub's box, and its edge clockwise from the top's middle. */
  private hub: Box = { l: 0, t: 0, r: 0, b: 0 }
  private hubEdge: number[] = []
  /** Each station: its box or ring, and its line's cells from the hub's edge out to it. */
  private stops: Stop[] = []
  private routes: number[][] = []
  /** Which ways each cell's track goes and each box's edge (apart: a track behind a box never joins it), the tracks through it, the boxes whose edge it is. */
  private lines = new Uint8Array(0)
  private frames = new Uint8Array(0)
  private through = new Map<number, number[]>()
  private owners = new Map<number, number[]>()
  private readonly pulses: Pulse[] = []
  /** Each station's glow (a light just reached it) and the wear on its line. */
  private readonly lit = new Float64Array(STATIONS.length)
  private readonly wear = new Float64Array(STATIONS.length)
  /** Failures at each station since you last spoke, and the work that's reached each since the scene came on. */
  private readonly errors = new Int32Array(STATIONS.length)
  private readonly counts = new Int32Array(STATIONS.length)
  /** The last piece of work taken (-1: none yet). */
  private seen = -1
  private kSmoke = 0
  private kBlue = 0
  private shownContext = 0
  /** Your station's lamp this frame (-1: none): the overlay draws it in the color the sepia leaves. */
  private lamp = -1

  constructor(seed = 1) {
    super(seed)
    this.rng = new Rng(seed)
  }

  /** Where each companion is drawn: desktop's hover cards for its agent. */
  agentMarks(): readonly AgentMark[] {
    return this.strength > 0 ? this.crew.marks : []
  }

  private cell(c: number, r: number): number {
    return c >= 0 && r >= 0 && c < this.across && r < this.down ? r * this.across + c : -1
  }

  private join(into: Uint8Array, c: number, r: number, w: number): void {
    const k = this.cell(c, r)
    if (k >= 0) into[k]! |= w
  }

  /** A box's edge into `ways`, clockwise from its top left; `owner` its station (-1: the hub). */
  private outline(b: Box, owner: number): number[] {
    const edge: number[] = []
    const add = (c: number, r: number, w: number) => {
      this.join(this.frames, c, r, w)
      const k = this.cell(c, r)
      if (k < 0) return
      edge.push(k)
      if (owner >= 0) {
        const list = this.owners.get(k) ?? []
        list.push(owner)
        this.owners.set(k, list)
      }
    }
    for (let c = b.l; c <= b.r; c++) add(c, b.t, (c > b.l ? LEFT : 0) | (c < b.r ? RIGHT : 0) | (c === b.l || c === b.r ? DOWN : 0))
    for (let r = b.t + 1; r < b.b; r++) add(b.r, r, UP | DOWN)
    for (let c = b.r; c >= b.l; c--) add(c, b.b, (c > b.l ? LEFT : 0) | (c < b.r ? RIGHT : 0) | (c === b.l || c === b.r ? UP : 0))
    for (let r = b.b - 1; r > b.t; r--) add(b.l, r, UP | DOWN)
    return edge
  }

  protected resize(d: Dials): void {
    const C = (this.across = d.columns)
    const R = (this.down = d.rows)
    this.spine = d.tall
    this.lines = new Uint8Array(C * R)
    this.frames = new Uint8Array(C * R)
    this.through = new Map()
    this.owners = new Map()
    this.routes = []
    this.stops = []
    if (d.tall) this.spineLayout(C, R)
    else this.bandLayout(C, R)
    // The hub's box: its edge clockwise from the top's middle (the context fills it from there).
    const edge = this.outline(this.hub, -1)
    const half = (this.hub.r - this.hub.l) >> 1
    this.hubEdge = [...edge.slice(half), ...edge.slice(0, half)]
    this.crew.room = d.tall ? 4 : MATE.length
  }

  /** The band: the hub in the middle, its tracks out of its sides a row each, the boxes in columns either side. */
  private bandLayout(C: number, R: number): void {
    const line = Math.max(2, (R - 1) >> 1)
    const cx = C >> 1
    const hw = C >= 150 ? 9 : 7
    this.hub = { l: cx - hw, t: line - 1, r: cx + hw, b: line + 1 }
    BAND.forEach((columns, k) => {
      const right = k === 1
      const from = right ? this.hub.r + 1 : 0
      const to = right ? C - 1 : this.hub.l - 1
      const room = to - from + 1
      const wide = (col: readonly (readonly [Station, Place])[], pad: number) => Math.max(...col.map(([s]) => s.length)) + pad
      const total = (pad: number) => columns.reduce((n, col) => n + wide(col, pad), 0)
      const pad = [BOX_PAD, BOX_PAD - 2, BOX_PAD - 4].find(p => total(p) + columns.length + 1 <= room) ?? BOX_PAD - 4
      const gap = Math.max(1, Math.min(20, Math.floor((room - total(pad)) / (columns.length + 1))))
      const side = right ? this.hub.r : this.hub.l
      let pos = right ? from + gap : to - gap
      for (const col of columns) {
        const w = wide(col, pad)
        const span = right ? { l: pos, r: pos + w - 1 } : { l: pos - w + 1, r: pos }
        pos = right ? span.r + 1 + gap : span.l - 1 - gap
        for (const [s, place] of col) {
          const i = at(s)
          const t = place === 'top' ? line - 2 : place === 'bottom' ? line : line - 1
          const b: Box = { ...span, t, b: t + 2 }
          const edge = this.outline(b, i)
          const near = right ? b.l : b.r
          const mid = (b.l + b.r) >> 1
          let entry: Cell
          if (place === 'drop') {
            // Up out of the hub's top, over everything between, and down into its box.
            const out = right ? this.hub.r - 3 : this.hub.l + 3
            entry = [mid, line - 1]
            this.lay(i, [[out, line - 1], [out, line - 2], [mid, line - 2], entry], true)
          } else {
            const row = t + 1
            entry = [near, row]
            this.lay(i, [[side, row], entry], true)
          }
          this.stops[i] = { box: b, node: this.cell(entry[0], entry[1]), name: { row: t + 1, col: b.l + 2, width: w - 4, right: true }, edge }
        }
      }
    })
  }

  /** The spine: the hub on top, a track each down from it side by side, behind the boxes above, into its own box from above. */
  private spineLayout(C: number, R: number): void {
    const n = STATIONS.length
    const sp = Math.min(6, Math.floor((R - 8) / (n - 1)))
    if (sp >= 3 && C >= 13) {
      const tall = 4 + 1 + (n - 1) * sp + 3
      const top = Math.max(0, Math.floor((R - tall) / 2))
      this.hub = { l: 1, t: top, r: Math.max(10, Math.min(C - 2, 15)), b: top + 3 }
      const r = Math.min(C - 2, 1 + BOX_PAD + 'agents'.length + 1)
      STATIONS.forEach((_, i) => {
        const y = this.hub.b + 2 + i * sp
        const box = { l: 1, t: y, r, b: y + 2 }
        const edge = this.outline(box, i)
        const col = 2 + i
        this.lay(i, [[col, this.hub.b], [col, y]], true)
        this.stops[i] = { box, node: this.cell(col, y), name: { row: y + 1, col: 3, width: r - 4, right: true }, edge }
      })
      return
    }
    // Too short for boxes: a trunk, and a ring and a name for each.
    const ring = Math.max(1, Math.min(5, Math.floor((R - 4) / n)))
    const top = Math.max(0, Math.floor((R - (3 + n * ring)) / 2))
    this.hub = { l: 1, t: top, r: Math.max(7, Math.min(C - 2, 15)), b: top + 2 }
    const trunk = 3
    STATIONS.forEach((_, i) => {
      const row = this.hub.b + ring * (i + 1)
      this.lay(i, [[trunk, this.hub.b], [trunk, row], [trunk + 2, row]], false)
      this.ring(i, trunk + 3, row, trunk + 5, true)
    })
  }

  /** A station too tight for a box: a ring at (c, r), its name at `col`, the cells about it its edge. */
  private ring(i: number, c: number, r: number, col: number, right: boolean): void {
    const around: Cell[] = [[c - 1, r - 1], [c, r - 1], [c + 1, r - 1], [c + 1, r], [c + 1, r + 1], [c, r + 1], [c - 1, r + 1], [c - 1, r]]
    this.stops[i] = {
      node: this.cell(c, r),
      name: { row: r, col, width: STATIONS[i]!.length + 4, right },
      edge: around.map(([x, y]) => this.cell(x, y)).filter(k => k >= 0),
    }
  }

  /**
   * A station's track: straight runs through `corners`, from the hub's edge, ending on its box's edge (`boxed`)
   * or the cell before its ring. Its ends join the hub's edge and its own box's; between, it's its own.
   */
  private lay(i: number, corners: Cell[], boxed: boolean): void {
    const path: Cell[] = [corners[0]!]
    for (let k = 1; k < corners.length; k++) {
      let [c, r] = path[path.length - 1]!
      const [tc, tr] = corners[k]!
      while (c !== tc || r !== tr) {
        if (c !== tc) c += Math.sign(tc - c)
        else r += Math.sign(tr - r)
        path.push([c, r])
      }
    }
    if (!boxed) {
      // On into its ring (which isn't drawn as a track).
      const [c, r] = path[path.length - 1]!
      path.push([c + 1, r])
    }
    const way = (a: Cell, b: Cell) => (b[0] > a[0] ? RIGHT : b[0] < a[0] ? LEFT : b[1] > a[1] ? DOWN : UP)
    const back = (w: number) => (w === RIGHT ? LEFT : w === LEFT ? RIGHT : w === UP ? DOWN : UP)
    const cells: number[] = []
    const end = boxed ? path.length : path.length - 1
    for (let k = 0; k < end; k++) {
      const a = path[k]!
      const cell = this.cell(a[0], a[1])
      if (cell < 0) continue
      const onward = k + 1 < path.length ? way(a, path[k + 1]!) : 0
      const from = k > 0 ? back(way(path[k - 1]!, a)) : 0
      cells.push(cell)
      if (k === 0) this.join(this.frames, a[0], a[1], onward)
      else if (boxed && k === path.length - 1) this.join(this.frames, a[0], a[1], from)
      else {
        this.join(this.lines, a[0], a[1], onward | from)
        const list = this.through.get(cell) ?? []
        list.push(i)
        this.through.set(cell, list)
      }
    }
    this.routes[i] = cells
  }

  protected update(d: Dials): void {
    this.kSmoke = clamp(this.kSmoke + (d.tint === 'smoke' ? 0.12 : -0.06))
    this.kBlue = clamp(this.kBlue + (d.tint === 'blue' ? 0.08 : -0.08))
    this.shownContext += ((this.work === undefined ? 35 : (this.context ?? 0)) - this.shownContext) * 0.05
    this.take(d)
    // Waiting on you, what's on its way slows almost to a stop.
    const run = Math.max(0.15, 1 - d.wait)
    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const q = this.pulses[i]!
      const step = (PULSE_PACE / Math.max(1, this.routes[q.to]!.length)) * run
      if (!q.back) {
        q.p += step
        if (q.p >= 1) {
          q.p = 1
          q.back = true
          this.lit[q.to] = Math.max(this.lit[q.to]!, q.sub ? 0.6 : 1)
          this.wear[q.to] = Math.min(2 * WORN, this.wear[q.to]! + (q.sub ? 0.5 : 1))
          if (q.failed) this.errors[q.to]!++
          if (!q.sub) this.counts[q.to]!++
        }
      } else if ((q.p -= step) <= 0) this.pulses.splice(i, 1)
    }
    for (let i = 0; i < STATIONS.length; i++) {
      this.lit[i] = Math.max(0, this.lit[i]! - LIT_FADE)
      this.wear[i] = this.wear[i]! * WEAR_COOL
    }
    this.crew.update(this.agents, d.boost)
    // Each companion's way round the agents box: on while its agent works, still while it rests, waits or fails.
    for (const m of this.crew.mates) {
      if (Number.isNaN(m.x)) m.x = 0
      if (!failed(m)) m.x += 0.012 * m.busy * (1 - d.wait)
    }
  }

  /** This frame's new work: a light for each, or, with none fed, some made up as busy as the level. */
  private take(d: Dials): void {
    const work: readonly WorkEvent[] | undefined = this.work
    if (work === undefined) {
      if (d.wait < 0.5 && this.rng.f() < (DEMO_RATE * clamp(d.level - 1, 0, 9)) / 9)
        this.send(DEMO[(this.rng.f() * DEMO.length) | 0]!, this.rng.f() < 0.3, false)
      return
    }
    const last = work.length ? work[work.length - 1]!.seq : 0
    // A scene new to the log starts from now: no replay of what came before it.
    if (this.seen < 0 || last < this.seen) {
      this.seen = last
      return
    }
    for (const w of work) {
      if (w.seq <= this.seen) continue
      if (w.station === 'you') this.errors.fill(0)
      this.send(w.station, w.sub, w.failed)
    }
    this.seen = last
  }

  private send(station: Station, sub: boolean, bad: boolean): void {
    const to = STATIONS.indexOf(station)
    if (this.pulses.length >= PULSES) {
      this.lit[to] = 1
      if (bad) this.errors[to]!++
      if (!sub) this.counts[to]!++
      return
    }
    this.pulses.push({ to, p: 0, back: false, sub, failed: bad })
  }

  /** A color as the tints show it: grey and dimmed for smoke, cast blue for a nearly full context. */
  private tone(c: number): number {
    if (this.kBlue > 0) c = mix(c, mix(c, BLUE, 0.6), this.kBlue)
    if (this.kSmoke > 0) c = grey(mix(c, SMOKE, 0.7 * this.kSmoke), 0.9 * this.kSmoke)
    return c
  }

  /** Only your lamp while Claude waits on you: the rest is cells, the overlay's. */
  paint(px: Painter, d: Dials): void {
    this.lamp = -1
    const you = this.stops[YOU]
    if (d.wait > 0 && you) {
      const on = 0.5 + 0.5 * Math.sin((d.t / 28) * Math.PI)
      this.lamp = mix(GOLD_DIM, mix(GOLD, 0xffffff, 0.3), on)
      for (const k of you.box ? you.edge : [you.node]) if (k >= 0) px.lamps[k] = this.lamp
    }
  }

  /** The diagram: its lines and their lights, the boxes and what's in them, the hub, the companions. */
  protected overlay(out: Cells, d: Dials): void {
    const C = this.across
    const R = this.down
    const put = (cell: number, cp: number, fg: number, bg?: number) => {
      if (cell < 0 || cell >= C * R) return
      out.set(cell, cp, fg, bg ?? out.behind(cell))
    }
    const write = (row: number, col: number, text: string, fg: number, bg?: number) => {
      if (row < 0 || row >= R) return
      for (let k = 0; k < text.length; k++) if (col + k >= 0 && col + k < C) put(row * C + col + k, text.charCodeAt(k), fg, bg)
    }
    // How each station looks now: gold as the work reaches it (red after a failure), your lamp while Claude waits on you.
    const look = STATIONS.map((_, i) => {
      const bad = this.errors[i]! > 0
      const glow = bad ? 1 : this.lit[i]!
      const c = i === YOU && this.lamp >= 0 ? this.lamp : this.tone(mix(RING, bad ? ERROR : GOLD, glow))
      return { bad, glow, c }
    })
    // Which lines are at work: a light on them, or their station still glowing.
    const gilt = new Float64Array(STATIONS.length)
    for (const q of this.pulses) gilt[q.to] = Math.max(gilt[q.to]!, q.sub ? 0.6 : 1)
    for (let i = 0; i < STATIONS.length; i++) gilt[i] = Math.max(gilt[i]!, this.lit[i]! * 0.8)
    // The lines: grey, brighter with wear (heavy once well worn), gold while at work.
    for (const [cell, list] of this.through) {
      if (this.owners.has(cell)) continue
      let worn = list[0]!
      let gold = 0
      for (const i of list) {
        if (this.wear[i]! > this.wear[worn]!) worn = i
        gold = Math.max(gold, gilt[i]!)
      }
      const w = this.wear[worn]!
      const c = mix(mix(LINE, LINE_WORN, clamp(w / WORN)), GOLD_DIM, gold)
      put(cell, (w > WORN ? HEAVY : LIGHT).charCodeAt(this.lines[cell]!), this.tone(c))
    }
    // The lights, under the boxes they pass behind: a bright head and a gold run behind it.
    for (const q of this.pulses) {
      const route = this.routes[q.to]!
      if (route.length < 2) continue
      const c = q.failed ? ERROR : GOLD
      const at = Math.round(q.p * (route.length - 1))
      const behind = at + (q.back ? 1 : -1)
      const track = (k: number) => k >= 1 && k < route.length && this.lines[route[k]!]! > 0
      if (!q.sub && track(behind)) put(route[behind]!, HEAVY.charCodeAt(this.lines[route[behind]!]!), this.tone(mix(c, LINE, 0.3)))
      if (track(at)) put(route[at]!, q.sub ? SMALL : DOT, this.tone(q.sub ? mix(c, LINE, 0.35) : c))
    }
    // The boxes (each edge cell the brightest of the boxes it's an edge of), their glow inside, their names and counts.
    for (const [cell, list] of this.owners) {
      let best = list[0]!
      for (const i of list) if (look[i]!.glow > look[best]!.glow) best = i
      put(cell, LIGHT.charCodeAt(this.frames[cell]!), look[best]!.c)
    }
    STATIONS.forEach((name, i) => {
      const stop = this.stops[i]
      if (!stop) return
      const { bad, glow, c } = look[i]!
      const n = stop.name
      const bg = glow > 0.05 ? this.tone(mix(GLOW_FAINT, bad ? GLOW_BAD : GLOW, glow)) : undefined
      if (stop.box) {
        // Inside: the name, its count at the right, on the glow.
        const { l, r } = stop.box
        write(n.row, l + 1, ' '.repeat(Math.max(0, r - l - 1)), NAME, bg)
        write(n.row, n.col, name.slice(0, Math.max(0, r - l - 2)), this.tone(bad ? ERROR : mix(NAME, NAME_LIT, glow)), bg)
        const count = this.counts[i]! > 0 ? `${Math.min(99, this.counts[i]!)}` : ''
        if (count && r - l - 3 >= name.length + 1 + count.length) write(n.row, r - 1 - count.length, count, this.tone(bad ? ERROR : COUNT), bg)
      } else {
        put(stop.node, bad || glow > 0.15 || (i === YOU && this.lamp >= 0) ? STOP_LIT : STOP, c)
        const count = this.counts[i]! > 0 ? ` ${this.counts[i]}` : ''
        write(n.row, n.col, name, this.tone(bad ? ERROR : mix(NAME, NAME_LIT, glow)))
        write(n.row, n.col + name.length, count, this.tone(COUNT))
      }
    })
    // The hub: its edge filled round from the top as far as the context window is.
    const k = clamp(this.shownContext / 100)
    const fill = k >= 0.9 ? CONTEXT[2] : k >= 0.7 ? CONTEXT[1] : CONTEXT[0]
    this.hubEdge.forEach((cell, j) => {
      const c = (j + 0.5) / this.hubEdge.length <= k ? fill : HUB_DIM
      put(cell, LIGHT.charCodeAt(this.frames[cell]!), this.tone(c))
    })
    // Inside, CLAUDE (or the model), gilded while work is on its way; the share on its top edge, the model on its bottom.
    const { l, t, r, b } = this.hub
    const id = this.work === undefined ? 'claude-opus-5-5' : (this.model ?? '')
    const model = modelLabel(id)
    const claude = /^claude/i.test(id)
    const pct = `${Math.round(this.shownContext)}%`
    const busy = clamp(this.pulses.length / 3)
    const centre = (row: number, text: string, fg: number, from = l + 1, to = r - 1) => {
      const fit = text.slice(0, Math.max(0, to - from - 1))
      if (fit) write(row, from + ((to - from + 1 - fit.length) >> 1), fit, this.tone(fg))
    }
    const title = claude ? 'CLAUDE' : model.toUpperCase()
    const pctColor = k >= 0.9 ? CONTEXT[2] : k >= 0.7 ? CONTEXT[1] : NAME
    const mid = b - t >= 3 ? t + 1 : (t + b) >> 1
    if (title) {
      const spaced = title.split('').join(' ')
      centre(mid, spaced.length <= r - l - 3 ? spaced : title, mix(HUB_TEXT, GOLD, busy))
      centre(t, ` ${pct} `, pctColor)
    } else centre(mid, pct, pctColor)
    // The model under it: inside where the hub's tall enough (the tracks leave its bottom edge), else on that edge.
    if (claude && model) {
      if (b - t >= 3) centre(t + 2, model, NAME)
      else centre(b, ` ${model} `, NAME, this.spine ? l + 3 : l + 1)
    }
    this.mates(out, d, put)
  }

  /** Each subagent: out along the line to the agents box, then round its edge. */
  private mates(_out: Cells, d: Dials, put: (cell: number, cp: number, fg: number) => void): void {
    this.crew.clearMarks()
    const route = this.routes[AGENTS]!
    const stop = this.stops[AGENTS]
    if (!stop || route.length === 0 || stop.edge.length === 0) return
    const edge = stop.edge
    const start = Math.max(0, edge.indexOf(stop.node))
    for (const m of this.crew.mates) {
      if (m.p <= 0.02) continue
      // Along the line for the first half of arriving, out round the edge to its own place for the second.
      const travel = clamp(m.p * 2)
      const out = clamp(m.p * 2 - 1)
      let cell: number
      if (travel < 1) cell = route[Math.min(route.length - 1, Math.round(travel * (route.length - 1)))]!
      else {
        const place = (m.slot / this.crew.capacity + m.x) % 1
        cell = edge[(start + Math.round(out * place * edge.length)) % edge.length]!
      }
      let c: number = MATE[m.slot % MATE.length]!
      if (failed(m)) {
        // Dropping away, red.
        const row = Math.min(this.down - 1, ((cell / this.across) | 0) + Math.round((1 - m.p) * 3))
        cell = row * this.across + (cell % this.across)
        c = ERROR
      } else if (finished(m)) c = mix(c, 0xffffff, 0.3)
      if (!m.leaving && m.busy < 0.5) c = mix(c, LINE, 0.4)
      if (m.waiting && !beckon(m, d.t)) c = mix(c, LINE, 0.75)
      put(cell, DOT, this.tone(c))
      this.crew.mark(m, cell % this.across, (cell / this.across) | 0, 1, 1, this.across, this.down)
    }
  }
}

/** A model's id as lot-map names it: `claude-opus-5-5[1m]` → `opus 5.5`; another host's as it is. */
export function modelLabel(id: string): string {
  const s = id.replace(/\[.*\]$/, '').replace(/^.*\//, '').replace(/^claude-/, '').replace(/-\d{8}$/, '')
  const m = /^([a-z]+)-(\d+)-(\d+)$/.exec(s)
  return m ? `${m[1]} ${m[2]}.${m[3]}` : s
}

export const systemScene = defineScene({
  name: 'system',
  blurb: "the work as a diagram of where it goes: a light out to each kind of work's box, after lot-map",
  make: seed => new SystemMap(seed),
})
