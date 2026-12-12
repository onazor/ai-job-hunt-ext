// injected into every frame of the page on demand; the side panel calls window.__jobFill[action](arg)

import { scanFields, registry, currentValue } from './fields.js'
import { matchField, profileValue } from './matcher.js'
import { fillEntry, highlight, clearHighlights } from './filler.js'

function autofill(profile) {
  const report = []
  for (const field of scanFields()) {
    const entry = registry[field.id]
    const key = matchField(field)
    const item = { ...field, key, status: 'unmatched', note: '' }

    if (key === 'skip') item.status = 'skipped'
    else if (key === 'coverLetter') item.status = 'coverLetter'
    else if (field.value) item.status = 'prefilled' // never overwrite what is already there
    else if (key) {
      const value = profileValue(key, profile, field.kind)
      if (!value) {
        item.status = 'no-data'
        item.note = 'Not in your profile'
      } else {
        const result = fillEntry(entry, value)
        item.status = result.ok ? 'filled' : 'failed'
        item.note = result.note || ''
        item.value = currentValue(entry)
      }
    }

    const needsReview = ['unmatched', 'no-data', 'failed', 'coverLetter'].includes(item.status) || item.note
    if (item.status === 'filled' && !item.note) highlight(entry, 'filled')
    else if (needsReview && (field.required || item.status !== 'unmatched')) highlight(entry, 'review')
    report.push(item)
  }
  return report
}

function setValue({ id, value }) {
  const entry = registry[id]
  if (!entry || !entry.container.isConnected) return { ok: false, note: 'Field is gone. Run Autofill again to rescan the page.' }
  const result = fillEntry(entry, value)
  highlight(entry, result.ok && !result.note ? 'filled' : 'review')
  return { ...result, value: currentValue(entry) }
}

function focus(id) {
  const entry = registry[id]
  if (!entry) return false
  entry.container.scrollIntoView({ behavior: 'smooth', block: 'center' })
  ;(entry.el || entry.inputs[0]).focus({ preventScroll: true })
  return true
}

function pageText() {
  return { isTop: window === window.top, url: location.href, title: document.title, text: document.body?.innerText || '' }
}

if (!window.__jobFill) {
  window.__jobFill = { scan: scanFields, autofill, setValue, focus, pageText, clearHighlights }
}
