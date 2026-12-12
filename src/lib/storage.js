// profile and settings live in chrome.storage.local: on this device only, never synced

export const DEFAULTS = {
  provider: 'anthropic', // which AI to try first: 'anthropic' or 'openai'
  useBackup: true, // try the other provider if the first one fails or has no key
  anthropicKey: '', anthropicModel: 'claude-opus-5-5',
  openaiKey: '', openaiModel: 'gpt-6.3-astra',
}

export async function getProfile() {
  const { profile } = await chrome.storage.local.get('profile')
  return profile || { education: [], experience: [] }
}

export async function saveProfile(profile) {
  await chrome.storage.local.set({ profile })
}

// share of the most useful profile fields that are filled in, from 0 to 100
export function profileCompleteness(p) {
  const checks = [
    p.firstName, p.lastName, p.email, p.phone, p.city, p.country, p.linkedin, p.currentTitle, p.skills,
    p.experience?.length, p.education?.length, p.resumeFile || p.resumeText, p.workAuthorization, p.sponsorship,
  ]
  return Math.round((checks.filter(Boolean).length / checks.length) * 100)
}

export async function getSettings() {
  const { settings = {} } = await chrome.storage.local.get('settings')
  // settings saved by the first version used apiKey/model for Claude
  if (settings.apiKey && !settings.anthropicKey) settings.anthropicKey = settings.apiKey
  if (settings.model && !settings.anthropicModel) settings.anthropicModel = settings.model
  delete settings.apiKey
  delete settings.model
  return { ...DEFAULTS, ...settings }
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings })
}
