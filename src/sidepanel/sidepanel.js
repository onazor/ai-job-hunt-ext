import { getProfile, getSettings } from '../lib/storage.js'
import { runInPage, collect } from '../lib/page.js'
import { extractJob, writeCoverLetter, answerFields } from '../lib/ai.js'

const $ = sel => document.querySelector(sel)
const view = $('#view')
let job = null // the job being applied to; kept until the user reads a new one
let answers = [] // [{ field, answer, missing }]

const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

// --- status and busy state ---

function setStatus(text, type = 'info') {
  $('#status').hidden = !text
  $('#status').className = `status ${type}`
  $('#status').textContent = text
}

async function busy(text, task) {
  // only re-enable the buttons we disable here, so intentionally disabled ones stay that way
  const buttons = [...document.querySelectorAll('button:not(:disabled)')]
  buttons.forEach(b => { b.disabled = true })
  setStatus(text, 'busy')
  try {
    await task()
    if ($('#status').classList.contains('busy')) setStatus('')
  } catch (err) {
    console.error(err)
    setStatus(err.message || String(err), 'error')
  } finally {
    buttons.forEach(b => { b.disabled = false })
  }
}

// --- job posting ---

function showJob() {
  if (!job) return ($('#jobInfo').textContent = 'No job read yet.')
  const title = job.title || 'Job description'
  $('#jobInfo').innerHTML = `<strong>${esc(title)}</strong>${job.company ? ` at ${esc(job.company)}` : ''}${job.location ? `<div class="muted">${esc(job.location)}</div>` : ''}`
}

async function readJob() {
  const results = await runInPage('pageText')
  const pages = results.map(r => r.result).filter(p => p && p.text.trim()).sort((a, b) => b.isTop - a.isTop)
  const found = await extractJob(await getSettings(), pages)
  if (!found.found) throw new Error('No job posting found on this page. Open the job description, or paste it instead.')
  job = found
  await chrome.storage.session.set({ job })
  showJob()
}

async function ensureJob() {
  if (!job) await readJob()
  return job
}

// --- page helpers ---

async function setField(field, value) {
  const [res] = await runInPage('setValue', { id: field.id, value }, field.frameId)
  return res?.result || { ok: false, note: 'Could not reach the field' }
}

function focusField(field) {
  runInPage('focus', field.id, field.frameId).catch(() => {})
}

const STATUS_LABELS = {
  filled: ['ok', 'Filled'], prefilled: ['ok', 'Already filled'], 'no-data': ['warn', 'Missing in profile'],
  failed: ['warn', 'Could not fill'], unmatched: ['todo', 'Needs an answer'], coverLetter: ['todo', 'Cover letter'], skipped: ['muted', 'Skipped'],
}

function fieldRow(field, index, statusKey, detail) {
  const [tone, text] = STATUS_LABELS[statusKey] || ['muted', statusKey]
  return `<li class="field-row" data-index="${index}">
    <span class="dot ${tone}"></span>
    <div class="grow"><div>${esc(field.label || '(no label)')}${field.required ? ' <span class="req">*</span>' : ''}</div>
    <div class="muted small">${esc(detail || text)}</div></div></li>`
}

function bindRows(fields) {
  view.querySelectorAll('.field-row').forEach(row => { row.onclick = () => focusField(fields[row.dataset.index]) })
}

// --- autofill ---

let lastReport = []

async function autofill() {
  const profile = await getProfile()
  if (!profile.firstName && !profile.email) throw new Error('Your profile is empty. Click "Manage profile" to fill it in first.')
  lastReport = await collect('autofill', profile)
  return lastReport
}

function needsAnswer(f) {
  return ['unmatched', 'no-data', 'failed'].includes(f.status) && f.kind !== 'file'
}

async function showAutofill() {
  const report = await autofill()
  if (!report.length) return (view.innerHTML = '<p class="muted">No form fields found on this page.</p>')
  const filled = report.filter(f => f.status === 'filled').length
  const todo = report.filter(needsAnswer)
  view.innerHTML = `
    <p><strong>Filled ${filled} field${filled === 1 ? '' : 's'}.</strong> ${todo.length ? `${todo.length} still need an answer.` : 'Everything matched.'}</p>
    ${todo.length ? '<button id="toResponses">Answer remaining fields with AI</button>' : ''}
    <p class="muted small">Green outline = filled, orange = please check. Click a row to jump to the field. On multi-step forms, run Autofill again on each step.</p>
    <ul class="field-list">${report.map((f, i) => fieldRow(f, i, f.status, f.status === 'filled' ? f.note || f.value : f.note)).join('')}</ul>`
  bindRows(report)
  if (todo.length) $('#toResponses').onclick = () => busy('Writing answers...', showResponses)
}

// --- AI answers for open-ended and unmatched fields ---

async function showResponses() {
  const report = await autofill()
  const fields = report.filter(needsAnswer)
  if (!fields.length) return (view.innerHTML = '<p>No unanswered fields found. Everything that could be filled is filled.</p>')
  const results = await answerFields(await getSettings(), await getProfile(), await ensureJob(), fields)
  answers = fields.map(field => ({ field, ...(results.find(r => r.id === field.id) || { answer: '', missing: 'No answer returned' }) }))
  renderAnswers()
}

function renderAnswers() {
  const missingCount = answers.filter(a => !a.answer).length
  view.innerHTML = `
    <p>Review and edit each answer, then insert it. ${missingCount ? `<strong>${missingCount}</strong> need information from you.` : ''}</p>
    <label class="small">Extra instructions for regenerating (optional)<input id="hint" placeholder="e.g. shorter, mention my Python work"></label>
    <button id="insertAll">Insert all answers</button>
    ${answers.map((a, i) => `
      <div class="answer card ${a.answer ? '' : 'needs-input'}" data-index="${i}">
        <div class="answer-label">${esc(a.field.label)}${a.field.required ? ' <span class="req">*</span>' : ''}</div>
        ${a.field.options?.length ? `<div class="muted small">Options: ${esc(a.field.options.join(' · '))}</div>` : ''}
        ${a.missing ? `<div class="missing">${esc(a.missing)}</div>` : ''}
        <textarea rows="${a.field.kind === 'textarea' ? 6 : 2}" placeholder="Type your answer">${esc(a.answer)}</textarea>
        <div class="row">
          <button class="small" data-insert>Insert</button>
          <button class="small secondary" data-regen>Regenerate</button>
          <span class="muted small" data-result></span>
        </div>
      </div>`).join('')}
    <p class="muted small">Tip: add facts you type here to "Other information" in your profile so the AI can reuse them.</p>`

  view.querySelectorAll('.answer').forEach(card => {
    const a = answers[card.dataset.index]
    const box = card.querySelector('textarea')
    const result = card.querySelector('[data-result]')
    box.oninput = () => { a.answer = box.value }
    card.querySelector('[data-insert]').onclick = async () => {
      const res = await setField(a.field, box.value)
      result.textContent = res.ok ? (res.note || 'Inserted ✓') : res.note
    }
    card.querySelector('[data-regen]').onclick = () => busy('Regenerating...', async () => {
      const [r] = await answerFields(await getSettings(), await getProfile(), await ensureJob(), [a.field], $('#hint').value)
      Object.assign(a, { answer: r?.answer || '', missing: r?.missing || '' })
      renderAnswers()
    })
  })
  $('#insertAll').onclick = () => busy('Inserting answers...', async () => {
    let count = 0
    for (const a of answers.filter(a => a.answer.trim())) if ((await setField(a.field, a.answer)).ok) count++
    setStatus(`Inserted ${count} answer${count === 1 ? '' : 's'}. Fields without an answer were left empty.`, 'success')
  })
}

// --- cover letter ---

let coverLetter = ''

function bytesToBase64(text) {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  bytes.forEach(b => { binary += String.fromCharCode(b) })
  return btoa(binary)
}

async function findCoverLetterField() {
  const fields = await collect('scan')
  return fields.find(f => /cover.?letter/i.test(f.label) && ['textarea', 'text', 'file'].includes(f.kind))
}

async function generateCoverLetter() {
  const instructions = $('#coverHint')?.value || ''
  coverLetter = await writeCoverLetter(await getSettings(), await getProfile(), await ensureJob(), instructions)
  await showCoverLetter(instructions)
}

async function showCoverLetter(instructions = '') {
  const target = await findCoverLetterField().catch(() => null)
  view.innerHTML = `
    <label class="small">Instructions (optional)<input id="coverHint" value="${esc(instructions)}" placeholder="e.g. more concise, emphasize leadership"></label>
    <textarea id="coverText" rows="16" placeholder="Click Generate to write a cover letter for this job">${esc(coverLetter)}</textarea>
    <div class="row">
      <button id="genCover">${coverLetter ? 'Regenerate' : 'Generate'}</button>
      <button id="copyCover" class="secondary">Copy</button>
      <button id="insertCover" class="secondary" ${target ? '' : 'disabled'}>${target?.kind === 'file' ? 'Attach as .txt' : 'Insert into form'}</button>
    </div>
    <p class="muted small">${target ? `Cover letter field found: "${esc(target.label)}"` : 'No cover letter field found on this page. Use Copy to paste it where needed.'}</p>`

  $('#coverText').oninput = e => { coverLetter = e.target.value }
  $('#genCover').onclick = () => busy('Writing your cover letter...', generateCoverLetter)
  $('#copyCover').onclick = async () => {
    await navigator.clipboard.writeText(coverLetter)
    setStatus('Copied to clipboard.', 'success')
  }
  if (target) $('#insertCover').onclick = () => busy('Inserting...', async () => {
    const value = target.kind === 'file' ? { name: 'Cover_Letter.txt', type: 'text/plain', data: bytesToBase64(coverLetter) } : coverLetter
    const res = await setField(target, value)
    setStatus(res.ok ? 'Cover letter inserted.' : res.note, res.ok ? 'success' : 'error')
  })
}

// --- review ---

async function showReview() {
  const fields = await collect('scan')
  if (!fields.length) return (view.innerHTML = '<p class="muted">No form fields found on this page.</p>')
  const emptyRequired = fields.filter(f => f.required && !f.value).length
  view.innerHTML = `
    <p>${emptyRequired ? `<strong>${emptyRequired} required field${emptyRequired === 1 ? ' is' : 's are'} still empty.</strong>` : 'All required fields have a value.'} Click a row to jump to it.</p>
    <ul class="field-list">${fields.map((f, i) => fieldRow(f, i, f.value ? 'filled' : f.required ? 'unmatched' : 'skipped', f.value || (f.required ? 'Empty (required)' : 'Empty'))).join('')}</ul>`
  bindRows(fields)
}

// --- wiring ---

const ACTIONS = {
  autofill: ['Filling the form from your profile...', showAutofill],
  responses: ['Reading the job and writing answers...', showResponses],
  cover: ['Reading the job and writing your cover letter...', () => (coverLetter ? showCoverLetter() : generateCoverLetter())],
  review: ['Checking fields...', showReview],
}

document.querySelectorAll('[data-action]').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('[data-action]').forEach(b => b.classList.toggle('active', b === btn))
    const [text, task] = ACTIONS[btn.dataset.action]
    busy(text, task)
  }
})

$('#profileBtn').onclick = () => chrome.runtime.openOptionsPage()
$('#readJobBtn').onclick = () => busy('Reading the job posting...', readJob)
$('#pasteJobBtn').onclick = () => { $('#pasteBox').hidden = !$('#pasteBox').hidden }
$('#usePasteBtn').onclick = async () => {
  const text = $('#pasteText').value.trim()
  if (!text) return
  job = { found: true, title: '', company: '', location: '', summary: text, responsibilities: [], qualifications: [] }
  await chrome.storage.session.set({ job })
  $('#pasteBox').hidden = true
  showJob()
}
$('#clearBtn').onclick = () => runInPage('clearHighlights').catch(() => {})

chrome.storage.session.get('job').then(data => { job = data.job || null; showJob() })
