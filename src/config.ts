import { SomeCompanionConfigField } from '@companion-module/base'
import { getDiscoveryCache, refreshDiscovery } from './discovery-cache.js'
import { multicastInterfaces } from './zdns-discover.js'
import { SURFACE_DEFAULT_PORT, SURFACE_DRIVER_REPO, SURFACE_DRIVER_URL } from './surface.js'

export type ModuleConfig = {
	/** Encoded "ip:port" picked from the discovered-LV1s dropdown. Empty = use custom host/port. */
	selected: string
	/** Manual override IP. Used if `selected` is empty. Blank = auto-discover first LV1. */
	host: string
	/** Manual override port. Used if `selected` is empty. 0 = auto-discover the port for `host`. */
	port: number
	/** Open a second, recorder-type connection to read the I/O patch (/Notify/IOConnections). */
	readIoPatch?: boolean
	/** 'myremote' = MyRemote protocol only (default). 'surface' = also connect to the
	 *  Companion Surface driver running inside eMotion LV1, which unlocks its actions. */
	mode?: 'myremote' | 'surface'
	/** TCP port of the Companion Surface driver (its .ini on the desk computer). */
	surfacePort?: number
	/** Before 2.1.4 the Companion Surface password was kept here, readable; the 2.1.4 upgrade script
	 *  moves it to the secrets (ModuleSecrets). */
	surfacePassword?: string
	/** IP or name (e.g. localhost) of the eMotion LV1 computer in Companion Surface mode (override).
	 *  Blank = the LV1 picked in `surfaceSelected`, else the first one found on the network. */
	surfaceHost?: string
	/** Companion Surface mode: IP of the LV1 picked from the discovered list. Empty = automatic. */
	surfaceSelected?: string
	/** Companion Surface mode: VU meter variables for every strip (more traffic from the desk). */
	surfaceVuVariables?: boolean
}

/** Kept in Companion's secrets store, not in the config: not shown back in the settings, not in exports. */
export type ModuleSecrets = {
	/** Password set in the Companion Surface .ini (blank = none). */
	surfacePassword?: string
}

const IPV4_OR_EMPTY = '/^$|^(?:(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)$/'
/** IPv4, a computer name (localhost, LV1-PC.local) or empty. A name needs a letter, so "192.168.1" stays an error. */
const IPV4_OR_NAME_OR_EMPTY =
	'/^$|^(?:(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)$' +
	'|^(?=[^.]*[A-Za-z]|.*\\.[^.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/'

export function GetConfigFields(config?: Partial<ModuleConfig>): SomeCompanionConfigField[] {
	const { entries, ageMs } = getDiscoveryCache()

	// Kick off a fresh discovery every time the config dialog opens (the background scans
	// keep the list current anyway). Companion's getConfigFields is synchronous so we can't
	// await — the next time the user opens this dialog, the cache reflects that scan.
	void refreshDiscovery()

	const ageStr = ageMs >= 0 ? `${Math.round(ageMs / 1000)} s ago` : 'never'

	// Name the interfaces we scan on. When the list comes back empty the operator's
	// only real question is whether we are even listening on the cable the desk is
	// patched into — "scanning…" does not answer that, and a FOH machine whose Wi-Fi
	// holds the default route while Ethernet holds the desk is the normal case.
	const ifaces = multicastInterfaces()
	const ifaceList = ifaces.length
		? ifaces.map((i) => `${i.name} ${i.address}`).join(', ')
		: 'none found — check this machine has an active network interface'

	const discoveryStatus =
		entries.length === 0
			? `⏳ No LV1s discovered yet. A scan is running in the background — close this dialog and reopen it in a few seconds.\n\n` +
				`Scanning on: ${ifaceList}\n\n` +
				`The LV1 must be on one of those subnets for auto-discovery to reach it. If it is not (routed network, VPN, Companion in Docker), leave the dropdown alone and type the LV1's IP into "LV1 IP (override)" below — with port 0 the module still finds the port itself.`
			: `✓ ${entries.length} LV1${entries.length > 1 ? 's' : ''} discovered (cached ${ageStr}). A fresh scan was just kicked off — close and reopen this dialog to see updated results.\n\n` +
				`Scanning on: ${ifaceList}`

	const selectChoices = [
		{
			id: '',
			label: entries.length ? '— pick one or use custom IP below —' : '— none discovered, use custom IP below —',
		},
		...entries.map((e) => ({
			id: `${e.addresses[0] || ''}:${e.port || ''}`,
			label: `${e.host || 'unknown'}  —  ${e.addresses[0] || '?'}:${e.port ?? '?'}`,
		})),
	]

	// Companion Surface mode needs only the computer's IP (the driver has a fixed port): one entry per IP.
	const surfaceChoices = [
		{ id: '', label: entries.length ? 'Automatic: first LV1 found' : 'Automatic: none found yet' },
	]
	for (const e of entries) {
		const ip = e.addresses[0]
		if (ip && !surfaceChoices.some((c) => c.id === ip))
			surfaceChoices.push({ id: ip, label: `${e.host || 'unknown'}  —  ${ip}` })
	}
	// Keep the saved pick valid while that desk is off (Companion checks values against the choices).
	const saved = config?.surfaceSelected
	if (saved && !surfaceChoices.some((c) => c.id === saved))
		surfaceChoices.push({ id: saved, label: `${saved} (not found now)` })
	const surfaceDiscovery =
		entries.length === 0
			? `⏳ No LV1 found yet. A scan is running in the background — close this dialog and reopen it in a few seconds.\n\n` +
				`Scanning on: ${ifaceList}\n\n` +
				`If the LV1 computer is on another subnet (routed network, VPN, Companion in Docker), type its IP below.`
			: `✓ ${entries.length} LV1${entries.length > 1 ? 's' : ''} found (scanned ${ageStr}; the list is kept up to date in the background).\n\n` +
				`Scanning on: ${ifaceList}`

	const surfaceOnly = "$(options:mode) == 'surface'"
	const myRemoteOnly = "$(options:mode) != 'surface'"

	return [
		{
			type: 'dropdown',
			id: 'mode',
			label: 'Connect through',
			width: 12,
			default: 'myremote',
			choices: [
				{ id: 'myremote', label: 'MyRemote' },
				{ id: 'surface', label: 'Companion Surface (driver inside eMotion LV1)' },
			],
		},
		{
			type: 'static-text',
			id: 'surface_help',
			label: 'Install Companion Surface on the eMotion LV1 computer',
			width: 12,
			isVisibleExpression: surfaceOnly,
			// Companion 5 renders static text as Markdown (links clickable).
			value:
				'On the computer that runs eMotion LV1, download the Companion Surface installer from its ' +
				`[latest release](${SURFACE_DRIVER_URL}) (Windows or macOS) and run it with eMotion closed. ` +
				'Then start eMotion, add **Companion Surface** in the Controls panel and save. ' +
				'In this mode the module talks only to Companion Surface; MyRemote is not used.\n\n' +
				`The driver is open source: [${SURFACE_DRIVER_REPO.replace('https://', '')}](${SURFACE_DRIVER_REPO})`,
		},
		{
			type: 'static-text',
			id: 'surface_discovery',
			label: 'Discovery',
			width: 12,
			isVisibleExpression: surfaceOnly,
			value: surfaceDiscovery,
		},
		{
			type: 'dropdown',
			id: 'surfaceSelected',
			label: 'Discovered LV1',
			width: 12,
			default: '',
			choices: surfaceChoices,
			isVisibleExpression: surfaceOnly,
		},
		{
			type: 'textinput',
			id: 'surfaceHost',
			label: 'eMotion LV1 computer IP or name (override)',
			width: 6,
			default: '',
			tooltip:
				'Optional: only when the LV1 is not in the list above. An IP, a computer name, or localhost when ' +
				'Companion runs on the eMotion computer. Blank = use the list.',
			regex: IPV4_OR_NAME_OR_EMPTY,
			isVisibleExpression: surfaceOnly,
		},
		{
			type: 'number',
			id: 'surfacePort',
			label: 'Companion Surface port',
			width: 3,
			default: SURFACE_DEFAULT_PORT,
			min: 1,
			max: 65535,
			isVisibleExpression: surfaceOnly,
		},
		{
			type: 'secret-text',
			id: 'surfacePassword',
			label: 'Password (blank = none)',
			width: 3,
			default: '',
			isVisibleExpression: surfaceOnly,
		},
		{
			type: 'checkbox',
			id: 'surfaceVuVariables',
			label: 'VU meter variables for every strip',
			tooltip:
				'Adds $(…:in1_vu) / _vu_r (dB) for every strip, updated twice a second. It asks eMotion for every strip’s meters: ' +
				'more traffic from the desk. VU feedbacks on buttons work without it.',
			width: 12,
			default: false,
			isVisibleExpression: surfaceOnly,
		},
		{
			type: 'static-text',
			id: 'discovery_status',
			isVisibleExpression: myRemoteOnly,
			label: 'Discovery',
			width: 12,
			value: discoveryStatus,
		},
		{
			type: 'dropdown',
			id: 'selected',
			isVisibleExpression: myRemoteOnly,
			label: 'Discovered LV1',
			width: 12,
			default: '',
			choices: selectChoices,
		},
		{
			type: 'static-text',
			id: 'override_hint',
			isVisibleExpression: myRemoteOnly,
			label: 'Custom address (override)',
			width: 12,
			value:
				"Optional — only fill these if the LV1 isn't discoverable (e.g. routed network). Manual host with port=0 will still auto-discover the port for that IP.",
		},
		{
			type: 'textinput',
			id: 'host',
			isVisibleExpression: myRemoteOnly,
			label: 'LV1 IP (override)',
			width: 6,
			default: '',
			// Accept empty (= use auto-discovery) OR a valid dotted-quad IPv4. We can't use
			// Regex.IP here because it rejects the empty string, which would lock the Save
			// button whenever the user doesn't want a manual override.
			regex: IPV4_OR_EMPTY,
		},
		{
			type: 'number',
			id: 'port',
			isVisibleExpression: myRemoteOnly,
			label: 'LV1 port (0 = auto)',
			width: 6,
			default: 0,
			min: 0,
			max: 65535,
		},
		{
			type: 'checkbox',
			id: 'readIoPatch',
			isVisibleExpression: myRemoteOnly,
			label: 'Read I/O patch (experimental, eMotion LV1 v17+)',
			tooltip:
				'Opens a second connection that registers like Waves Tracks Live — the only client type the LV1 sends its I/O patch to. ' +
				'Fills the *_patch variables. It shows up on the LV1 as an extra recorder connection.',
			width: 12,
			default: false,
		},
	]
}
