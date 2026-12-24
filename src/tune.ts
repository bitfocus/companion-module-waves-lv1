// Companion Surface: Waves Tune Real-Time's Scale Root on every Tune in the session, from one
// button — like the plugin's own "Send to All", plus root up / down, a feedback per root and
// a warning when the instances disagree. Only the root parameter is ever written.

import {
	combineRgb,
	type CompanionActionDefinitions,
	type CompanionFeedbackDefinitions,
	type CompanionPresetAction,
	type CompanionPresetFeedback,
} from '@companion-module/base'
import type { LV1Instance } from './main.js'
import type { Preset } from './preset-structure.js'
import type { ControlUpdate } from './surface-client.js'
import { controlKey } from './surface-client.js'
import { RACK_TYPES, strip, type PluginParam } from './surface-model.js'
import { type AnyOpt, parseStrip, stripField } from './surface-ui.js'
import {
	DEFAULT_TUNE_MATCH,
	SHARP_NAMES,
	FLAT_NAMES,
	findRootParams,
	isTunePlugin,
	noteName,
	KEY_NAMES,
	keyName,
	rootSpelling,
	findKey,
	summarize,
	transpose,
	type RootSummary,
} from './tune-core.js'

const GREEN = combineRgb(0, 150, 60)
const AMBER = combineRgb(200, 120, 0)
const WHITE = combineRgb(255, 255, 255)
const BLACK = combineRgb(0, 0, 0)

export interface TuneInstance {
	tt: number
	track: number
	slot: number
	code: string
	name: string
	/** The root parameter (L and R for a stereo version split by the desk); empty when not found. */
	params: PluginParam[]
}

interface TuneTarget {
	scope: string
	strip: { tt: number; track: number }
	match: string
}

function targetOf(options: Record<string, unknown>): TuneTarget {
	return {
		scope: typeof options.scope === 'string' ? options.scope : 'inputs',
		strip: parseStrip(options.strip),
		match: typeof options.match === 'string' && options.match.trim() ? options.match : DEFAULT_TUNE_MATCH,
	}
}

/** An option value as text (numbers too; anything else is empty). */
function optText(v: unknown): string {
	return typeof v === 'string' || typeof v === 'number' ? String(v) : ''
}

const DEFAULT_TARGET: TuneTarget = { scope: 'inputs', strip: { tt: 0, track: 0 }, match: DEFAULT_TUNE_MATCH }

/** Every rack slot holding a Tune that the target covers, in channel order. */
export function tuneInstances(self: LV1Instance, target: TuneTarget = DEFAULT_TARGET): TuneInstance[] {
	const model = self.surfaceModel
	const out: TuneInstance[] = []
	for (const [key, slot] of model.slots) {
		if (!isTunePlugin(slot, target.match)) continue
		const [tt, track, sl] = key.split('.').map((n) => parseInt(n, 10))
		if (target.scope === 'inputs' && tt !== 0) continue
		if (target.scope === 'strip' && (tt !== target.strip.tt || track !== target.strip.track)) continue
		out.push({
			tt,
			track,
			slot: sl,
			code: slot.code,
			name: slot.name,
			params: findRootParams(model.plugins.get(slot.code)),
		})
	}
	return out.sort((a, b) => a.tt - b.tt || a.track - b.track || a.slot - b.slot)
}

/** The root a Tune shows now, or null (asks the desk when the value is not known yet). */
export function instanceRoot(self: LV1Instance, inst: TuneInstance): number | null {
	const p = inst.params[0]
	if (!p) return null
	const text = self.surfacePluginText(inst.tt, inst.track, inst.slot, p.index)
	const raw = self.surfaceControls.get(controlKey(strip.param(inst.tt, inst.track, inst.slot, p.index)))?.value
	// The value first: right after a write the cached display text is still the old one.
	return self.tuneRoots.pitchOf(inst.code, p, raw) ?? self.tuneRoots.pitchOf(inst.code, p, null, text)
}

export function tuneSummary(self: LV1Instance, target: TuneTarget = DEFAULT_TARGET): RootSummary {
	return summarize(tuneInstances(self, target).map((i) => instanceRoot(self, i)))
}

/**
 * A control report from the desk: when it is a Tune's root, learn its state → note pair.
 * Returns true for a Tune root report (the caller refreshes variables).
 */
export function tuneLearn(self: LV1Instance, c: ControlUpdate): boolean {
	if (c.group !== 4 || c.cid !== 11 || c.secIdx < 0) return false
	const slot = self.surfaceModel.slots.get(`${c.tt}.${c.track}.${c.secType}`)
	if (!slot || !isTunePlugin(slot)) return false
	const params = findRootParams(self.surfaceModel.plugins.get(slot.code))
	if (!params.some((p) => p.index === c.secIdx)) return false
	self.tuneRoots.learn(slot.code, c.value, c.text)
	return true
}

const warned = new WeakMap<LV1Instance, Set<string>>()
function warnOnce(self: LV1Instance, key: string, msg: string): void {
	let s = warned.get(self)
	if (!s) warned.set(self, (s = new Set()))
	if (s.has(key)) return
	s.add(key)
	self.log('warn', msg)
}

/** Racks are re-read on demand at most this often, so a trigger on a session without Tunes stays quiet. */
const REREAD_GAP_MS = 10_000
/** Longest wait for the answers to a re-read. */
const REREAD_WAIT_MS = 5000

const rereads = new WeakMap<LV1Instance, Map<string, { at: number; done: Promise<void> }>>()

async function readsAnswered(self: LV1Instance, deadline: number): Promise<void> {
	while (self.surface?.isReady() && !self.surface.readsDone() && Date.now() < deadline)
		await new Promise((r) => setTimeout(r, 25))
}

/**
 * Before an action: when the target has no Tune yet, read the racks again (the input channels, or
 * the chosen strip) and wait for the answers. The desk does not report a plugin being inserted.
 * Actions call it once, first, so presses made during the wait are still written in their order.
 */
async function lookForTunes(self: LV1Instance, target: TuneTarget): Promise<void> {
	let recent = rereads.get(self)
	if (!recent) rereads.set(self, (recent = new Map()))
	const only = target.scope === 'strip' ? target.strip : undefined
	const key = only ? `${only.tt}.${only.track}` : 'inputs'
	const last = recent.get(key)
	// Actions that arrive while a re-read is running wait for the same one.
	if (last && Date.now() - last.at < REREAD_GAP_MS) return last.done
	if (tuneInstances(self, target).length || !self.surfaceRereadRacks(only)) return
	const at = Date.now()
	const done = (async () => {
		// The slots, and the parameter list of a plugin seen for the first time.
		await readsAnswered(self, at + REREAD_WAIT_MS)
		tuneSummary(self, target) // asks for the roots not known yet
		await readsAnswered(self, at + REREAD_WAIT_MS)
	})()
	recent.set(key, { at, done })
	return done
}

/** Write a root to every Tune of the target. Returns how many were written. */
export async function setTuneRoot(
	self: LV1Instance,
	target: TuneTarget,
	pitch: number,
	spelling?: string | null,
): Promise<number> {
	const list = tuneInstances(self, target)
	if (!list.length) {
		self.log(
			'warn',
			`WavesTune: no plugin matching "${target.match}" found on the ${target.scope === 'all' ? 'desk' : 'chosen strips'}`,
		)
		return 0
	}
	let n = 0
	for (const inst of list) {
		if (!inst.params.length) {
			warnOnce(
				self,
				`noroot:${inst.code}`,
				`WavesTune: ${inst.name} (${inst.code}) reports no Root / Key parameter — check its parameter list in "Plugin: Parameter"`,
			)
			continue
		}
		const { state, source } = self.tuneRoots.stateFor(inst.code, inst.params[0], pitch, spelling)
		if (source === 'guess')
			warnOnce(
				self,
				`guess:${inst.code}`,
				`WavesTune: the note order of ${inst.name} is not known yet — assuming state 0 = C. It corrects itself after the desk reports one root.`,
			)
		for (const p of inst.params)
			await self.surfaceChangePluginParam(inst.tt, inst.track, inst.slot, p, 'set', state, null)
		n++
	}
	self.log('debug', `WavesTune: root ${rootSpelling(spelling) ?? keyName(pitch)} written to ${n} instance(s)`)
	return n
}

function targetFields(self: LV1Instance): AnyOpt[] {
	return [
		{
			type: 'dropdown',
			id: 'scope',
			label: 'Which Tunes',
			default: 'inputs',
			choices: [
				{ id: 'inputs', label: 'Every Tune on input channels' },
				{ id: 'all', label: 'Every Tune on the desk' },
				{ id: 'strip', label: 'The Tune on one strip' },
			],
		},
		{ ...stripField(self, 'strip', 'Strip', RACK_TYPES), isVisibleExpression: "$(options:scope) == 'strip'" },
		{
			type: 'textinput',
			id: 'match',
			label: 'Plugin name contains',
			default: DEFAULT_TUNE_MATCH,
			tooltip: 'Which rack plugins count as Waves Tune (name or code, any case).',
		},
	]
}

const rootField = (id = 'root', label = 'Root'): AnyOpt => ({
	type: 'textinput',
	id,
	label,
	default: 'C',
	useVariables: true,
	tooltip:
		'A key (C, C#, Db, F♯, "Bb major"), or text containing "Key: …" such as ProPresenter slide notes, or a variable holding either.',
})

export function tuneActions(self: LV1Instance): CompanionActionDefinitions {
	return {
		tuneSetRoot: {
			name: 'WavesTune: Set root (key)',
			description:
				'Sets the Scale Root of every Waves Tune Real-Time the target covers. Nothing else in the plugin changes.',
			options: [
				rootField(),
				{
					type: 'checkbox',
					id: 'quiet',
					label: 'Text without a key does nothing, without a warning (for slide notes)',
					default: false,
				},
				...targetFields(self),
			],
			callback: async (a) => {
				const key = findKey(a.options.root)
				if (!key) {
					if (!a.options.quiet)
						self.log(
							'warn',
							`WavesTune: no key in "${optText(a.options.root)}" (use "Bb", or "Key: Bb" in longer text)`,
						)
					return
				}
				const target = targetOf(a.options)
				await lookForTunes(self, target)
				await setTuneRoot(self, target, key.pitch, key.spelling)
			},
		},
		tuneStepRoot: {
			name: 'WavesTune: Root up / down',
			description: 'Moves the root by semitones on every Tune the target covers (B wraps to C).',
			options: [
				{
					type: 'dropdown',
					id: 'dir',
					label: 'Direction',
					default: 'up',
					choices: [
						{ id: 'up', label: 'Up' },
						{ id: 'down', label: 'Down' },
					],
				},
				{ type: 'textinput', id: 'steps', label: 'Semitones', default: '1', useVariables: true },
				...targetFields(self),
			],
			callback: async (a) => {
				const target = targetOf(a.options)
				await lookForTunes(self, target)
				const sum = tuneSummary(self, target)
				const from = sum.root ?? (sum.agree ? null : firstKnown(self, target))
				if (from == null) {
					self.log('warn', 'WavesTune: current root not known yet — use "Set root" once')
					return
				}
				const steps = Math.abs(parseInt(optText(a.options.steps), 10) || 1)
				await setTuneRoot(self, target, transpose(from, a.options.dir === 'down' ? -steps : steps))
			},
		},
		tuneResync: {
			name: 'WavesTune: Match all to the first',
			description: 'Copies the root of the first Tune (lowest channel) to the others, like the plugin’s “Send to All”.',
			options: targetFields(self),
			callback: async (a) => {
				const target = targetOf(a.options)
				await lookForTunes(self, target)
				const from = firstKnown(self, target)
				if (from == null) {
					self.log('warn', 'WavesTune: root of the first Tune not known yet')
					return
				}
				await setTuneRoot(self, target, from)
			},
		},
		tuneRefresh: {
			name: 'WavesTune: Look for Tunes again',
			description:
				'Reads the racks of the input channels again. Use it after inserting, moving or removing a Tune while connected.',
			options: [],
			callback: async () => {
				if (!self.surfaceRereadRacks()) self.log('warn', 'WavesTune: Companion Surface is not connected')
			},
		},
	}
}

function firstKnown(self: LV1Instance, target: TuneTarget): number | null {
	for (const inst of tuneInstances(self, target)) {
		const r = instanceRoot(self, inst)
		if (r != null) return r
	}
	return null
}

export function tuneFeedbacks(self: LV1Instance): CompanionFeedbackDefinitions {
	return {
		tuneRootIs: {
			type: 'boolean',
			name: 'WavesTune: Root is',
			description: 'True when every Tune the target covers shows this root.',
			defaultStyle: { bgcolor: GREEN, color: WHITE },
			options: [rootField(), ...targetFields(self)],
			callback: (fb) => {
				const key = findKey(fb.options.root)
				return key != null && tuneSummary(self, targetOf(fb.options)).root === key.pitch
			},
		},
		tuneDisagree: {
			type: 'boolean',
			name: 'WavesTune: Instances disagree',
			description: 'True when two Tunes the target covers show different roots.',
			defaultStyle: { bgcolor: AMBER, color: WHITE },
			options: targetFields(self),
			callback: (fb) => !tuneSummary(self, targetOf(fb.options)).agree,
		},
	}
}

/** Feedback ids to refresh when a Tune value changes. */
export const TUNE_FEEDBACKS = ['tuneRootIs', 'tuneDisagree'] as const

export function tuneVariableDefinitions(): Array<{ variableId: string; name: string }> {
	return [
		{ variableId: 'tune_root', name: 'WavesTune root on input channels (C, C#…; empty when unknown or mixed)' },
		{ variableId: 'tune_root_flat', name: 'WavesTune root, flat spelling (Db, Eb…)' },
		{ variableId: 'tune_count', name: 'WavesTune instances found on input channels' },
		{ variableId: 'tune_agree', name: 'WavesTune instances agree (yes / no)' },
	]
}

export function tuneVariableValues(self: LV1Instance): Record<string, string> {
	const s = tuneSummary(self)
	return {
		tune_root: s.agree ? keyName(s.root) : 'mixed',
		tune_root_flat: s.agree ? noteName(s.root, true) : 'mixed',
		tune_count: String(s.count),
		tune_agree: s.agree ? 'yes' : 'no',
	}
}

function preset(
	name: string,
	text: string,
	down: CompanionPresetAction[],
	feedbacks: CompanionPresetFeedback[] = [],
	size: 'auto' | '14' | '18' | '24' = '24',
): Preset {
	return {
		type: 'simple',
		category: 'WavesTune',
		name,
		style: { text, size, color: WHITE, bgcolor: BLACK },
		steps: [{ down, up: [] }],
		feedbacks,
	}
}

const TARGET_OPTIONS = { scope: 'inputs', strip: '0:0', match: DEFAULT_TUNE_MATCH }

export function tunePresets(self: LV1Instance): Record<string, Preset> {
	const presets: Record<string, Preset> = {}
	const disagree: CompanionPresetFeedback = {
		feedbackId: 'tuneDisagree',
		options: TARGET_OPTIONS,
		style: { bgcolor: AMBER, color: WHITE },
	}
	presets.tune_display = preset('Current root', `Tune\n$(${self.label}:tune_root)`, [], [disagree], '18')
	KEY_NAMES.forEach((key, i) => {
		const other = key === SHARP_NAMES[i] ? FLAT_NAMES[i] : SHARP_NAMES[i]
		const label = other === key ? key : `${key}\n${other}`
		presets[`tune_root_${i}`] = preset(
			`Root ${key}`,
			label,
			[{ actionId: 'tuneSetRoot', options: { root: key, ...TARGET_OPTIONS } }],
			[
				{
					feedbackId: 'tuneRootIs',
					options: { root: key, ...TARGET_OPTIONS },
					style: { bgcolor: GREEN, color: WHITE },
				},
			],
			key.length > 1 ? '18' : '24',
		)
	})
	presets.tune_up = preset(
		'Root up',
		'Key\n▲',
		[{ actionId: 'tuneStepRoot', options: { dir: 'up', steps: '1', ...TARGET_OPTIONS } }],
		[],
		'18',
	)
	presets.tune_down = preset(
		'Root down',
		'Key\n▼',
		[{ actionId: 'tuneStepRoot', options: { dir: 'down', steps: '1', ...TARGET_OPTIONS } }],
		[],
		'18',
	)
	presets.tune_resync = preset(
		'Match all to first',
		'Tune\nSYNC',
		[{ actionId: 'tuneResync', options: TARGET_OPTIONS }],
		[disagree],
		'14',
	)
	return presets
}
