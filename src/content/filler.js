// writes values into form fields in a way that React/Vue/Angular forms also notice

import { cleanText } from './fields.js'

function norm(text) {
  return cleanText(text).toLowerCase().replace(/[^a-z0-9+ ]/g, '')
}

// index of the option that best matches the value, or -1
export function bestOption(options, value) {
  const v = norm(value)
  if (!v) return -1
  const opts = options.map(norm)
  let i = opts.indexOf(v)
  if (i >= 0) return i
  const yes = /^(yes|y|true)$/.test(v)
  const no = /^(no|n|false)$/.test(v)
  if (yes || no) {
    i = opts.findIndex(o => (yes ? /^yes\b/ : /^no\b/).test(o))
    if (i >= 0) return i
  }
  i = opts.findIndex(o => o.startsWith(v) || v.startsWith(o))
  if (i >= 0) return i
  return opts.findIndex(o => o.includes(v) || (o.length > 2 && v.includes(o)))
}

function setNativeValue(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  for (const type of ['input', 'change', 'blur']) el.dispatchEvent(new Event(type, { bubbles: true }))
}

function setFile(input, file) {
  const bytes = Uint8Array.from(atob(file.data), c => c.charCodeAt(0))
  const transfer = new DataTransfer()
  transfer.items.add(new File([bytes], file.name, { type: file.type }))
  input.files = transfer.files
  for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }))
}

function optionText(input) {
  return cleanText(input.labels?.[0]?.innerText || input.getAttribute('aria-label') || input.parentElement?.innerText || input.value)
}

// returns { ok, note } where note explains why something could not be filled
export function fillEntry(entry, value) {
  const { kind, el, inputs } = entry
  if (value == null || value === '') return { ok: false, note: 'No value' }

  if (kind === 'file') {
    if (typeof value !== 'object') return { ok: false, note: 'Needs a file' }
    setFile(el, value)
    return { ok: true }
  }
  if (typeof value !== 'string') value = String(value)

  if (kind === 'select') {
    const i = bestOption(entry.optionEls.map(o => o.text), value)
    if (i < 0) return { ok: false, note: `No option matches "${value}"` }
    setNativeValue(el, entry.optionEls[i].value)
    return { ok: true }
  }
  if (kind === 'radio') {
    const i = bestOption(inputs.map(optionText), value)
    if (i < 0) return { ok: false, note: `No option matches "${value}"` }
    if (!inputs[i].checked) inputs[i].click()
    return { ok: true }
  }
  if (kind === 'checkbox') {
    if (inputs.length === 1) {
      const want = /^(yes|y|true|checked|agree)/i.test(value.trim())
      if (inputs[0].checked !== want) inputs[0].click()
      return { ok: true }
    }
    const wanted = value.split(',').map(v => v.trim()).filter(Boolean)
    const labels = inputs.map(optionText)
    const picks = wanted.map(v => bestOption(labels, v)).filter(i => i >= 0)
    if (!picks.length) return { ok: false, note: `No option matches "${value}"` }
    inputs.forEach((input, i) => { if (input.checked !== picks.includes(i)) input.click() })
    return { ok: true }
  }
  el.focus()
  setNativeValue(el, value)
  // custom dropdowns (comboboxes) usually need the user to pick from their list
  return kind === 'combobox' ? { ok: true, note: 'Typed into a custom dropdown, please confirm the choice' } : { ok: true }
}

// --- page highlights ---

function ensureStyle() {
  if (document.getElementById('jaf-style')) return
  const style = document.createElement('style')
  style.id = 'jaf-style'
  style.textContent = `
    [data-jaf-state="filled"] { outline: 2px solid #1d5f8a !important; outline-offset: 2px; }
    [data-jaf-state="review"] { outline: 2px dashed #a1281f !important; outline-offset: 2px; }`
  document.head.appendChild(style)
}

export function highlight(entry, state) {
  ensureStyle()
  if (state) entry.container.dataset.jafState = state
  else delete entry.container.dataset.jafState
}

export function clearHighlights() {
  document.querySelectorAll('[data-jaf-state]').forEach(el => delete el.dataset.jafState)
}
