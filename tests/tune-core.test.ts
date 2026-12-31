import assert from 'node:assert/strict'
import test from 'node:test'
import type { PluginInfo, PluginParam } from '../src/surface-model.ts'
import {
	RootMapper,
	TUNE_RT_ROOTS,
	findRootParams,
	keyName,
	rootSpelling,
	findKey,
	isTunePlugin,
	noteName,
	parseNote,
	summarize,
	transpose,
} from '../src/tune-core.ts'

function param(index: number, name: string, minText = '', maxText = '', max = 11): PluginParam {
	return { index, name, min: 0, max, minText, maxText, kind: 'state', scale: null }
}

function plugin(code: string, params: PluginParam[]): PluginInfo {
	return { code, name: code, params: new Map(params.map((p) => [p.index, p])) }
}

void test('parseNote: spellings, accidentals and trailing text', () => {
	assert.equal(parseNote('C'), 0)
	assert.equal(parseNote('c#'), 1)
	assert.equal(parseNote('Db'), 1)
	assert.equal(parseNote('D♭'), 1)
	assert.equal(parseNote('F♯'), 6)
	assert.equal(parseNote('C#/Db'), 1)
	assert.equal(parseNote('Bb major'), 10)
	assert.equal(parseNote('Bbm'), 10)
	assert.equal(parseNote('A minor'), 9)
	assert.equal(parseNote('Cb'), 11)
	assert.equal(parseNote('B#'), 0)
	assert.equal(parseNote(' G '), 7)
	assert.equal(parseNote('Gmaj7'), 7)
})

void test('parseNote: rejects what is not a note', () => {
	for (const t of ['', 'Bypass', 'Off', 'Chromatic', 'H', 'Eb7x', null, undefined, {}]) {
		assert.equal(parseNote(t), null, JSON.stringify(t) ?? 'undefined')
	}
})

void test('noteName / transpose wrap around', () => {
	assert.equal(noteName(1), 'C#')
	assert.equal(noteName(1, true), 'Db')
	assert.equal(noteName(null), '')
	assert.equal(transpose(11, 1), 0)
	assert.equal(transpose(0, -1), 11)
	assert.equal(transpose(5, 14), 7)
})

void test('isTunePlugin matches name or code, any case', () => {
	assert.equal(isTunePlugin({ name: 'WavesTune RT', code: 'XYZM' }), true)
	assert.equal(isTunePlugin({ name: 'Waves Tune Real-Time', code: '' }), true)
	assert.equal(isTunePlugin({ name: 'Whatever', code: 'TUNE' }), true)
	assert.equal(isTunePlugin({ name: 'EMO-Q4', code: 'MQ4M' }), false)
	assert.equal(isTunePlugin({ name: 'My Pitch Fixer', code: 'PF' }, 'pitch'), true)
})

void test('findRootParams: picks the root, never the scale type', () => {
	const info = plugin('WTRT', [
		param(0, 'Speed', '0', '100', 100),
		param(1, 'Scale Type', 'Chromatic', 'User'),
		param(2, 'Scale Root', 'C', 'B'),
		param(3, 'Transpose', '-12', '12', 24),
	])
	assert.deepEqual(
		findRootParams(info).map((p) => p.name),
		['Scale Root'],
	)
})

void test('findRootParams: "Key" when there is no root; L / R for stereo', () => {
	assert.deepEqual(
		findRootParams(plugin('A', [param(4, 'Key', 'C', 'B'), param(5, 'Key Type')])).map((p) => p.index),
		[4],
	)
	assert.deepEqual(
		findRootParams(plugin('B', [param(7, 'Root-R'), param(6, 'Root-L'), param(8, 'Scale-L')])).map((p) => p.index),
		[6, 7],
	)
	assert.deepEqual(findRootParams(plugin('C', [param(0, 'Gain')])), [])
	assert.deepEqual(findRootParams(undefined), [])
})

void test('RootMapper: range fallback from the first state text', () => {
	const m = new RootMapper()
	const p = param(2, 'Scale Root', 'C', 'B')
	assert.deepEqual(m.stateFor('WTRT', p, 0), { state: 0, source: 'range' })
	assert.deepEqual(m.stateFor('WTRT', p, 7), { state: 7, source: 'range' })
	// A list that starts on A (state 0 = A): C is state 3.
	const fromA = param(2, 'Scale Root', 'A', 'G#')
	assert.deepEqual(m.stateFor('OTHER', fromA, 0), { state: 3, source: 'range' })
	assert.equal(m.pitchOf('OTHER', fromA, 3), 0)
})

void test('RootMapper: guesses C = 0 only when nothing is known', () => {
	const m = new RootMapper()
	assert.deepEqual(m.stateFor('X', param(0, 'Root'), 4), { state: 4, source: 'guess' })
	assert.equal(m.pitchOf('X', param(0, 'Root'), 4), null)
})

void test('RootMapper: one learned pair sets the order; exact pairs win', () => {
	const m = new RootMapper()
	const p = param(2, 'Scale Root') // no texts in props
	assert.equal(m.learn('WTRT', 5, 'D'), true) // state 5 shows D → offset 3
	assert.equal(m.learn('WTRT', 5, 'D'), false)
	assert.deepEqual(m.stateFor('WTRT', p, 2), { state: 5, source: 'learned' })
	assert.deepEqual(m.stateFor('WTRT', p, 0), { state: 3, source: 'learned-offset' })
	assert.equal(m.pitchOf('WTRT', p, 3), 0)
	assert.equal(m.pitchOf('WTRT', p, 99, 'F#'), 6) // display text wins
	assert.equal(m.learn('WTRT', 1, 'not a note'), false)
})

void test('summarize: agreement, unknowns and mixed roots', () => {
	assert.deepEqual(summarize([2, 2, null]), { root: 2, count: 3, known: 2, agree: true })
	assert.deepEqual(summarize([2, 4]), { root: null, count: 2, known: 2, agree: false })
	assert.deepEqual(summarize([]), { root: null, count: 0, known: 0, agree: true })
})

/** Waves Tune RT on eMotion LV1 17.3, as the Companion Surface driver reported it (2026-12-20). */
function realTuneRt(): PluginInfo {
	return plugin('LVLM', [
		param(6, 'Note Status Graph', 'User Scale', 'Asavari (Carnatic)', 32),
		param(16, 'Root', '', '', 0),
		param(23, 'Keyboard', '', '', 0),
		param(26, 'Scale Type Popup', 'User Scale', 'Asavari (Carnatic)', 32),
		param(39, 'Scale Type', 'User Scale', 'Asavari (Carnatic)', 32),
		param(40, 'Scale Root', '', '', 14),
	])
}

void test('real Tune RT: "Scale Root" wins over the letter-index "Root"', () => {
	assert.deepEqual(
		findRootParams(realTuneRt()).map((p) => p.index),
		[40],
	)
})

void test('real Tune RT: 17-state list from one report, spelling kept', () => {
	const m = new RootMapper()
	const p = realTuneRt().params.get(40)
	m.learn('LVLM', 13, 'A') // what the desk showed on connect
	assert.equal(m.usesList('LVLM', p), true)
	assert.deepEqual(m.stateFor('LVLM', p, 4), { state: 6, source: 'list' }) // E
	assert.deepEqual(m.stateFor('LVLM', p, 10), { state: 15, source: 'list' }) // Bb by default
	assert.deepEqual(m.stateFor('LVLM', p, 10, 'A#'), { state: 14, source: 'list' })
	assert.deepEqual(m.stateFor('LVLM', p, 1, 'c# minor'), { state: 1, source: 'list' })
	assert.deepEqual(m.stateFor('LVLM', p, 1), { state: 2, source: 'list' }) // Db
	assert.deepEqual(m.stateFor('LVLM', p, 11), { state: 16, source: 'list' }) // B
	for (let s = 0; s < TUNE_RT_ROOTS.length; s++) assert.equal(m.pitchOf('LVLM', p, s), parseNote(TUNE_RT_ROOTS[s]))
})

void test('a plain 12-state C-chromatic list is not mistaken for Tune RT', () => {
	const m = new RootMapper()
	const p = param(2, 'Scale Root', 'C', 'B', 11)
	m.learn('OTHER', 2, 'D')
	assert.equal(m.usesList('OTHER', p), false)
	assert.deepEqual(m.stateFor('OTHER', p, 4), { state: 4, source: 'learned-offset' })
})

void test('keyName / rootSpelling', () => {
	assert.equal(keyName(1), 'Db')
	assert.equal(keyName(6), 'F#')
	assert.equal(keyName(null), '')
	assert.equal(rootSpelling('bb major'), 'Bb')
	assert.equal(rootSpelling('F♯'), 'F#')
	assert.equal(rootSpelling('Bypass'), null)
})

void test('findKey: a key on its own, or after the word "key" in longer text', () => {
	const k = (t: unknown) => {
		const r = findKey(t)
		return r && `${r.pitch}:${r.spelling}`
	}
	// the text is only a key (a Set root button or variable)
	assert.equal(k('Bb'), '10:Bb')
	assert.equal(k(' c# minor '), '1:C#')
	assert.equal(k('Bbm'), '10:Bb')
	assert.equal(k('C#/Db'), '1:C#')
	assert.equal(k('A#'), '10:A#')
	assert.equal(k('G major'), '7:G')
	assert.equal(k('E♭'), '3:Eb')
	// slide notes
	assert.equal(k('Key: Bb'), '10:Bb')
	assert.equal(k('key:Eb'), '3:Eb')
	assert.equal(k('KEY - F#m'), '6:F#')
	assert.equal(k('Intro x2\n[Key Eb]\nwatch the band'), '3:Eb')
	assert.equal(k('Key change to C'), '0:C')
	assert.equal(k('Key change: D'), '2:D')
	assert.equal(k('in the key of D'), '2:D')
	assert.equal(k('Key = A, capo 2'), '9:A')
	assert.equal(k('Key: Bb → C'), '10:Bb')
	// no key: never guessed
	assert.equal(k(''), null)
	assert.equal(k(undefined), null)
	assert.equal(k('A cappella first verse'), null)
	assert.equal(k('Be still'), null)
	assert.equal(k('Keys only for the intro'), null)
	assert.equal(k('Keyboard: pad in D'), null)
	assert.equal(k('monkey business'), null)
	assert.equal(k('Key changes here'), null)
	assert.equal(k('Key: up a step'), null)
	assert.equal(k('Bb please'), null)
})
