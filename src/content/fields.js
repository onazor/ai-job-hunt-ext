// finds the form fields on the page and describes them in a plain, serializable way

const SKIP_TYPES = ['hidden', 'submit', 'button', 'reset', 'image', 'search', 'password']
const PLACEHOLDER_OPTION = /^(select|choose|please select|--|—|-)/i

// id -> { kind, el, inputs, optionEls, container } so other modules can reach the real elements
export const registry = {}

export function cleanText(text) {
  return (text || '').replace(/\s+/g, ' ').trim()
}

function fieldId(el) {
  if (!el.dataset.jafId) el.dataset.jafId = 'f' + Math.random().toString(36).slice(2, 9)
  return el.dataset.jafId
}

function isVisible(el) {
  if (!el.getClientRects().length) return false
  const style = getComputedStyle(el)
  return style.visibility !== 'hidden' && style.display !== 'none'
}

// first short line of text found by walking up from the element
function nearbyText(el, levels = 4) {
  let node = el.parentElement
  for (let i = 0; node && i < levels; i++, node = node.parentElement) {
    const line = (node.innerText || '').split('\n').map(cleanText).find(Boolean)
    if (line && line.length < 250) return line
  }
  return ''
}

// label text without the text of controls nested inside it (e.g. a <select>'s options)
function labelText(label) {
  const copy = label.cloneNode(true)
  copy.querySelectorAll('select, textarea, input, option, button').forEach(n => n.remove())
  return copy.textContent
}

function labelFor(el) {
  if (el.labels && el.labels.length) return labelText(el.labels[0])
  const ids = el.getAttribute('aria-labelledby')
  if (ids) {
    const text = ids.split(' ').map(id => document.getElementById(id)?.innerText || '').join(' ')
    if (cleanText(text)) return text
  }
  return el.getAttribute('aria-label') || el.placeholder || nearbyText(el) || el.name || el.id || ''
}

function commonAncestor(inputs) {
  let node = inputs[0].parentElement
  while (node && !inputs.every(i => node.contains(i))) node = node.parentElement
  return node || document.body
}

function groupLabel(inputs, container) {
  const fieldset = inputs[0].closest('fieldset')
  if (fieldset?.querySelector('legend')) return fieldset.querySelector('legend').innerText
  const group = inputs[0].closest('[role=radiogroup], [role=group]')
  if (group) {
    const ids = group.getAttribute('aria-labelledby')
    if (ids) return ids.split(' ').map(id => document.getElementById(id)?.innerText || '').join(' ')
    if (group.getAttribute('aria-label')) return group.getAttribute('aria-label')
  }
  // a single checkbox is usually labeled by its own label ("I agree to ...")
  if (inputs.length === 1) return labelFor(inputs[0])
  const line = (container.innerText || '').split('\n').map(cleanText).find(Boolean)
  return line || nearbyText(container)
}

function optionLabel(input) {
  if (input.labels && input.labels.length) return cleanText(labelText(input.labels[0]))
  return cleanText(input.getAttribute('aria-label') || input.parentElement?.innerText || input.value)
}

function isRequired(el, rawLabel) {
  return el.required || el.getAttribute('aria-required') === 'true' || /\*\s*$/.test(cleanText(rawLabel))
}

function describe(el) {
  const id = fieldId(el)
  const tag = el.tagName.toLowerCase()
  const type = (el.type || '').toLowerCase()
  let kind = 'text'
  if (tag === 'select') kind = 'select'
  else if (tag === 'textarea') kind = 'textarea'
  else if (type === 'file') kind = 'file'
  else if (el.getAttribute('role') === 'combobox') kind = 'combobox'

  const rawLabel = labelFor(el)
  const field = { id, kind, inputType: type, label: cleanText(rawLabel).replace(/\s*\*$/, ''), required: isRequired(el, rawLabel), options: [] }
  const entry = { kind, el, container: el }

  if (kind === 'select') {
    entry.optionEls = [...el.options].filter(o => cleanText(o.text) && o.value !== '' && !PLACEHOLDER_OPTION.test(cleanText(o.text)))
    field.options = entry.optionEls.map(o => cleanText(o.text))
  }
  registry[id] = entry
  field.value = currentValue(entry)
  field.autocomplete = el.getAttribute('autocomplete') || ''
  field.attrName = cleanText(`${el.name || ''} ${el.id || ''}`.replace(/[_\-[\]]+/g, ' '))
  return field
}

function describeGroup(inputs) {
  const id = fieldId(inputs[0])
  const container = commonAncestor(inputs)
  const kind = inputs[0].type === 'radio' ? 'radio' : 'checkbox'
  const rawLabel = groupLabel(inputs, container)
  const entry = { kind, inputs, container: inputs.length === 1 ? (inputs[0].labels?.[0] || inputs[0]) : container }
  registry[id] = entry
  return {
    id, kind, inputType: kind,
    label: cleanText(rawLabel).replace(/\s*\*$/, ''),
    required: inputs.some(i => isRequired(i, rawLabel)),
    options: inputs.length === 1 ? [] : inputs.map(optionLabel),
    value: currentValue(entry),
    autocomplete: '', attrName: cleanText((inputs[0].name || '').replace(/[_\-[\]]+/g, ' ')),
  }
}

export function currentValue(entry) {
  const { kind, el, inputs } = entry
  if (kind === 'select') return el.selectedIndex >= 0 && el.value !== '' ? cleanText(el.options[el.selectedIndex].text) : ''
  if (kind === 'file') return el.files?.length ? el.files[0].name : ''
  if (kind === 'radio' || kind === 'checkbox') {
    if (inputs.length === 1) return inputs[0].checked ? 'Yes' : ''
    return inputs.filter(i => i.checked).map(optionLabel).join(', ')
  }
  return cleanText(el.value)
}

export function scanFields() {
  const fields = []
  const groups = {}
  for (const el of document.querySelectorAll('input, select, textarea')) {
    const type = (el.type || '').toLowerCase()
    if (el.tagName === 'INPUT' && SKIP_TYPES.includes(type)) continue
    if (el.disabled) continue
    if (type === 'radio' || type === 'checkbox') {
      // custom-styled radios/checkboxes hide the input itself, so also accept a visible label
      if (!isVisible(el) && !(el.labels?.[0] && isVisible(el.labels[0]))) continue
      const key = type + ':' + (el.name || fieldId(el))
      ;(groups[key] ||= []).push(el)
      continue
    }
    // file inputs are often hidden behind a styled button, so keep them anyway
    if (type !== 'file' && (!isVisible(el) || el.readOnly)) continue
    fields.push(describe(el))
  }
  for (const inputs of Object.values(groups)) fields.push(describeGroup(inputs))

  // keep page order so the panel lists fields top to bottom
  const first = f => registry[f.id].el || registry[f.id].inputs[0]
  return fields.sort((a, b) => (first(a).compareDocumentPosition(first(b)) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
}
