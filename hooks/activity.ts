// REVISION: flow-v195-system
//
// How busy the agent is: the work → scene mapping for `/flow auto`. Events
// add "heat" (the metaphor from when the only scene was a fire), the heat
// cools every frame, and `strength()` turns it into the scene's 0..=10 dial
// (a fire's height, the swell, the balloon's altitude, ...), and a turn that
// keeps going climbs a level every 30 s besides (its clock stopped while it
// waits on the person: a permission, a question, a plan). While one of those
// is put to the person (a dialog is up for them, in any loop) the level
// settles to a calm 2 and the scenes show it (`isAwaitingPerson`, waiting.ts).
// It keeps what every loop waits on (waits.ts, one tracker for the main loop
// and the subagents), says which tint shows: smoke after a failure or a
// compaction, blue when the context is nearly full, and keeps the roster of
// subagents, each on its own (agents.ts: the scenes' companions), and a short
// log of the work itself, by kind (`work`: the system scene's stations). Pure: no
// `$`, so it is unit-tested directly.
//
// Calibrated so the range reads as work, not chatter (see the calibration
// tests): a streamed answer sits mid-range, reads and any other tool (an MCP
// server's) spark a little, edits and commands flare above it, a few
// subagents push it high, and 10 takes parallel work plus edits.

import { Roster } from './agents'
import type { Tint } from './styles'
import { Waits } from './waits'

/** What a piece of work was, for a scene that shows which (the system scene's stations): the person, a model step, a tool's kind, a subagent. */
export type Station = 'you' | 'model' | 'read' | 'edit' | 'shell' | 'tools' | 'agents'
export const STATIONS: readonly Station[] = ['you', 'model', 'read', 'edit', 'shell', 'tools', 'agents']

/** One piece of work, in the order they came (`seq` counts up): from a subagent's loop (`sub`), or one that failed. */
export interface WorkEvent {
  seq: number
  station: Station
  sub: boolean
  failed: boolean
}

/** How many pieces of work `Activity.work` keeps: more than a frame's worth, so a scene stepped every frame misses none. */
const WORK_KEPT = 32

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | number | undefined

/** Per-frame cooling: at 70 ms frames, a burst halves in ~2.4 s. */
const DECAY = 0.98
const MAX_HEAT = 5
/** Streaming heat per character, and its cap per frame (a rate, not a chunk). */
const STREAM_PER_CHAR = 0.002
const STREAM_CAP = 0.025
/** Activity from a subagent's loop counts at this weight (its count adds the rest). */
const SUBAGENT_WEIGHT = 0.5
/** A frame while busy (~14 fps): the heat model counts in these, slower ticks covering several. */
export const FRAME_MS = 70
/** A turn's running time adds a level every TURN_STEP_MS. */
const TURN_STEP_MS = 30_000
/** Frames of gray tips after a failed command / a compaction. */
const FAIL_SMOKE = 30
const COMPACT_SMOKE = 40
/** The level a scene settles to while it waits on the person: calm, but above idle's glow (a rocket holds its stage there). */
export const WAIT_LEVEL = 2

export function effortFloor(effort: Effort): number {
  switch (effort) {
    case 'low':
      return 2
    case 'medium':
      return 3
    case 'high':
      return 4
    case 'xhigh':
      return 5
    case 'max':
      return 6
    default:
      return 3
  }
}

export class Activity {
  heat = 0
  isTurnActive = false
  runningAgents = 0
  toolsInFlight = 0
  floor = 3
  smokeFrames = 0
  contextPercent = 0
  /** The model the main loop runs on, as the host names it ('' unknown): the system scene's hub shows it. */
  model = ''
  /** Frames this turn has been running (none between turns), not counting time it waited on the person. */
  turnFrames = 0
  /** The calls waiting on the person (a permission ask, a question, a plan to approve), in every loop. */
  readonly waits = new Waits()
  /** Streamed characters since the last tick, weighted. */
  private pendingChars = 0
  /** Each subagent on its own (working, quiet, waiting on you, done): the scenes' `agents` dial. */
  readonly roster = new Roster(this.waits)
  /**
   * The latest pieces of work, oldest first (at most WORK_KEPT): a scene
   * takes those past the last `seq` it saw, so every driver sharing this
   * activity (terminal and desktop) sees each one.
   */
  readonly work: WorkEvent[] = []
  private workSeq = 0

  private add(n: number): void {
    this.heat = Math.min(MAX_HEAT, this.heat + n)
  }

  private did(station: Station, sub = false, failed = false): void {
    if (this.work.length >= WORK_KEPT) this.work.shift()
    this.work.push({ seq: ++this.workSeq, station, sub, failed })
  }

  turnStarted(): void {
    if (!this.isTurnActive) {
      this.turnFrames = 0
      this.did('you')
    }
    this.isTurnActive = true
  }

  turnEnded(): void {
    this.isTurnActive = false
    this.turnFrames = 0
    // The main loop's waits end with its turn; a subagent's dialog still up (one running on in the background) doesn't.
    this.waits.forget()
  }

  /** Nothing waits on the person any more, in any loop (the session is over). */
  forgetWaits(): void {
    this.waits.clear()
  }

  /**
   * A call (in loop `agent`; none, the main loop) now waits on the person.
   * `asked`: it's put to them now (Claude's question, a plan to approve). A
   * permission ask isn't yet: the mode may settle it alone (auto mode's
   * classifier), so it's only put to them once a dialog shows (`prompted`).
   * The main loop's stops the turn's clock till it's answered.
   */
  waitingOn(id: string, asked = true, tool?: string, agent?: string): void {
    this.waits.waitingOn(id, asked, tool, agent)
    if (agent !== undefined) this.roster.noted(agent)
  }

  /** A call of `tool` in loop `agent` (none: the main loop) starts: noted, so its progress pill can end a wait on it. */
  called(id: string, tool: string, agent?: string, args?: object): void {
    this.waits.called(id, tool, agent, args)
  }

  /** A permission dialog shows for a call of `tool` in loop `agent` (none: the main loop; its `input`, to tell it from another call of the tool). */
  prompted(tool: string, agent?: string, input?: unknown): void {
    this.waits.prompted(tool, agent, input)
    if (agent !== undefined) this.roster.noted(agent)
  }

  /** The call is answered (or over, or running): the clock goes on, unless another still holds it. */
  answered(id: string, tool?: string, agent?: string): void {
    const loop = this.waits.answered(id, tool, agent)
    if (loop !== undefined) this.roster.settled(loop)
  }

  /**
   * Whether the turn's clock stands still: one of the main loop's calls waits
   * (on the person, or the mode deciding whether to ask them), or a dialog of
   * any loop is up for the person. A subagent's ask the mode is deciding doesn't hold it.
   */
  get isWaiting(): boolean {
    return this.waits.holdsTurn
  }

  /** Whether something is put to the person now, in any loop (a dialog is up for them): the scenes settle and show it. */
  get isAwaitingPerson(): boolean {
    return this.waits.anyAsked
  }

  /** One model request. Only the main loop's sets the effort floor. */
  modelStep(effort: Effort, isSubagent = false): void {
    if (!isSubagent) this.floor = effortFloor(effort)
    this.add(isSubagent ? 0.2 : 0.4)
    this.did('model', isSubagent)
  }

  /** Streamed output; thinking counts half. Applied per frame at a capped rate. */
  streamed(chars: number, kind: 'text' | 'thinking' = 'text', isSubagent = false): void {
    this.pendingChars += chars * (kind === 'thinking' ? 0.5 : 1) * (isSubagent ? SUBAGENT_WEIGHT : 1)
  }

  /** Code written: a flare scaled by the lines changed. */
  edited(lines: number, isSubagent = false): void {
    this.add(Math.min(4, 1 + lines / 15) * (isSubagent ? SUBAGENT_WEIGHT : 1))
    this.did('edit', isSubagent)
  }

  ranCommand(isSubagent = false): void {
    this.add(isSubagent ? SUBAGENT_WEIGHT : 1)
    this.did('shell', isSubagent)
  }

  read(isSubagent = false): void {
    this.add(isSubagent ? 0.25 : 0.5)
    this.did('read', isSubagent)
  }

  /** Any other tool (an MCP server's, one with no word of its own here): work of a size unknown, a small spark as a read is. */
  usedTool(isSubagent = false): void {
    this.add(isSubagent ? 0.25 : 0.5)
    this.did('tools', isSubagent)
  }

  /** The Agent tool: a small spark; the running count does the rest. */
  spawnedAgent(): void {
    this.add(0.5)
    this.did('agents')
  }

  /** A command failed (or, from `station`, something else did: a turn's model call): the scene dips and shows smoke for ~2 s. */
  failed(station: Station = 'shell'): void {
    this.did(station, false, true)
    this.smokeFrames = FAIL_SMOKE
    this.heat = Math.max(0, this.heat - 2)
  }

  /** A real compaction: the scene drops to nothing, shows smoke, then picks up again. */
  compacted(): void {
    this.heat = 0
    this.smokeFrames = COMPACT_SMOKE
  }

  get isWorking(): boolean {
    return this.isTurnActive || this.runningAgents > 0
  }

  /** Heat that still shows as at least one level (strength rounds). */
  get isGlowing(): boolean {
    return this.heat >= 0.5
  }

  /** Levels from running subagents: diminishing, so a swarm doesn't pin 10. */
  get agentBoost(): number {
    return this.runningAgents > 0 ? 1.2 * Math.log2(1 + this.runningAgents) : 0
  }

  /** Levels from how long this turn has been going: one for every 30 s (time spent waiting on the person aside). */
  get turnBoost(): number {
    return this.isTurnActive ? Math.floor((this.turnFrames * FRAME_MS) / TURN_STEP_MS) : 0
  }

  /** Advance `frames` frames (a slow tick covers several) of cooling. */
  tick(frames = 1): void {
    this.roster.tick(frames * FRAME_MS)
    if (this.isTurnActive && !this.isWaiting) this.turnFrames += frames
    if (this.pendingChars > 0) {
      this.add(Math.min(STREAM_CAP * frames, this.pendingChars * STREAM_PER_CHAR))
      this.pendingChars = 0
    }
    this.heat *= Math.pow(DECAY, frames)
    if (this.heat < 0.01) this.heat = 0
    // A tool still running (a long build, a blocked command) keeps a low burn.
    if (this.isWorking && this.toolsInFlight > 0 && this.heat < 1) this.heat = 1
    this.smokeFrames = Math.max(0, this.smokeFrames - frames)
  }

  /**
   * The dial for this frame. Idle: the idle floor (0 or 1) plus whatever is
   * still cooling. A turn: its effort floor + heat + the subagent boost + a
   * level for every 30 s it has run. Subagents alone (the turn over): from 1,
   * + heat + their boost. Waiting on the person: no more than a calm 2.
   */
  strength(idleFloor: number): number {
    const s = this.isWorking
      ? Math.max(1, Math.min(10, Math.round((this.isTurnActive ? this.floor : 1) + this.heat + this.agentBoost) + this.turnBoost))
      : Math.max(0, Math.min(10, Math.round(idleFloor + this.heat)))
    return this.isAwaitingPerson ? Math.min(s, WAIT_LEVEL) : s
  }

  /** How much company subagents add (a wider fire, more boats, wingmen): 15 per running subagent. */
  get coverageBoost(): number {
    return Math.min(60, this.runningAgents * 15)
  }

  get tint(): Tint {
    if (this.smokeFrames > 0) return 'smoke'
    if (this.contextPercent >= 85) return 'blue'
    return 'normal'
  }
}

export function countLines(s: unknown): number {
  if (typeof s !== 'string') return 0
  let n = 1
  for (let i = s.indexOf('\n'); i !== -1; i = s.indexOf('\n', i + 1)) n++
  return n
}

/** How many lines a write-ish tool call changes (its new text). */
export function linesWritten(tool: string, input: unknown): number | undefined {
  const i = (input ?? {}) as Record<string, unknown>
  switch (tool) {
    case 'Write':
      return countLines(i.content)
    case 'Edit':
      return countLines(i.new_string)
    case 'MultiEdit':
      return Array.isArray(i.edits)
        ? i.edits.reduce((n: number, ed) => n + countLines((ed as Record<string, unknown>)?.new_string), 0)
        : 1
    case 'NotebookEdit':
      return countLines(i.new_source)
    default:
      return undefined
  }
}
