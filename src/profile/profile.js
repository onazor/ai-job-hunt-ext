import { getProfile, saveProfile, getSettings, saveSettings, profileCompleteness } from '../lib/storage.js'
import { importResume, testProvider, PROVIDER_NAMES } from '../lib/ai.js'

const $ = sel => document.querySelector(sel)
const $$ = sel => [...document.querySelectorAll(sel)]
let profile = {}
let dirty = false

function setStatus(text, type = 'muted') {
  $('#status').textContent = text
  $('#status').className = type
}

// --- profile form ---

function entryTitle(node) {
  const get = f => node.querySelector(`[data-field=${f}]`)?.value.trim()
  const parts = [get('title') || get('degree'), get('company') || get('school')].filter(Boolean)
  if (parts.length) return parts.join(', ')
  return node.querySelector('[data-field=company]') ? 'New job' : 'New school'
}

function addEntry(listName, data = {}) {
  const node = $(`#${listName}-tpl`).content.firstElementChild.cloneNode(true)
  node.querySelectorAll('[data-field]').forEach(input => { input.value = data[input.dataset.field] || '' })
  node.querySelector('[data-remove]').onclick = () => { node.remove(); markDirty() }
  node.oninput = () => { node.querySelector('.entry-title').textContent = entryTitle(node) }
  node.querySelector('.entry-title').textContent = entryTitle(node)
  $(`#${listName}`).appendChild(node)
  return node
}

function readForm() {
  $$('[data-key]').forEach(input => { profile[input.dataset.key] = input.value.trim() })
  for (const listName of ['experience', 'education']) {
    profile[listName] = [...$(`#${listName}`).children].map(node => {
      const item = {}
      node.querySelectorAll('[data-field]').forEach(input => { item[input.dataset.field] = input.value.trim() })
      return item
    }).filter(item => Object.values(item).some(Boolean))
  }
}

// the page title shows the name, and the intro says how complete the profile is
function refreshTitle() {
  readForm()
  const name = `${profile.firstName || ''} ${profile.lastName || ''}`.trim()
  $('#pageTitle').textContent = name ? `${name}, your profile` : 'Your profile'
  $('#completeness').textContent = `It is ${profileCompleteness(profile)}% filled in.`
}

function render() {
  $$('[data-key]').forEach(input => { input.value = profile[input.dataset.key] || '' })
  for (const listName of ['experience', 'education']) {
    $(`#${listName}`).innerHTML = ''
    ;(profile[listName] || []).forEach(item => addEntry(listName, item))
  }
  $('#resumeName').textContent = profile.resumeFile ? profile.resumeFile.name : 'No file yet'
  refreshTitle()
}

// --- AI settings ---

function readSettings() {
  const model = $('#openaiModelSelect').value
  return {
    provider: $('[name=provider]:checked')?.value || 'anthropic',
    useBackup: $('#useBackup').checked,
    anthropicKey: $('#anthropicKey').value.trim(), anthropicModel: $('#anthropicModel').value,
    openaiKey: $('#openaiKey').value.trim(),
    openaiModel: model === 'custom' ? $('#openaiModel').value.trim() : model,
  }
}

function refreshProviderNote() {
  const s = readSettings()
  const other = s.provider === 'openai' ? 'anthropic' : 'openai'
  $('#providerNote').textContent = s.useBackup
    ? `${PROVIDER_NAMES[s.provider]} is used first. If it fails, ${PROVIDER_NAMES[other]} takes over.`
    : `Only ${PROVIDER_NAMES[s.provider]} is used.`
}

// show the text box only when "Other" is picked in the OpenAI model list
function showOpenaiModel(model) {
  const known = [...$('#openaiModelSelect').options].some(o => o.value === model && model !== 'custom')
  $('#openaiModelSelect').value = known ? model : 'custom'
  $('#openaiModel').value = known ? '' : model
  $('#openaiModel').hidden = known
}

$('#openaiModelSelect').onchange = () => {
  const isCustom = $('#openaiModelSelect').value === 'custom'
  $('#openaiModel').hidden = !isCustom
  if (isCustom) $('#openaiModel').focus()
}

// --- saving ---

function markDirty() {
  dirty = true
  setStatus('You have unsaved changes.', '')
}

async function save() {
  readForm()
  await saveProfile(profile)
  await saveSettings(readSettings())
  dirty = false
  refreshTitle()
  setStatus('Saved.', 'ok')
}

// --- résumé file ---

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

$('#resumeFile').onchange = async e => {
  const file = e.target.files[0]
  if (!file) return
  if (file.size > 5 * 1024 * 1024) return setStatus('That file is over 5 MB. Please use a smaller one.', 'error')
  profile.resumeFile = { name: file.name, type: file.type || 'application/octet-stream', data: await readFileAsBase64(file) }
  if (file.type === 'text/plain' && !$('[data-key=resumeText]').value) $('[data-key=resumeText]').value = await file.text()
  $('#resumeName').textContent = file.name
  markDirty()
}

// fills only the empty fields, so nothing the user typed is overwritten
$('#importBtn').onclick = async () => {
  readForm()
  const isPdf = profile.resumeFile?.type === 'application/pdf'
  if (!isPdf && !profile.resumeText) return setStatus('Choose a PDF résumé or paste your résumé text first.', 'error')
  const btn = $('#importBtn')
  btn.disabled = true
  setStatus('Reading your résumé...')
  try {
    const data = await importResume(readSettings(), isPdf ? profile.resumeFile : null, profile.resumeText)
    for (const [key, value] of Object.entries(data)) {
      const isEmpty = Array.isArray(profile[key]) ? !profile[key].length : !profile[key]
      if (isEmpty && value && (!Array.isArray(value) || value.length)) profile[key] = value
    }
    render()
    markDirty()
    setStatus('Done. Check the new details, then save.', '')
  } catch (err) {
    setStatus(err.message, 'error')
  } finally {
    btn.disabled = false
  }
}

// --- other events ---

$$('[data-add]').forEach(btn => {
  btn.onclick = () => {
    addEntry(btn.dataset.add).querySelector('input').focus()
    markDirty()
  }
})

$$('[data-toggle-key]').forEach(btn => {
  btn.onclick = () => {
    const input = $(`#${btn.dataset.toggleKey}`)
    input.type = input.type === 'password' ? 'text' : 'password'
    btn.textContent = input.type === 'password' ? 'Show' : 'Hide'
  }
})

$$('[data-test]').forEach(btn => {
  btn.onclick = async () => {
    const provider = btn.dataset.test
    const result = $(`[data-test-result=${provider}]`)
    result.className = 'small muted'
    result.textContent = 'Testing...'
    btn.disabled = true
    try {
      await testProvider(readSettings(), provider)
      result.textContent = 'The key works.'
      result.className = 'small ok'
    } catch (err) {
      result.textContent = err.message
      result.className = 'small error'
    } finally {
      btn.disabled = false
    }
  }
})

document.addEventListener('input', e => {
  if (!e.target.closest('.page')) return
  markDirty()
  refreshTitle()
})
document.addEventListener('change', e => { if (e.target.matches('[name=provider], #useBackup')) refreshProviderNote() })

$('#saveBtn').onclick = save
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save() }
})
window.addEventListener('beforeunload', e => { if (dirty) e.preventDefault() })

async function init() {
  profile = await getProfile()
  const s = await getSettings()
  $(`[name=provider][value=${s.provider}]`).checked = true
  $('#useBackup').checked = s.useBackup
  $('#anthropicKey').value = s.anthropicKey
  $('#anthropicModel').value = s.anthropicModel
  $('#openaiKey').value = s.openaiKey
  showOpenaiModel(s.openaiModel)
  render()
  refreshProviderNote()
}

init()
