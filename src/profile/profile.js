import { getProfile, saveProfile, getSettings, saveSettings } from '../lib/storage.js'
import { importResume } from '../lib/ai.js'

const $ = sel => document.querySelector(sel)
let profile = {}

function setStatus(text, isError = false) {
  $('#status').textContent = text
  $('#status').className = isError ? 'error' : 'muted'
}

function addEntry(listName, data = {}) {
  const node = $(`#${listName}-tpl`).content.firstElementChild.cloneNode(true)
  node.querySelectorAll('[data-field]').forEach(input => { input.value = data[input.dataset.field] || '' })
  node.querySelector('[data-remove]').onclick = () => node.remove()
  $(`#${listName}`).appendChild(node)
}

function render() {
  document.querySelectorAll('[data-key]').forEach(input => { input.value = profile[input.dataset.key] || '' })
  for (const listName of ['experience', 'education']) {
    $(`#${listName}`).innerHTML = ''
    ;(profile[listName] || []).forEach(item => addEntry(listName, item))
  }
  $('#resumeName').textContent = profile.resumeFile ? `Saved: ${profile.resumeFile.name}` : 'No file saved'
}

function readForm() {
  document.querySelectorAll('[data-key]').forEach(input => { profile[input.dataset.key] = input.value.trim() })
  for (const listName of ['experience', 'education']) {
    profile[listName] = [...$(`#${listName}`).children].map(node => {
      const item = {}
      node.querySelectorAll('[data-field]').forEach(input => { item[input.dataset.field] = input.value.trim() })
      return item
    }).filter(item => Object.values(item).some(Boolean))
  }
}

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
  if (file.size > 5 * 1024 * 1024) return setStatus('File is larger than 5 MB. Please use a smaller file.', true)
  profile.resumeFile = { name: file.name, type: file.type || 'application/octet-stream', data: await readFileAsBase64(file) }
  if (file.type === 'text/plain' && !$('[data-key=resumeText]').value) $('[data-key=resumeText]').value = await file.text()
  $('#resumeName').textContent = `Selected: ${file.name} (click Save)`
}

document.querySelectorAll('[data-add]').forEach(btn => { btn.onclick = () => addEntry(btn.dataset.add) })

$('#saveBtn').onclick = async () => {
  readForm()
  await saveProfile(profile)
  await saveSettings({ apiKey: $('#apiKey').value.trim(), model: $('#model').value })
  setStatus('Saved ✓')
}

// fills only the empty fields, so nothing the user typed is overwritten
$('#importBtn').onclick = async () => {
  readForm()
  const isPdf = profile.resumeFile?.type === 'application/pdf'
  if (!isPdf && !profile.resumeText) return setStatus('Upload a PDF résumé or paste your résumé text first.', true)
  const btn = $('#importBtn')
  btn.disabled = true
  setStatus('Reading your résumé...')
  try {
    await saveSettings({ apiKey: $('#apiKey').value.trim(), model: $('#model').value })
    const data = await importResume(await getSettings(), isPdf ? profile.resumeFile : null, profile.resumeText)
    for (const [key, value] of Object.entries(data)) {
      const isEmpty = Array.isArray(profile[key]) ? !profile[key].length : !profile[key]
      if (isEmpty && value && (!Array.isArray(value) || value.length)) profile[key] = value
    }
    render()
    setStatus('Imported. Review the fields, then click Save profile.')
  } catch (err) {
    setStatus(err.message, true)
  } finally {
    btn.disabled = false
  }
}

async function init() {
  profile = await getProfile()
  const settings = await getSettings()
  $('#apiKey').value = settings.apiKey
  $('#model').value = settings.model
  render()
}

init()
