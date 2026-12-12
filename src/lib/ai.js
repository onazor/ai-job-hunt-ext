// all AI calls live here: job extraction, cover letters, application answers, résumé import
// supports Claude (Anthropic) and OpenAI; the preferred provider runs first and the other one can act as a backup

import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import { DEFAULTS } from './storage.js'

const MAX_PAGE_CHARS = 60000
export const PROVIDER_NAMES = { anthropic: 'Claude', openai: 'OpenAI' }

const GROUNDING_RULES = `Facts: use only what is in the candidate profile. Never invent employers, job titles, dates, degrees, certifications, skills, tools, numbers, or achievements. If something is not in the profile, do not claim it.

Style: write the way the candidate would write it themselves, in the first person. It must not sound machine-written.
- Use simple, familiar words and normal sentences with a subject and a verb. Mix short and longer sentences. Never write a string of short fragments like "Fast learner. Team player. Results-driven."
- Be specific. Name the actual tools, projects, numbers and results from the profile. One concrete detail is worth more than any adjective.
- Never use em dashes. Use a comma, a period, or "and" instead.
- Do not use these words or phrases: excited, thrilled, passionate, eager, delve, leverage, utilize, seamless, elevate, crafted, robust, dynamic, fast-paced, cutting-edge, innovative, synergy, spearheaded, honed, journey, landscape, testament, quiet, real, "proven track record", "unique blend", "I am confident that", "I believe I would be a great fit", "I am writing to apply".
- Do not repeat the job posting back, and do not list every skill. Pick the few that matter for this job.
- Mention the company only with a specific reason taken from the job posting. No generic praise.
- No bullet points, headings, bold text, emoji, or exclamation marks.`

// a last safety net: models sometimes still use em dashes, which the user does not want
function plainText(text) {
  return text.replace(/\s*—\s*/g, ', ').replace(/ -- /g, ', ')
}

const str = { type: 'string' }
const obj = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })

const JOB_SCHEMA = obj({
  found: { type: 'boolean' }, title: str, company: str, location: str, summary: str,
  responsibilities: { type: 'array', items: str }, qualifications: { type: 'array', items: str },
})

const ANSWERS_SCHEMA = obj({ answers: { type: 'array', items: obj({ id: str, answer: str, missing: str }) } })

const PROFILE_SCHEMA = obj({
  firstName: str, lastName: str, email: str, phone: str, city: str, state: str, country: str,
  linkedin: str, github: str, portfolio: str, currentTitle: str, yearsExperience: str, skills: str, summary: str,
  education: { type: 'array', items: obj({ school: str, degree: str, field: str, startDate: str, endDate: str }) },
  experience: { type: 'array', items: obj({ company: str, title: str, location: str, startDate: str, endDate: str, description: str }) },
})

// only the parts of the profile the AI needs: no email, phone, street address, or salary
export function aiProfile(p) {
  return {
    name: [p.firstName, p.lastName].filter(Boolean).join(' '),
    location: [p.city, p.state, p.country].filter(Boolean).join(', '),
    currentTitle: p.currentTitle, yearsExperience: p.yearsExperience, summary: p.summary, skills: p.skills,
    experience: p.experience, education: p.education,
    links: { linkedin: p.linkedin, github: p.github, portfolio: p.portfolio },
    workAuthorization: p.workAuthorization, requiresSponsorship: p.sponsorship, willingToRelocate: p.relocate,
    workPreference: p.workPreference, availability: p.availability,
    additionalInfo: p.extraInfo, resumeText: p.resumeText,
  }
}

// an error the user must fix (or a refusal) should not silently switch providers
class FinalError extends Error {}

// --- Claude ---

async function callClaude(settings, { system, prompt, pdf, schema, effort }) {
  const client = new Anthropic({ apiKey: settings.anthropicKey, dangerouslyAllowBrowser: true, maxRetries: 1 })
  const model = settings.anthropicModel || DEFAULTS.anthropicModel
  const content = pdf
    ? [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.data } }, { type: 'text', text: prompt }]
    : prompt
  const request = {
    model, max_tokens: 16000, system,
    messages: [{ role: 'user', content }],
    output_config: schema ? { effort, format: { type: 'json_schema', schema } } : { effort },
  }
  // if a safety check declines the request, let the API retry it on a fallback model (not offered for Haiku)
  if (!model.startsWith('claude-haiku')) Object.assign(request, { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })

  let response
  try {
    response = await client.beta.messages.create(request)
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new Error('Claude API key was rejected.')
    if (err instanceof Anthropic.RateLimitError) throw new Error('Claude rate limit reached.')
    if (err instanceof Anthropic.APIConnectionError) throw new Error('Could not reach Claude.')
    if (err instanceof Anthropic.APIError) throw new Error(`Claude request failed (${err.status}): ${err.message}`)
    throw err
  }
  if (response.stop_reason === 'refusal') throw new FinalError('The AI declined this request. Try rewording your instructions.')
  if (response.stop_reason === 'max_tokens') throw new Error('Claude response was cut off.')
  return response.content.filter(b => b.type === 'text').map(b => b.text).join('').trim()
}

// --- OpenAI (Responses API) ---

async function callOpenAI(settings, { system, prompt, pdf, schema }) {
  const client = new OpenAI({ apiKey: settings.openaiKey, dangerouslyAllowBrowser: true, maxRetries: 1 })
  const content = [{ type: 'input_text', text: prompt }]
  if (pdf) content.unshift({ type: 'input_file', filename: pdf.name, file_data: `data:application/pdf;base64,${pdf.data}` })
  const request = {
    model: settings.openaiModel || DEFAULTS.openaiModel,
    instructions: system,
    input: [{ role: 'user', content }],
  }
  if (schema) request.text = { format: { type: 'json_schema', name: 'result', schema, strict: true } }

  let response
  try {
    response = await client.responses.create(request)
  } catch (err) {
    if (err instanceof OpenAI.AuthenticationError) throw new Error('OpenAI API key was rejected.')
    if (err instanceof OpenAI.RateLimitError) throw new Error('OpenAI rate limit or quota reached.')
    if (err instanceof OpenAI.APIConnectionError) throw new Error('Could not reach OpenAI.')
    if (err instanceof OpenAI.APIError) throw new Error(`OpenAI request failed (${err.status}): ${err.message}`)
    throw err
  }
  if (response.status === 'incomplete') throw new Error(`OpenAI response was cut off (${response.incomplete_details?.reason || 'unknown reason'}).`)
  const refused = response.output?.some(item => item.content?.some(c => c.type === 'refusal'))
  if (refused) throw new FinalError('The AI declined this request. Try rewording your instructions.')
  return (response.output_text || '').trim()
}

const CALLERS = { anthropic: callClaude, openai: callOpenAI }
const keyOf = (settings, provider) => (provider === 'anthropic' ? settings.anthropicKey : settings.openaiKey)

// the order to try providers in: preferred first, then the backup if allowed and it has a key
function providerOrder(settings) {
  const other = settings.provider === 'openai' ? 'anthropic' : 'openai'
  const order = [settings.provider || 'anthropic']
  if (settings.useBackup) order.push(other)
  return order.filter(p => keyOf(settings, p))
}

async function ask(settings, { schema, effort = 'medium', ...rest }) {
  const order = providerOrder(settings)
  if (!order.length) throw new Error('There is no AI key yet. Open Profile and add a Claude or OpenAI key under AI settings.')
  const errors = []
  for (const provider of order) {
    try {
      const text = await CALLERS[provider](settings, { schema, effort, ...rest })
      return schema ? JSON.parse(text) : text
    } catch (err) {
      if (err instanceof FinalError) throw err
      errors.push(err.message)
      console.warn(`${PROVIDER_NAMES[provider]} failed:`, err)
    }
  }
  throw new Error(errors.join(' Backup also failed: '))
}

// sends a tiny request to one provider so the user can check their key and model
export async function testProvider(settings, provider) {
  if (!keyOf(settings, provider)) throw new Error(`Add a ${PROVIDER_NAMES[provider]} API key first.`)
  const reply = await CALLERS[provider](settings, { system: 'Reply with the single word OK.', prompt: 'Connection test', effort: 'low' })
  return reply
}

export async function extractJob(settings, pages) {
  const pageText = pages.map(p => `URL: ${p.url}\nTitle: ${p.title}\n\n${p.text}`).join('\n\n---\n\n').slice(0, MAX_PAGE_CHARS)
  return ask(settings, {
    effort: 'low',
    system: 'You extract job posting details from raw web page text. Copy facts from the page; do not guess. Use empty strings or empty arrays for anything not on the page. Set found=false if the page has no job posting.',
    prompt: `Extract the job posting from this page.\n\n<page>\n${pageText}\n</page>`,
    schema: JOB_SCHEMA,
  })
}

export async function writeCoverLetter(settings, profile, job, instructions = '') {
  return ask(settings, {
    system: `You write tailored cover letters for job applications. ${GROUNDING_RULES}`,
    prompt: `Write a cover letter for this job.

<job>\n${JSON.stringify(job, null, 1)}\n</job>

<candidate_profile>\n${JSON.stringify(aiProfile(profile), null, 1)}\n</candidate_profile>

Requirements:
- 200 to 300 words in 3 short paragraphs, plain text (no address block, no date line).
- Start with "Dear Hiring Manager," unless the posting names the hiring manager.
- First paragraph: say which role this is for and the one thing in the candidate's background that fits it best. Do not open with a statement about being excited or writing to apply.
- Middle paragraph: connect 2 or 3 specific things the candidate has done to the job's main requirements, with the tools and results from the profile.
- Last paragraph: one or two plain sentences about why this role, then a simple close. No "I look forward to the opportunity to discuss how I can contribute".
- If the candidate lacks a required qualification, do not claim it and do not apologize for it. Write about related experience instead.
- End with "Sincerely," and the candidate's name on the next line.
- Output only the letter.${instructions ? `\n\nNotes from the candidate: ${instructions}` : ''}`,
  }).then(plainText)
}

// fields: [{ id, label, kind, options, required }]; returns [{ id, answer, missing }]
export async function answerFields(settings, profile, job, fields, instructions = '') {
  const questions = fields.map(f => ({ id: f.id, question: f.label, type: f.kind, options: f.options?.length ? f.options : undefined, required: f.required }))
  const result = await ask(settings, {
    system: `You fill in job application questions for a candidate. ${GROUNDING_RULES}`,
    prompt: `Answer these application form fields.

<job>\n${JSON.stringify(job || {}, null, 1)}\n</job>

<candidate_profile>\n${JSON.stringify(aiProfile(profile), null, 1)}\n</candidate_profile>

<fields>\n${JSON.stringify(questions, null, 1)}\n</fields>

Rules:
- Return one entry per field id.
- If a field has options, "answer" must be copied exactly from its options (for multi-choice checkboxes, a comma-separated list of options).
- For open-ended questions (why this role, why hire you, relevant experience, fit), write 60 to 150 words that answer the question directly in the first sentence, then back it up with one or two specific things from the profile.
- For short factual fields, give the short value only.
- If the profile does not contain what is needed, set "answer" to "" and use "missing" to ask the candidate a short, specific question. Never guess facts such as dates, numbers, legal status, or personal details.
- Leave "answer" empty and explain in "missing" for: demographic or voluntary self-identification questions (gender, race, veteran, disability) unless the profile states a preference, and for consent, signature, or legal acknowledgment checkboxes (the candidate must decide these).
- Write "missing" as a short, plain question to the candidate, for example "What year did you finish your degree?". Otherwise set "missing" to "".${instructions ? `\n\nNotes from the candidate: ${instructions}` : ''}`,
    schema: ANSWERS_SCHEMA,
  })
  return result.answers.map(a => ({ ...a, answer: plainText(a.answer) }))
}

// resumeFile is { name, type, data } (base64); PDFs are read directly, otherwise resumeText is used
export async function importResume(settings, resumeFile, resumeText) {
  const isPdf = resumeFile?.type === 'application/pdf'
  return ask(settings, {
    effort: 'low',
    system: 'You extract structured profile data from résumés. Copy information exactly; never invent anything. Use "" or [] when something is missing. List experience newest first. "skills" is a comma-separated list. "summary" is 2 or 3 plain sentences in the first person, built only from the résumé, saying what the person does and with which tools. No adjectives like passionate or results-driven, and no em dashes.',
    pdf: isPdf ? resumeFile : null,
    prompt: isPdf ? 'Extract the profile from this résumé.' : `Extract the profile from this résumé.\n\n<resume>\n${resumeText}\n</resume>`,
    schema: PROFILE_SCHEMA,
  })
}
