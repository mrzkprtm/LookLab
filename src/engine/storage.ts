import { get, set } from 'idb-keyval'
import type { Preset } from './presets'

const KEY = 'looklab.customPresets.v1'

export async function loadCustomPresets(): Promise<Preset[]> {
  try {
    return ((await get(KEY)) as Preset[] | undefined) ?? []
  } catch {
    return []
  }
}

export async function saveCustomPresets(list: Preset[]) {
  try {
    await set(KEY, list)
  } catch (e) {
    console.warn('Could not persist presets', e)
  }
}
