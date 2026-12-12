// all calls to Claude live here: job extraction, cover letters, application answers, résumé import

import Anthropic from '@anthropic-ai/sdk'
import { DEFAULT_MODEL } from './storage.js'

const MAX_PAGE_CHARS = 60000

const GROUNDING_RULES = `Ground every statement in the candidate profile. Never invent employers, job titles, dates, degrees, certifications, skills, tools, metrics, or achievements. If something is not in the profile, do not claim it. Write in a professional, natural first-person voice, without clichés or filler.`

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

async function ask(settings, { system, content, schema, effort = 'medium' }) {
  if (!settings.apiKey) throw new Error('Add your Anthropic API key under Manage Profile → AI settings.')
  const client = new Anthropic({ apiKey: settings.apiKey, dangerouslyAllowBrowser: true })
  const model = settings.model || DEFAULT_MODEL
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
    if (err instanceof Anthropic.AuthenticationError) throw new Error('Your API key was rejected. Check it under Manage Profile → AI settings.')
    if (err instanceof Anthropic.RateLimitError) throw new Error('Rate limit reached. Wait a minute and try again.')
    if (err instanceof Anthropic.APIConnectionError) throw new Error('Could not reach the AI service. Check your internet connection.')
    if (err instanceof Anthropic.APIError) throw new Error(`AI request failed (${err.status}): ${err.message}`)
    throw err
  }
  if (response.stop_reason === 'refusal') throw new Error('The AI declined this request. Try rewording your instructions.')
  if (response.stop_reason === 'max_tokens') throw new Error('The AI response was cut off. Please try again.')
  const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('').trim()
  return schema ? JSON.parse(text) : text
}

export async function extractJob(settings, pages) {
  const pageText = pages.map(p => `URL: ${p.url}\nTitle: ${p.title}\n\n${p.text}`).join('\n\n---\n\n').slice(0, MAX_PAGE_CHARS)
  return ask(settings, {
    effort: 'low',
    system: 'You extract job posting details from raw web page text. Copy facts from the page; do not guess. Use empty strings or empty arrays for anything not on the page. Set found=false if the page has no job posting.',
    content: `Extract the job posting from this page.\n\n<page>\n${pageText}\n</page>`,
    schema: JOB_SCHEMA,
  })
}

export async function writeCoverLetter(settings, profile, job, instructions = '') {
  return ask(settings, {
    system: `You write tailored cover letters for job applications. ${GROUNDING_RULES}`,
    content: `Write a cover letter for this job.

<job>\n${JSON.stringify(job, null, 1)}\n</job>

<candidate_profile>\n${JSON.stringify(aiProfile(profile), null, 1)}\n</candidate_profile>

Requirements:
- 250 to 350 words, 3 or 4 paragraphs, plain text (no markdown, no address block, no date line).
- Start with "Dear Hiring Manager," unless the page names the hiring manager.
- Connect 2 or 3 of the candidate's real experiences or skills to the job's most important requirements.
- If the candidate lacks a required qualification, do not claim it; focus on related strengths instead.
- End with "Sincerely," followed by the candidate's name.
- Output only the letter.${instructions ? `\n\nExtra instructions from the candidate: ${instructions}` : ''}`,
  })
}

// fields: [{ id, label, kind, options, required }]; returns [{ id, answer, missing }]
export async function answerFields(settings, profile, job, fields, instructions = '') {
  const questions = fields.map(f => ({ id: f.id, question: f.label, type: f.kind, options: f.options?.length ? f.options : undefined, required: f.required }))
  const result = await ask(settings, {
    system: `You fill in job application questions for a candidate. ${GROUNDING_RULES}`,
    content: `Answer these application form fields.

<job>\n${JSON.stringify(job || {}, null, 1)}\n</job>

<candidate_profile>\n${JSON.stringify(aiProfile(profile), null, 1)}\n</candidate_profile>

<fields>\n${JSON.stringify(questions, null, 1)}\n</fields>

Rules:
- Return one entry per field id.
- If a field has options, "answer" must be copied exactly from its options (for multi-choice checkboxes, a comma-separated list of options).
- For open-ended questions (why this role, why hire you, relevant experience, fit), write 80 to 180 words tailored to this job, using only facts from the profile.
- For short factual fields, give the short value only.
- If the profile does not contain what is needed, set "answer" to "" and use "missing" to ask the candidate a short, specific question. Never guess facts such as dates, numbers, legal status, or personal details.
- Leave "answer" empty and explain in "missing" for: demographic or voluntary self-identification questions (gender, race, veteran, disability) unless the profile states a preference, and for consent, signature, or legal acknowledgment checkboxes (the candidate must decide these).
- Otherwise set "missing" to "".${instructions ? `\n\nExtra instructions from the candidate: ${instructions}` : ''}`,
    schema: ANSWERS_SCHEMA,
  })
  return result.answers
}

// résumé is { name, type, data } (base64) for PDFs, or plain text
export async function importResume(settings, resumeFile, resumeText) {
  const content = resumeFile?.type === 'application/pdf'
    ? [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: resumeFile.data } }, { type: 'text', text: 'Extract the profile from this résumé.' }]
    : `Extract the profile from this résumé.\n\n<resume>\n${resumeText}\n</resume>`
  return ask(settings, {
    effort: 'low',
    system: 'You extract structured profile data from résumés. Copy information exactly; never invent anything. Use "" or [] when something is missing. List experience newest first. "skills" is a comma-separated list. "summary" is a 2-3 sentence professional summary built only from the résumé.',
    content,
    schema: PROFILE_SCHEMA,
  })
}
