// runs content-script actions in the active tab (all frames, so embedded application iframes work too)

export async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  return tab
}

// returns [{ frameId, result }] with one entry per frame
export async function runInPage(action, arg = null, frameId = null) {
  const tab = await activeTab()
  if (!tab?.id || !/^https?:/.test(tab.url || '')) throw new Error('Open a job application web page first.')
  const target = frameId == null ? { tabId: tab.id, allFrames: true } : { tabId: tab.id, frameIds: [frameId] }
  await chrome.scripting.executeScript({ target, files: ['dist/content/content.js'] })
  const results = await chrome.scripting.executeScript({ target, func: (a, x) => window.__jobFill?.[a](x), args: [action, arg] })
  return results.map(r => ({ frameId: r.frameId, result: r.result }))
}

// collects fields from every frame and tags each with its frameId
export async function collect(action, arg = null) {
  const results = await runInPage(action, arg)
  return results.flatMap(r => (r.result || []).map(field => ({ ...field, frameId: r.frameId })))
}
