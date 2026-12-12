import { getProfile, getSettings, profileCompleteness } from '../lib/storage.js'
import { runInPage, collect } from '../lib/page.js'
import { extractJob, writeCoverLetter, answerFields, PROVIDER_NAMES } from '../lib/ai.js'

const $ = sel => document.querySelector(sel)
const view = $('#view')
const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

let tab = 'autofill'
let job = null // the job being applied to; kept until the user reads a new one
let report = [] // last autofill result
let answers = [] // [{ field, answer, missing }]
let coverLetter = ''

// --- status line and busy state ---

function setStatus(text, type = '') {
  $('#status').hidden = !text
  $('#status').className = `status ${type}`
  $('#status').textContent = text
}

async function busy(text, task) {
  // only re-enable the buttons we disable here, so intentionally disabled ones stay that way
  const buttons = [...document.querySelectorAll('button:not(:disabled)')]
  buttons.forEach(b => { b.disabled = true })
  setStatus(text, 'muted')
  try {
    await task()
    if ($('#status').classList.contains('muted')) setStatus('')
  } catch (err) {
    console.error(err)
    setStatus(err.message || String(err), 'error')
  } finally {
    buttons.forEach(b => { b.disabled = false })
  }
}

// --- header: which AI is used and how complete the profile is ---

async function refreshHeader() {
  const s = await getSettings()
  const backup = s.provider === 'openai' ? 'anthropic' : 'openai'
  const hasKey = p => Boolean(p === 'anthropic' ? s.anthropicKey : s.openaiKey)
  let ai = 'No AI key yet, add one in your profile.'
  if (hasKey(s.provider)) ai = `Using ${PROVIDER_NAMES[s.provider]}${s.useBackup && hasKey(backup) ? `, with ${PROVIDER_NAMES[backup]} as backup` : ''}.`
  else if (s.useBackup && hasKey(backup)) ai = `Using ${PROVIDER_NAMES[backup]}.`
  const pct = profileCompleteness(await getProfile())
  $('#setupLine').textContent = `${ai} Profile ${pct}% filled.`
}

// --- job posting ---

function showJob() {
  if (!job) {
    $('#jobTitle').textContent = 'No job picked yet'
    $('#jobMeta').textContent = 'Read it from the job page, or paste the description.'
    return
  }
  $('#jobTitle').textContent = job.title || 'Pasted job description'
  $('#jobMeta').textContent = [job.company, job.location].filter(Boolean).join(', ') || 'From your pasted text'
}

async function readJob() {
  const results = await runInPage('pageText')
  const pages = results.map(r => r.result).filter(p => p && p.text.trim()).sort((a, b) => b.isTop - a.isTop)
  const found = await extractJob(await getSettings(), pages)
  if (!found.found) throw new Error('I could not find a job posting on this page. Open the job description, or paste it instead.')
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
  return res?.result || { ok: false, note: 'Could not reach the field.' }
}

const STATES = {
  filled: ['filled', ''], prefilled: ['already set', ''], skipped: ['skipped', ''],
  'no-data': ['not in profile', 'todo'], failed: ['check', 'todo'], unmatched: ['needs answer', 'todo'], coverLetter: ['cover letter', 'todo'],
}

// a ruled list of fields; clicking a row scrolls the page to that field
function rowList(fields, stateOf, valueOf) {
  const html = fields.map((f, i) => {
    const [word, tone] = STATES[stateOf(f)] || [stateOf(f), '']
    return `<li data-index="${i}" title="Show this field on the page">
      <span class="row-label">${esc(f.label || 'Field without a label')}${f.required ? ' <span class="req" aria-label="required">*</span>' : ''}</span>
      <span class="row-value">${esc(valueOf(f) || '')}</span>
      <span class="row-state ${tone}">${word}</span></li>`
  }).join('')
  return `<ul class="rows">${html}</ul>`
}

function bindRows(fields) {
  view.querySelectorAll('.rows li').forEach(row => {
    row.onclick = () => runInPage('focus', fields[row.dataset.index].id, fields[row.dataset.index].frameId).catch(() => {})
  })
}

// --- autofill ---

async function autofill() {
  const profile = await getProfile()
  if (!profile.firstName && !profile.email) throw new Error('Your profile is empty. Open Profile and fill it in first.')
  report = await collect('autofill', profile)
}

function needsAnswer(f) {
  return ['unmatched', 'no-data', 'failed'].includes(f.status) && f.kind !== 'file'
}

function renderAutofill() {
  let html = `
    <p class="intro">Fills the fields it recognizes from your profile. Fields that already have a value are left alone. On a form with several steps, run it again on each step.</p>
    <div class="actions"><button id="fillBtn" class="btn primary">Fill this page</button></div>`
  if (report.length) {
    const filled = report.filter(f => f.status === 'filled').length
    const todo = report.filter(needsAnswer).length
    html += `<p>Filled ${plural(filled, 'field')}. ${todo ? `${plural(todo, 'field')} still ${todo === 1 ? 'needs' : 'need'} an answer, use the Answers tab for those.` : 'Nothing is left to answer.'}</p>
      <p class="intro">On the page, a solid blue outline means filled and a dashed red one means please check it.</p>
      ${rowList(report, f => f.status, f => (f.status === 'filled' ? f.note || f.value : f.note))}`
  }
  view.innerHTML = html
  $('#fillBtn').onclick = () => busy('Filling the form...', async () => { await autofill(); renderAutofill() })
  if (report.length) bindRows(report)
}

// --- answers for open-ended and unmatched fields ---

async function writeAnswers() {
  await autofill()
  const fields = report.filter(needsAnswer)
  if (!fields.length) { answers = []; return }
  const results = await answerFields(await getSettings(), await getProfile(), await ensureJob(), fields)
  answers = fields.map(field => ({ field, ...(results.find(r => r.id === field.id) || { answer: '', missing: 'No answer came back for this one.' }) }))
}

function renderAnswers() {
  let html = `
    <p class="intro">Writes answers for the fields Autofill could not fill, using your profile and this job. When something is not in your profile, it asks you instead of guessing.</p>
    <div class="actions"><button id="writeBtn" class="${answers.length ? 'btn secondary' : 'btn primary'}">${answers.length ? 'Write them again' : 'Write answers'}</button></div>`
  if (answers.length) {
    const missing = answers.filter(a => !a.answer).length
    html += `
      <p>${plural(answers.length - missing, 'answer')} ready.${missing ? ` ${missing} ${missing === 1 ? 'needs' : 'need'} your input.` : ''} Read each one before you insert it.</p>
      <div class="actions"><button id="insertAll" class="btn primary">Insert all answers</button></div>
      <label class="field-gap">Notes for rewriting <span class="help">Optional, for example "shorter" or "mention my Python work".</span>
        <input id="hint"></label>
      ${answers.map((a, i) => `
        <section class="answer" data-index="${i}">
          <h3>${esc(a.field.label)}${a.field.required ? ' <span class="req" aria-label="required">*</span>' : ''}</h3>
          ${a.field.options?.length ? `<p class="options">Choices: ${esc(a.field.options.join(', '))}</p>` : ''}
          ${a.missing ? `<p class="needs">${esc(a.missing)}</p>` : ''}
          <textarea rows="${a.field.kind === 'textarea' ? 6 : 2}" aria-label="Answer" placeholder="Type your answer">${esc(a.answer)}</textarea>
          <div class="row">
            <button class="btn secondary small" data-insert>Insert</button>
            <button class="link muted" data-regen>Rewrite</button>
            <span class="small" data-result></span>
          </div>
        </section>`).join('')}
      <p class="intro spaced">If you type a fact here that comes up often, add it to "Other information" in your profile so it gets reused.</p>`
  } else if (report.length && !report.some(needsAnswer)) {
    html += '<p class="intro">Every field that could be filled is filled. Use Review to check the form.</p>'
  }
  view.innerHTML = html

  $('#writeBtn').onclick = () => busy('Writing answers. This can take up to a minute...', async () => { await writeAnswers(); renderAnswers() })
  if (!answers.length) return
  view.querySelectorAll('.answer').forEach(section => {
    const a = answers[section.dataset.index]
    const box = section.querySelector('textarea')
    const result = section.querySelector('[data-result]')
    box.oninput = () => { a.answer = box.value }
    section.querySelector('[data-insert]').onclick = async () => {
      const res = await setField(a.field, box.value)
      result.textContent = res.ok ? res.note || 'Inserted.' : res.note
      result.className = `small ${res.ok && !res.note ? 'ok' : 'error'}`
    }
    section.querySelector('[data-regen]').onclick = () => busy('Rewriting...', async () => {
      const [r] = await answerFields(await getSettings(), await getProfile(), await ensureJob(), [a.field], $('#hint').value)
      Object.assign(a, { answer: r?.answer || '', missing: r?.missing || '' })
      renderAnswers()
    })
  })
  $('#insertAll').onclick = () => busy('Inserting answers...', async () => {
    let count = 0
    for (const a of answers.filter(a => a.answer.trim())) if ((await setField(a.field, a.answer)).ok) count++
    setStatus(`Inserted ${plural(count, 'answer')}. Fields without an answer were left empty.`, 'ok')
  })
}

// --- cover letter ---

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

const wordCount = text => (text.trim() ? text.trim().split(/\s+/).length : 0)

async function renderCover() {
  if (!coverLetter) {
    view.innerHTML = `
      <p class="intro">Writes a cover letter for this job from your profile and résumé. It only uses facts you gave it, so check that nothing important is missing.</p>
      <label class="field-gap">Notes <span class="help">Optional, for example "keep it short" or "focus on my dashboard work".</span><input id="coverHint"></label>
      <div class="actions"><button id="genCover" class="btn primary">Write cover letter</button></div>`
    $('#genCover').onclick = generateCover
    return
  }
  const target = await findCoverLetterField().catch(() => null)
  view.innerHTML = `
    <div class="letter-head"><label for="coverText">Cover letter</label><span class="meta" id="wordCount">${plural(wordCount(coverLetter), 'word')}</span></div>
    <textarea id="coverText" class="letter" rows="18">${esc(coverLetter)}</textarea>
    <div class="actions spaced">
      <button id="insertCover" class="btn primary" ${target ? '' : 'disabled'}>${target?.kind === 'file' ? 'Attach as a .txt file' : 'Insert into the form'}</button>
      <button id="copyCover" class="btn secondary">Copy</button>
    </div>
    <p class="intro">${target ? `Found the cover letter field "${esc(target.label)}".` : 'There is no cover letter field on this page. Copy the letter and paste it where you need it.'}</p>
    <label class="field-gap">Notes for rewriting <span class="help">Optional, for example "more direct" or "mention the remote setup".</span><input id="coverHint"></label>
    <button id="genCover" class="btn secondary">Write it again</button>`

  $('#coverText').oninput = e => {
    coverLetter = e.target.value
    $('#wordCount').textContent = plural(wordCount(coverLetter), 'word')
  }
  $('#genCover').onclick = generateCover
  $('#copyCover').onclick = async () => {
    await navigator.clipboard.writeText(coverLetter)
    setStatus('Copied the letter.', 'ok')
  }
  if (target) $('#insertCover').onclick = () => busy('Inserting...', async () => {
    const value = target.kind === 'file' ? { name: 'Cover_Letter.txt', type: 'text/plain', data: bytesToBase64(coverLetter) } : coverLetter
    const res = await setField(target, value)
    setStatus(res.ok ? 'Inserted the cover letter.' : res.note, res.ok ? 'ok' : 'error')
  })
}

function generateCover() {
  const notes = $('#coverHint')?.value || ''
  busy('Writing your cover letter. This can take up to a minute...', async () => {
    coverLetter = await writeCoverLetter(await getSettings(), await getProfile(), await ensureJob(), notes)
    await renderCover()
  })
}

// --- review ---

async function renderReview() {
  const fields = await collect('scan')
  if (!fields.length) {
    view.innerHTML = '<p class="intro">There are no form fields on this page. Open the application form and try again.</p>'
    return
  }
  const emptyRequired = fields.filter(f => f.required && !f.value).length
  view.innerHTML = `
    <p>${emptyRequired ? `${plural(emptyRequired, 'required field')} ${emptyRequired === 1 ? 'is' : 'are'} still empty.` : 'Every required field has a value. Read it through once more, then submit.'}</p>
    <div class="actions"><button id="recheck" class="btn secondary small">Check again</button></div>
    ${rowList(fields, f => (f.value ? 'filled' : f.required ? 'unmatched' : 'skipped'), f => f.value || (f.required ? 'Empty, required' : 'Empty'))}`
  $('#recheck').onclick = () => busy('Checking the form...', renderReview)
  bindRows(fields)
}

// --- tabs ---

const RENDER = { autofill: renderAutofill, answers: renderAnswers, cover: renderCover, review: renderReview }

function showTab(name) {
  tab = name
  document.querySelectorAll('[data-tab]').forEach(b => (b.dataset.tab === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')))
  setStatus('')
  if (name === 'review') busy('Checking the form...', renderReview)
  else RENDER[name]()
}

document.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => showTab(b.dataset.tab) })

$('#profileBtn').onclick = () => chrome.runtime.openOptionsPage()
$('#readJobBtn').onclick = () => busy('Reading the job posting...', readJob)
$('#pasteJobBtn').onclick = () => { $('#pasteBox').hidden = !$('#pasteBox').hidden }
$('#cancelPasteBtn').onclick = () => { $('#pasteBox').hidden = true }
$('#usePasteBtn').onclick = async () => {
  const text = $('#pasteText').value.trim()
  if (!text) return
  job = { found: true, title: '', company: '', location: '', summary: text, responsibilities: [], qualifications: [] }
  await chrome.storage.session.set({ job })
  $('#pasteBox').hidden = true
  showJob()
}
$('#clearBtn').onclick = () => runInPage('clearHighlights').catch(() => {})

// keep the header in sync when the profile page saves changes
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local') refreshHeader() })
chrome.storage.session.get('job').then(data => { job = data.job || null; showJob() })
refreshHeader()
showTab('autofill')
