// profile and settings live in chrome.storage.local: on this device only, never synced

export const DEFAULT_MODEL = 'claude-opus-5-5'

export async function getProfile() {
  const { profile } = await chrome.storage.local.get('profile')
  return profile || { education: [], experience: [] }
}

export async function saveProfile(profile) {
  await chrome.storage.local.set({ profile })
}

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings')
  return { apiKey: '', model: DEFAULT_MODEL, ...settings }
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings })
}
