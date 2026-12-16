// Companion Surface: the driver that runs inside eMotion LV1 (see surface-client.ts). Its source
// and installers live in their own repository; this module only links to them.

import type { ControlAddress } from './surface-client.js'

/** The oldest driver this module is meant for: an older one on the desk gets a hint to update. */
export const SURFACE_DRIVER_VERSION = '0.1.33'
/** The driver's own repository (source, releases, online updates). */
export const SURFACE_DRIVER_REPO = 'https://github.com/miglourenco/companion-surface-updates'
/** Its latest release (Windows and macOS installers). */
export const SURFACE_DRIVER_URL = `${SURFACE_DRIVER_REPO}/releases/latest`
export const SURFACE_DEFAULT_PORT = 9460

/** Controls verified in the eMotion UI (tt / track are the desk's track type / index). */
export const SurfaceControls = {
	/** Talk Back TALK button: 1 = talking. */
	talk: (): ControlAddress => ({ tt: 8, track: 0, group: 14, secType: -1, secIdx: -1, cid: 0 }),
	/** Plugin slot bypass in a strip's rack, slot 0-7: 1 = bypassed. */
	slotBypass: (tt: number, track: number, slot: number): ControlAddress => ({
		tt,
		track,
		group: 4,
		secType: slot,
		secIdx: -1,
		cid: 3,
	}),
	/** The whole plugin rack of a strip: 1 = In, 0 = Out. */
	rackIn: (tt: number, track: number): ControlAddress => ({ tt, track, group: 0, secType: -1, secIdx: -1, cid: 17 }),
}

/** Compare dotted versions: < 0 when a is older than b. */
export function compareVersions(a: string, b: string): number {
	const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
	const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (pa[i] ?? 0) - (pb[i] ?? 0)
		if (d) return d
	}
	return 0
}
