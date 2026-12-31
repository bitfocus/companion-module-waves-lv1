// Waves Tune Real-Time: the parts that do not need a desk — note names, finding the Scale Root
// parameter in a plugin's catalogue, and mapping a root (pitch class 0-11, C = 0) to the state
// number eMotion uses for it. The desk only reports a parameter's first and last state texts
// (props), so the mapping is learned from the value texts it reports, with fallbacks.

import type { PluginInfo, PluginParam } from './surface-model.js'

export const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const
export const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** Plugin names / codes that count as Waves Tune unless the user says otherwise. */
export const DEFAULT_TUNE_MATCH = 'tune'

/**
 * A root note from text: "C", "c#", "Db", "D♭", "F♯", "C#/Db", "A minor", "Bbm" → 0-11.
 * Only the root is read; anything after it (scale names, a second spelling) is ignored.
 * Returns null for text that does not start with a note ("Bypass", "", "Off").
 */
export function parseNote(text: unknown): number | null {
	if (typeof text !== 'string' && typeof text !== 'number') return null
	const t = String(text).trim().replace(/♯/g, '#').replace(/♭/g, 'b')
	const m = /^([A-Ga-g])(#|b)?(?=$|[\s/\-(,]|m(?:aj|in)?(?:$|[\s/])|maj|min|major|minor)/.exec(t)
	if (!m) return null
	const base = LETTER[m[1].toUpperCase()]
	const acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0
	return (base + acc + 12) % 12
}

export function noteName(pitch: number | null, flats = false): string {
	if (pitch == null || !Number.isFinite(pitch)) return ''
	const i = ((Math.round(pitch) % 12) + 12) % 12
	return (flats ? FLAT_NAMES : SHARP_NAMES)[i]
}

export function transpose(pitch: number, semitones: number): number {
	return (((pitch + Math.round(semitones)) % 12) + 12) % 12
}

/** Is this slot's plugin a Waves Tune? Matches the plugin's name or code, ignoring case. */
export function isTunePlugin(slot: { name: string; code: string }, match: string = DEFAULT_TUNE_MATCH): boolean {
	const m = match.trim().toLowerCase() || DEFAULT_TUNE_MATCH
	return slot.name.toLowerCase().includes(m) || slot.code.toLowerCase().includes(m)
}

/** "Scale Root-L" → "Scale Root": stereo versions split parameters into L / R. */
function baseName(name: string): string {
	return name.replace(/[-\s](L|R)$/, '')
}

/** How well a parameter name says "the root": higher is better, 0 = not it. */
function rootScore(name: string): number {
	const n = baseName(name).trim()
	if (/type|mode|scale\s*edit|note\s*\d|transpose|detune/i.test(n)) return 0
	// Waves Tune RT has both: "Scale Root" (named states C…B) and "Root" (a letter index, no names).
	if (/^scale\s*root$/i.test(n)) return 5
	if (/^key$/i.test(n)) return 4
	if (/^root$/i.test(n)) return 3
	if (/\broot\b/i.test(n)) return 2
	if (/\bkey\b/i.test(n)) return 1
	return 0
}

/**
 * The Scale Root parameter(s) of a plugin: one for a mono version, L and R for a stereo one
 * when the desk splits it. Empty when no parameter looks like a root.
 */
export function findRootParams(info: PluginInfo | undefined): PluginParam[] {
	if (!info) return []
	let best = 0
	let bestBase = ''
	for (const p of info.params.values()) {
		const s = rootScore(p.name)
		if (s > best) {
			best = s
			bestBase = baseName(p.name)
		}
	}
	if (!best) return []
	return [...info.params.values()].filter((p) => baseName(p.name) === bestBase).sort((a, b) => a.index - b.index)
}

/**
 * Waves Tune Real-Time's Scale Root, as read from eMotion LV1 17.3 (Session Editor, Tune RT v16):
 * 17 states, both spellings of every black key. The desk reports max = 14 but takes 0-16.
 */
export const TUNE_RT_ROOTS = [
	'C',
	'C#',
	'Db',
	'D',
	'D#',
	'Eb',
	'E',
	'F',
	'F#',
	'Gb',
	'G',
	'G#',
	'Ab',
	'A',
	'A#',
	'Bb',
	'B',
] as const

/** The usual spelling of each key, for when no spelling was asked for (Root up / down, Match all). */
export const KEY_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const

export function keyName(pitch: number | null): string {
	return pitch == null || !Number.isFinite(pitch) ? '' : KEY_NAMES[transpose(Math.round(pitch), 0)]
}

/** "c♯ minor" → "C#", "bb" → "Bb": the root as the plugin spells it, or null. */
export function rootSpelling(text: unknown): string | null {
	if (parseNote(text) == null) return null
	const t = String(text).trim().replace(/♯/g, '#').replace(/♭/g, 'b')
	const acc = t[1] === '#' || t[1] === 'b' ? t[1] : ''
	return t[0].toUpperCase() + acc
}

/**
 * "Key" as a word (not "keys", "keyboard", "monkey"), optionally "key change (to)" / "key of",
 * then separators, then the note and what may follow a root (see parseNote).
 */
const KEY_IN_TEXT =
	/(?:^|[^a-z])key(?:\s+change)?(?:\s+(?:of|to))?(?![a-z])\s*[:=\-–—>→]*\s*([a-g](?:#|b)?)(?=$|[\s/\-(),.;\]]|m(?:aj|in)?(?:$|[\s/),.;\]])|maj|min|major|minor)/i

/** Text that is only a key: "Bb", "c# minor", "Bbm", "C#/Db", "G major". */
const ONLY_A_KEY = /^\s*[a-g](?:#|b)?(?:\s*\/\s*[a-g](?:#|b)?)?\s*(?:m|min|minor|maj|major)?\s*$/i

/**
 * A key in free text, for slide notes and the like: the text itself when it is only a key
 * ("Bb", "c# minor", "C#/Db"), otherwise the first "Key: Bb", "KEY - F#m", "[Key Eb]",
 * "key of D", "Key change to C" in it. Longer text needs the word "key" ("A cappella" is not A).
 * Null when there is none: text without a key is never guessed at.
 * spelling is the root as written ("A#" or "Bb"), for Tune RT's separate sharp / flat states.
 */
export function findKey(text: unknown): { pitch: number; spelling: string } | null {
	if (typeof text !== 'string' && typeof text !== 'number') return null
	const t = String(text).replace(/♯/g, '#').replace(/♭/g, 'b')
	const whole = ONLY_A_KEY.test(t) ? parseNote(t) : null
	if (whole != null) return { pitch: whole, spelling: rootSpelling(t) ?? noteName(whole) }
	const m = KEY_IN_TEXT.exec(t)
	if (!m) return null
	const pitch = parseNote(m[1])
	if (pitch == null) return null
	return { pitch, spelling: rootSpelling(m[1]) ?? noteName(pitch) }
}

export type MappingSource = 'list' | 'learned' | 'learned-offset' | 'range' | 'guess'

/**
 * State number ↔ root, per plugin code. Every value report from the desk teaches one pair
 * (state → the text it shows). Those pairs say whether the plugin uses Tune RT's 17-state list;
 * otherwise, with one pair known, the rest follow the chromatic order.
 */
export class RootMapper {
	private learned = new Map<string, Map<number, { pitch: number; text: string }>>()

	/** A state of a root parameter was shown with this text. Returns true when something new was learned. */
	learn(code: string, state: number, text: string): boolean {
		const pitch = parseNote(text)
		const spelled = rootSpelling(text)
		if (pitch == null || spelled == null || !Number.isFinite(state)) return false
		const s = Math.round(state)
		let m = this.learned.get(code)
		if (!m) {
			m = new Map()
			this.learned.set(code, m)
		}
		if (m.get(s)?.text === spelled) return false
		m.set(s, { pitch, text: spelled })
		return true
	}

	forget(): void {
		this.learned.clear()
	}

	/**
	 * Does this plugin use Tune RT's 17-state list? Yes when every state seen so far shows the
	 * list's name, and the parameter has more than 12 states or a state seen tells the two apart.
	 */
	usesList(code: string, p: PluginParam | undefined): boolean {
		const m = this.learned.get(code)
		if (!m?.size) return false
		for (const [s, v] of m) if (TUNE_RT_ROOTS[s] !== v.text) return false
		if ((p?.max ?? 0) > 11) return true
		for (const s of m.keys()) if (s >= 2) return true // from 2 on, the list (Db) and C-chromatic (D) differ
		return false
	}

	/** The root a state stands for, or null. A display text, when there is one, wins. */
	pitchOf(
		code: string,
		p: PluginParam | undefined,
		state: number | null | undefined,
		text?: string | null,
	): number | null {
		const fromText = parseNote(text)
		if (fromText != null) return fromText
		if (state == null || !Number.isFinite(state)) return null
		const s = Math.round(state)
		if (this.usesList(code, p)) return s >= 0 && s < TUNE_RT_ROOTS.length ? parseNote(TUNE_RT_ROOTS[s]) : null
		const exact = this.learned.get(code)?.get(s)
		if (exact) return exact.pitch
		const off = this.offset(code, p)
		return off == null ? null : transpose(s, -off.offset)
	}

	/**
	 * The state number to write for a root, and how sure that is. `spelling` ("Bb", "A#") picks
	 * between two states for the same key when the plugin has both; else the usual spelling.
	 */
	stateFor(
		code: string,
		p: PluginParam | undefined,
		pitch: number,
		spelling?: string | null,
	): { state: number; source: MappingSource } {
		if (this.usesList(code, p)) {
			const want = (spelling && parseNote(spelling) === pitch ? rootSpelling(spelling) : null) ?? KEY_NAMES[pitch]
			let i = TUNE_RT_ROOTS.findIndex((n) => n === want)
			if (i < 0) i = TUNE_RT_ROOTS.findIndex((n) => parseNote(n) === pitch)
			return { state: i, source: 'list' }
		}
		const m = this.learned.get(code)
		if (m) for (const [s, v] of m) if (v.pitch === pitch) return { state: s, source: 'learned' }
		const off = this.offset(code, p)
		if (off) return { state: transpose(pitch, off.offset), source: off.source }
		return { state: pitch, source: 'guess' }
	}

	/** state = (pitch + offset) mod 12, from one learned pair, else from the first state's text. */
	private offset(code: string, p: PluginParam | undefined): { offset: number; source: MappingSource } | null {
		const m = this.learned.get(code)
		if (m && m.size) {
			const [s, v] = m.entries().next().value as [number, { pitch: number }]
			return { offset: transpose(s, -v.pitch), source: 'learned-offset' }
		}
		const first = parseNote(p?.minText)
		if (first != null) return { offset: transpose(0, -first), source: 'range' }
		return null
	}
}

/** What a set of Tune instances shows together. */
export interface RootSummary {
	/** The root when every instance that is known shows the same one. */
	root: number | null
	/** Instances found. */
	count: number
	/** Instances whose root is known. */
	known: number
	/** False when two known instances show different roots. */
	agree: boolean
}

export function summarize(pitches: Array<number | null>): RootSummary {
	const known = pitches.filter((p): p is number => p != null)
	const agree = known.every((p) => p === known[0])
	return { root: known.length && agree ? known[0] : null, count: pitches.length, known: known.length, agree }
}
