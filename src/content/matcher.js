// maps a form field to a profile key using its label, so "Surname" and "Last Name" both become lastName

// order matters: the first rule that matches wins
const RULES = [
  ['skip', /address.?(line)?.?2|apartment|\bapt\b|suite|\bunit\b|middle name|preferred name|nickname/],
  ['email', /e-?mail/],
  ['firstName', /first.?name|given.?name|forename|\bfname\b/],
  ['lastName', /last.?name|surname|family.?name|\blname\b/],
  ['fullName', /full.?name|legal.?name|^name$|^your name$/],
  ['phone', /phone|mobile|\btel\b|telephone|\bcell\b/],
  ['linkedin', /linkedin/],
  ['github', /github/],
  ['portfolio', /portfolio|personal.?(web)?site|^website|website url|other website/],
  ['coverLetter', /cover.?letter/],
  ['resume', /resume|\bcv\b|curriculum vitae/],
  ['sponsorship', /sponsor/],
  ['workAuthorization', /authori[sz]|legally (able|eligible|permitted)|right to work|eligible to work|work permit/],
  ['relocate', /relocat/],
  ['salary', /salary|compensation|pay (expectation|range)|desired pay/],
  ['availability', /start date|earliest.*start|notice period|availability|when can you start/],
  ['workPreference', /remote|hybrid|on-?site|work (arrangement|setting|preference)/],
  ['yearsExperience', /years? of (relevant |professional |work )?experience/],
  ['currentCompany', /current (company|employer)|^employer|most recent (company|employer)/],
  ['currentTitle', /current (job )?(title|role|position)|^job title|^title$|headline/],
  ['school', /school|university|college|institution/],
  ['degree', /degree/],
  ['fieldOfStudy', /major|field of study|discipline|area of study/],
  ['graduationYear', /graduat/],
  ['postalCode', /\bzip|postal|post.?code/],
  ['city', /\bcity\b|\btown\b/],
  ['state', /\bstate\b|province|region/],
  ['country', /country/],
  ['address', /address|street/],
  ['location', /location|where are you (based|located)|current residence/],
]

const AUTOCOMPLETE = {
  'given-name': 'firstName', 'family-name': 'lastName', name: 'fullName', email: 'email', tel: 'phone', 'tel-national': 'phone',
  'address-line1': 'address', 'street-address': 'address', 'address-level2': 'city', 'address-level1': 'state',
  'postal-code': 'postalCode', country: 'country', 'country-name': 'country', organization: 'currentCompany',
  'organization-title': 'currentTitle', url: 'portfolio',
}

function ruleFor(text) {
  const t = text.toLowerCase().replace(/é/g, 'e')
  const rule = RULES.find(([, re]) => re.test(t))
  return rule ? rule[0] : null
}

export function matchField(field) {
  if (AUTOCOMPLETE[field.autocomplete]) return AUTOCOMPLETE[field.autocomplete]
  // long labels are usually real questions, so leave them to the AI
  const maxLength = field.kind === 'textarea' ? 40 : 120
  if (field.label && field.label.length <= maxLength) {
    const key = ruleFor(field.label)
    if (key) return key
  }
  // fall back to the name/id attributes, e.g. name="first_name"
  if (field.attrName && !/^(question|field|input)\b/i.test(field.attrName)) return ruleFor(field.attrName)
  return null
}

export function profileValue(key, profile, kind) {
  const job = profile.experience?.[0] || {}
  const edu = profile.education?.[0] || {}
  const values = {
    fullName: [profile.firstName, profile.lastName].filter(Boolean).join(' '),
    location: [profile.city, profile.state, profile.country].filter(Boolean).join(', '),
    currentCompany: job.company,
    currentTitle: profile.currentTitle || job.title,
    school: edu.school,
    degree: edu.degree,
    fieldOfStudy: edu.field,
    graduationYear: (edu.endDate || '').match(/\d{4}/)?.[0],
    resume: kind === 'file' ? profile.resumeFile : profile.resumeText,
  }
  const value = key in values ? values[key] : profile[key]
  return value || null
}
