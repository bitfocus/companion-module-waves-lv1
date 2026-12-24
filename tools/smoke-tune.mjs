// End-to-end check of the WavesTune feature without Companion or a desk: starts the mock desk
// (tools/mock-surface.mjs), connects the module's own SurfaceClient to it, and runs the built
// WavesTune code (dist/tune.js) against it with a minimal stand-in for the module instance.
//
//   yarn build && node tools/smoke-tune.mjs
//   ROOT_START=A ROOT_PROPS=0 node tools/smoke-tune.mjs     (a desk whose list starts on A, no texts in props)
//
// Exits 1 on the first failed check.

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = (f) => path.join(here, '..', 'dist', f)
const { SurfaceClient, controlKey } = await import(dist('surface-client.js'))
const { SurfaceModel, strip } = await import(dist('surface-model.js'))
const { RootMapper } = await import(dist('tune-core.js'))
const { setTuneRoot, tuneSummary, tuneLearn, tuneInstances, tuneActions } = await import(dist('tune.js'))

const PORT = 19460 + Math.floor(Math.random() * 500)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const mock = spawn(process.execPath, [path.join(here, 'mock-surface.mjs'), String(PORT)], {
	env: process.env,
	stdio: ['pipe', 'pipe', 'inherit'],
})
const deskLog = []
mock.stdout.on('data', (d) => deskLog.push(...String(d).trim().split('\n')))
await sleep(400)

const client = new SurfaceClient({ host: '127.0.0.1', port: PORT, reconnectMs: 500 })
const logs = []
const self = {
	label: 'lv1',
	surface: client,
	surfaceModel: new SurfaceModel(),
	surfaceControls: new Map(),
	tuneRoots: new RootMapper(),
	log: (level, msg) => logs.push(`[${level}] ${msg}`),
	/** Rack re-reads asked for, as LV1Instance.surfaceRereadRacks does them. */
	rereads: [],
	surfaceRereadRacks(only) {
		this.rereads.push(only ? `${only.tt}.${only.track}` : 'inputs')
		for (const { track } of this.surfaceModel.list(only?.tt ?? 0)) {
			if (only && track !== only.track) continue
			for (let s = 0; s < 8; s++) {
				client.getx(strip.slotName(only?.tt ?? 0, track, s))
				client.getx(strip.slotCode(only?.tt ?? 0, track, s))
			}
		}
		return true
	},
	surfacePluginText(tt, track, slot, index) {
		const a = strip.param(tt, track, slot, index)
		const c = this.surfaceControls.get(controlKey(a))
		if (c) return c.text
		client.getx(a)
		return null
	},
	// The parts of LV1Instance.surfaceChangePluginParam a state parameter uses.
	async surfaceChangePluginParam(tt, track, slot, p, mode, value) {
		assert.equal(mode, 'set')
		const a = strip.param(tt, track, slot, p.index)
		client.setx(a, value)
		const prev = this.surfaceControls.get(controlKey(a))
		this.surfaceControls.set(controlKey(a), { ...a, value, text: prev?.text ?? '' })
	},
}
const asked = new Set()
client.on('control', (c) => {
	self.surfaceControls.set(controlKey(c), c)
	self.surfaceModel.applyControl(c)
	if (self.surfaceModel.applySlot(c)) {
		const slot = self.surfaceModel.slots.get(`${c.tt}.${c.track}.${c.secType}`)
		if (slot?.code && slot.name && !asked.has(slot.code)) {
			asked.add(slot.code)
			for (let i = 0; i < 128; i++) {
				client.props(strip.param(c.tt, c.track, c.secType, i))
				client.getx(strip.param(c.tt, c.track, c.secType, i))
			}
		}
	}
	tuneLearn(self, c)
})
client.on('props', (p) => {
	const slot = self.surfaceModel.slots.get(`${p.tt}.${p.track}.${p.secType}`)
	if (slot) self.surfaceModel.applyProps(slot.code, slot.name, p)
})
client.connect()
await new Promise((r) => client.once('ready', r))
for (const a of self.surfaceModel.probeAddresses()) client.getx(a)
await sleep(300)
const target = { scope: 'inputs', strip: { tt: 0, track: 0 }, match: 'tune' }
const roots = () => tuneInstances(self, target).map((i) => i.track)
const sum = async () => {
	tuneSummary(self, target) // asks for anything unknown
	await sleep(150)
	return tuneSummary(self, target)
}
const C = 0,
	D = 2,
	Ds = 3,
	F = 5

let failed = false
async function check(name, fn) {
	try {
		await fn()
		console.log(`✔ ${name}`)
	} catch (e) {
		failed = true
		console.log(`✖ ${name}\n   ${e.message.split('\n').join('\n   ')}`)
	}
}

await check('no Tune known yet: Root up re-reads the input racks once, then changes all 4', async () => {
	assert.deepEqual(roots(), [])
	const act = tuneActions(self)
	const up = () => act.tuneStepRoot.callback({ options: { dir: 'up', steps: '1', scope: 'inputs', match: 'tune' } }, {})
	const start = (process.env.LAYOUT ?? 'real') !== 'chromatic' ? 'A' : 'C'
	await Promise.all([
		up(), // needs the root the desk shows, so it waits for the values too
		act.tuneSetRoot.callback({ options: { root: start, scope: 'inputs', match: 'tune' } }, {}), // the last press wins
	])
	await sleep(200)
	assert.deepEqual(self.rereads, ['inputs'])
	const writes = deskLog.filter((l) => l.includes('←'))
	assert.equal(writes.length, 8, deskLog.join('\n'))
	for (let ch = 1; ch <= 4; ch++)
		assert.match(writes.filter((l) => l.includes(`Vox ${ch} `)).at(-1) ?? '', new RegExp(`← ${start} `))
	assert.equal(logs.filter((l) => l.includes('[warn]')).length, 0, logs.join('\n'))
})
await check('finds the 4 Tunes on Vox 1-4, slot 1, with a root parameter', async () => {
	assert.deepEqual(roots(), [0, 1, 2, 3])
	for (const i of tuneInstances(self, target)) assert.equal(i.params.length, 1, `${i.name}: root param`)
})
const REAL = (process.env.LAYOUT ?? 'real') !== 'chromatic'
await check(`reads the starting root: ${REAL ? 'A' : 'C'} on all`, async () => {
	const s = await sum()
	assert.equal(s.root, REAL ? 9 : C)
	assert.equal(s.agree, true)
})
await check('Set root D writes every Tune', async () => {
	assert.equal(await setTuneRoot(self, target, D), 4)
	await sleep(200)
	assert.equal((await sum()).root, D)
})
await check('a change on the desk shows as "disagree"', async () => {
	mock.stdin.write('root 2 F\n')
	await sleep(200)
	const s = await sum()
	assert.equal(s.agree, false)
	assert.equal(s.root, null)
})
await check('"Match all to the first" copies Vox 1 (D) to the others', async () => {
	await tuneActions(self).tuneResync.callback({ options: { scope: 'inputs', match: 'tune' } }, {})
	await sleep(200)
	const s = await sum()
	assert.equal(s.agree, true)
	assert.equal(s.root, D)
})
await check('Root up goes D → D#', async () => {
	await tuneActions(self).tuneStepRoot.callback(
		{ options: { dir: 'up', steps: '1', scope: 'inputs', match: 'tune' } },
		{},
	)
	await sleep(200)
	assert.equal((await sum()).root, Ds)
})
await check('Set root takes "Bb major" and variables-style text', async () => {
	await tuneActions(self).tuneSetRoot.callback({ options: { root: 'Bb major', scope: 'inputs', match: 'tune' } }, {})
	await sleep(200)
	assert.equal((await sum()).root, 10)
})
await check('one strip only: Vox 3 to F leaves the others', async () => {
	await setTuneRoot(self, { scope: 'strip', strip: { tt: 0, track: 2 }, match: 'tune' }, F)
	await sleep(200)
	const s = await sum()
	assert.equal(s.agree, false)
})
await check('the desk shows the notes we meant (mock log)', async () => {
	const last = deskLog.filter((l) => l.includes('Vox 3') && l.includes('←')).at(-1) ?? ''
	assert.match(last, /← F /)
})
if (REAL)
	await check('real layout: "A#" and "Bb" pick their own states (14 / 15)', async () => {
		await tuneActions(self).tuneSetRoot.callback({ options: { root: 'A#', scope: 'inputs', match: 'tune' } }, {})
		await sleep(200)
		assert.match(deskLog.filter((l) => l.includes('Vox 1') && l.includes('←')).at(-1) ?? '', /← A# \(state 14\)/)
		await tuneActions(self).tuneSetRoot.callback({ options: { root: 'Bb', scope: 'inputs', match: 'tune' } }, {})
		await sleep(200)
		assert.match(deskLog.filter((l) => l.includes('Vox 1') && l.includes('←')).at(-1) ?? '', /← Bb \(state 15\)/)
		assert.equal((await sum()).root, 10)
	})
await check('slide notes: "Key: Eb" sets Eb; notes without a key change nothing, quietly', async () => {
	const notes = (root) =>
		tuneActions(self).tuneSetRoot.callback({ options: { root, quiet: true, scope: 'inputs', match: 'tune' } }, {})
	await notes('Intro x2\n[Key: Eb]\nband only')
	await sleep(200)
	assert.equal((await sum()).root, Ds)
	const before = logs.length
	await notes('A cappella first verse')
	await notes('')
	await sleep(200)
	assert.equal((await sum()).root, Ds)
	assert.equal(logs.slice(before).filter((l) => l.includes('[warn]')).length, 0, logs.slice(before).join('\n'))
})
await check('Tunes known: none of the actions above read the racks again', async () => {
	assert.deepEqual(self.rereads, ['inputs'])
})
await check('nothing found: a strip without a Tune is read once, not on every press', async () => {
	const press = (root) =>
		tuneActions(self).tuneSetRoot.callback({ options: { root, scope: 'strip', strip: '0:5', match: 'tune' } }, {})
	await press('D')
	await press('F')
	assert.equal(logs.filter((l) => l.includes('no plugin matching')).length, 2, logs.join('\n'))
	assert.deepEqual(self.rereads, ['inputs', '0.5'])
})
await check('"Look for Tunes again" reads the input racks', async () => {
	await tuneActions(self).tuneRefresh.callback({ options: {} }, {})
	assert.deepEqual(self.rereads, ['inputs', '0.5', 'inputs'])
})
await check('no "guessing the order" warning was needed', async () => {
	assert.equal(logs.filter((l) => l.includes('not known yet')).length, 0, logs.join('\n'))
})

client.disconnect()
mock.kill()
if (logs.length) console.log('\nmodule log:\n  ' + logs.join('\n  '))
process.exitCode = failed ? 1 : 0
