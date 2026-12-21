// A pretend eMotion LV1 with the Companion Surface driver, for trying the module without a desk.
// It speaks the driver's text protocol (see src/surface-client.ts) on TCP 9460 and knows:
//   - input channels 1-4 named "Vox 1".."Vox 4", 5-8 "Inst 1".."Inst 4"
//   - a Waves Tune in slot 1 of channels 1-4, with Speed, Scale Type and Scale Root parameters
//   - nothing else (every other read answers "not there")
//
//   node tools/mock-surface.mjs [port]
//
// Environment, to rehearse what the real desk might report:
//   LAYOUT      "real" (default): Tune RT as eMotion LV1 17.3 reports it — name "Tune RT", code
//               "LVLM", "Scale Root" at #40 with 17 states (C C# Db D D# Eb E F F# Gb G G# Ab A A# Bb B,
//               props say max 14 and no texts) and a letter-index "Root" at #16; everyone starts on A.
//               "chromatic": a plain 12-state root at #2 (the variables below apply to it).
//   TUNE_NAME   plugin name           (default "Tune RT")
//   TUNE_CODE   plugin code           (default "LVLM")
//   ROOT_NAME   root parameter name   (chromatic only; default "Scale Root")
//   ROOT_START  note of state 0       (chromatic only; default "C")
//   ROOT_PROPS  0 = props carry no first / last text (chromatic only)
//   NO_ECHO     1 = do not echo writes back (a desk that stays quiet)
//   LOADING_MS  for this long after starting, only channel 1's Tune is there (eMotion still loading
//               the session when the module connects); the other three appear after it
//
// Type on stdin to act as the engineer at the desk:
//   root <channel 1-8> <note>   change one Tune's root on the "desk"
//   show                        print every Tune's root

import net from 'node:net'
import readline from 'node:readline'

const PORT = parseInt(process.argv[2] ?? '9460', 10)
const MISSING = -12345
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const env = process.env
const TUNE_NAME = env.TUNE_NAME ?? 'Tune RT'
const TUNE_CODE = env.TUNE_CODE ?? 'LVLM'
const ROOT_NAME = env.ROOT_NAME ?? 'Scale Root'
const ROOT_PROPS = env.ROOT_PROPS !== '0'
const ECHO = env.NO_ECHO !== '1'

function note(text) {
	const m = /^([A-Ga-g])(#|b)?/.exec(String(text).trim())
	if (!m) return null
	return (LETTER[m[1].toUpperCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12
}
const REAL = (env.LAYOUT ?? 'real') !== 'chromatic'
const REAL_ROOTS = ['C', 'C#', 'Db', 'D', 'D#', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'G#', 'Ab', 'A', 'A#', 'Bb', 'B']
const START = note(env.ROOT_START ?? 'C') ?? 0
/** State n shows this note: Tune RT's 17-state list, or chromatic from ROOT_START. */
const rootText = (state) => (REAL ? (REAL_ROOTS[state] ?? '') : SHARPS[(START + state) % 12])
const rootState = (pitch) => (REAL ? REAL_ROOTS.findIndex((n) => note(n) === pitch) : (pitch - START + 12) % 12)
const ROOT_IDX = REAL ? 40 : 2
/** Tune RT's "Root": the letter of the root, A = 0 … G = 6, with no text. */
const letterIndex = (state) => 'ABCDEFG'.indexOf(rootText(state)[0])

const SCALES = ['Chromatic', 'Major', 'Natural Minor', 'Harmonic Minor', 'User']
/** Parameter catalogue of the Tune: index → definition. */
const PARAMS = {
	0: { name: 'Speed', min: 0, max: 100, minText: '0', maxText: '100', text: (v) => String(Math.round(v / 10)) },
	1: {
		name: 'Scale Type',
		min: 0,
		max: SCALES.length - 1,
		minText: SCALES[0],
		maxText: SCALES.at(-1),
		text: (v) => SCALES[v] ?? '',
	},
}
if (REAL) {
	// As eMotion reports it: max 14 in props, yet it takes (and shows) states up to 16.
	PARAMS[40] = { name: 'Scale Root', min: 0, max: 14, limit: 16, minText: '', maxText: '', text: rootText }
	PARAMS[16] = { name: 'Root', min: 0, max: 0, limit: 6, minText: '', maxText: '', text: () => '' }
} else {
	PARAMS[2] = {
		name: ROOT_NAME,
		min: 0,
		max: 11,
		minText: ROOT_PROPS ? rootText(0) : '',
		maxText: ROOT_PROPS ? rootText(11) : '',
		text: (v) => rootText(v),
	}
}

const names = new Map() // `${tt}.${track}` → name
for (let i = 0; i < 4; i++) names.set(`0.${i}`, `Vox ${i + 1}`)
for (let i = 4; i < 8; i++) names.set(`0.${i}`, `Inst ${i - 3}`)

/** Live values: `${track}.${param}` for the Tune on input `track`, slot 0. */
const values = new Map()
for (let t = 0; t < 4; t++) {
	values.set(`${t}.0`, 300)
	values.set(`${t}.1`, 1)
	setRoot(t, REAL ? 13 : rootState(0)) // A on the real layout (as found), else C
}
function setRoot(track, state) {
	values.set(`${track}.${ROOT_IDX}`, state)
	if (REAL) values.set(`${track}.16`, letterIndex(state))
}
const loadedAt = Date.now() + parseInt(env.LOADING_MS ?? '0', 10)
const tunesNow = () => (Date.now() < loadedAt ? 1 : 4)
const hasTune = (tt, track, slot) => tt === 0 && track >= 0 && track < tunesNow() && slot === 0

const clients = new Set()
const addr = (a) => a.join(' ')
const send = (sock, line) => sock.write(line + '\n')
const broadcast = (line) => clients.forEach((s) => send(s, line))

/** The value and text at an address, or null when the desk has nothing there. */
function read(a) {
	const [tt, track, group, secType, secIdx, cid] = a
	if (group === 8 && cid === -1 && secType === -1 && secIdx === -1) {
		const n = names.get(`${tt}.${track}`)
		return n == null ? null : { value: 0, text: n }
	}
	if (group === 4 && secIdx === -1 && hasTune(tt, track, secType)) {
		if (cid === 0) return { value: 0, text: TUNE_NAME }
		if (cid === 1) return { value: 0, text: TUNE_CODE }
	}
	if (group === 4 && cid === 11 && hasTune(tt, track, secType) && PARAMS[secIdx]) {
		const v = values.get(`${track}.${secIdx}`)
		return { value: v, text: PARAMS[secIdx].text(v) }
	}
	return null
}

function onLine(sock, line) {
	const parts = line.trim().split(/\s+/)
	const cmd = parts[0]
	const a = parts.slice(1, 7).map((n) => parseInt(n, 10))
	switch (cmd) {
		case 'ping':
			return send(sock, 'pong')
		case 'getx': {
			const r = read(a)
			return send(sock, r ? `val ${addr(a)} 0 ${r.value} ${r.text}` : `val ${addr(a)} 0 ${MISSING} `)
		}
		case 'getu':
			// getu <mode> <addr>: nothing here is read in real-world units.
			return send(sock, `valu ${parts[1]} ${parts.slice(2, 8).join(' ')} 1 0`)
		case 'props': {
			const [tt, track, group, secType, secIdx, cid] = a
			const p = group === 4 && cid === 11 && hasTune(tt, track, secType) ? PARAMS[secIdx] : null
			if (!p) return send(sock, `props ${addr(a)} 1`)
			const v = values.get(`${track}.${secIdx}`)
			return send(
				sock,
				`props ${addr(a)} 0 ${p.min} ${p.max} 1 ${v} | @d0='${p.name}' @1fd='${p.minText}' @27d='${p.maxText}'`,
			)
		}
		case 'setx': {
			const [tt, track, group, secType, secIdx, cid] = a
			const v = Math.round(parseFloat(parts[7]))
			const p = group === 4 && cid === 11 && hasTune(tt, track, secType) ? PARAMS[secIdx] : null
			if (!p) return
			const clamped = Math.max(p.min, Math.min(p.limit ?? p.max, v)) // eMotion keeps values in range
			if (secIdx === ROOT_IDX) setRoot(track, clamped)
			else values.set(`${track}.${secIdx}`, clamped)
			console.log(`[desk] Vox ${track + 1} ${p.name} ← ${p.text(clamped)} (state ${clamped})`)
			if (ECHO) broadcast(`ctl ${addr(a)} ${clamped} 0 ${p.text(clamped)}`)
			return
		}
		case 'scenes':
			return send(sock, 'scenes 0 rc=0')
		case 'modenames':
			return send(sock, 'modenames 0')
		case 'routeget':
			return send(sock, `route ${parts.slice(1, 5).join(' ')} 1 -1`)
		default:
			return // sub, meters, setu, settext… accepted and ignored
	}
}

net
	.createServer((sock) => {
		clients.add(sock)
		sock.setEncoding('latin1')
		console.log(`[mock] client connected from ${sock.remoteAddress}`)
		send(sock, 'hello lv1ctl 1 0 9.9.9')
		let buf = ''
		sock.on('data', (d) => {
			buf += d
			let i
			while ((i = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, i).replace(/\r$/, '')
				buf = buf.slice(i + 1)
				if (line) onLine(sock, line)
			}
		})
		sock.on('close', () => clients.delete(sock))
		sock.on('error', () => clients.delete(sock))
	})
	.listen(PORT, process.env.BIND ?? '127.0.0.1', () =>
		console.log(
			`[mock] Companion Surface mock on TCP ${PORT} — Tune "${TUNE_NAME}" (${TUNE_CODE}), ${REAL ? 'real Tune RT layout' : `chromatic root from ${rootText(0)}`}`,
		),
	)

readline.createInterface({ input: process.stdin }).on('line', (l) => {
	const [cmd, ch, n] = l.trim().split(/\s+/)
	if (cmd === 'show') {
		for (let t = 0; t < 4; t++) console.log(`Vox ${t + 1}: ${rootText(values.get(`${t}.${ROOT_IDX}`))}`)
		return
	}
	if (cmd === 'root') {
		const track = parseInt(ch, 10) - 1
		const pitch = note(n)
		if (!hasTune(0, track, 0) || pitch == null) return console.log('usage: root <1-4> <note>')
		const s = rootState(pitch)
		setRoot(track, s)
		broadcast(`ctl 0 ${track} 4 0 ${ROOT_IDX} 11 ${s} 0 ${rootText(s)}`)
		console.log(`[desk] Vox ${track + 1} root changed on the desk → ${rootText(s)}`)
	}
})
