// Rexius Recruiter: what a paper application's `answers` hold (applications.origin = 'manual').
//
// A Jotform application keeps its cleaned answers under Jotform's question ids, and each form's
// `field_map` says which id is the education answer, the first employer's name and so on. A
// paper application has no form row, so its answers are stored under the field map's own key
// names, and MANUAL_FIELD_MAP below is the map that says so. With it the drawer, the
// application PDF, the manager view and the applicant summary read a paper application exactly
// as they read an online one (since 2026-12-07; before then everything but the contact, position
// and source columns went into one free-text `manual_notes`).
//
// These are the questions Rexius' paper form shares with the online form, and nothing else: no
// contact detail (email and phone are columns, removed after six months), no supervisor or
// reference, and none of the never-store list (CLAUDE.md section 5).
//
// Five of them are the form's yes-or-no questions about age, the right to work, contacting a
// current employer, doing the job's duties and the drug-free workplace (MANUAL_STAFF_KEYS). An
// online application keeps the same five in its raw answers, which only HR and admins read.
// Here they are stored but left out of the field map, so the manager view has no way to show
// them and a summary never sends them to Claude. Only the ticked box is kept.
//
// The same list is written out in three other places, each compared with this one by a test
// (npm run scan-read:test): MANUAL_BOXES and the selects' options in web/ (the Add application
// form), and recruiting.manual_field_map() in the migration (the manager view).

/** Up to three employers, as on the paper and online forms. */
export const EMPLOYERS = 3;
/** One employer's parts, named as in a form's field_map. */
export const EMPLOYER_PARTS = ["name", "location", "title", "start", "end", "reason", "responsibilities"];

export const YES_NO = ["Yes", "No"];
/** "Preferred Contact Method": both boxes ticked reads like the online form's two-box answer. */
export const CONTACT_METHODS = ["Phone", "Email", "Phone, Email"];
/** "Please check your highest level of education", spelled as the online form's options. */
export const EDUCATION = ["None", "GED", "High School Diploma", "Certification(s)", "Associates Degree", "Bachelor's Degree", "Graduate Degree"];
/** "If presently employed, may we contact your current employer to verify employment?": the form's three boxes. */
export const CONTACT_EMPLOYER = ["Yes", "No", "Unemployed/NA"];
/** The two boxes above the work history; both ticked reads like the online form's answer. */
export const STUDENT = ["I am currently a student", "I do not have job experience to enter", "I am currently a student, I do not have job experience to enter"];

/** The key one part of employer `n` (1 to 3) is stored under. */
export function employerKey(n, part) {
  return `employer_${n}_${part}`;
}

/** Keys answered by choosing from a list, with the list. */
export const MANUAL_OPTIONS = {
  worked_before: YES_NO,
  applied_before: YES_NO,
  contact_method: CONTACT_METHODS,
  forklift: YES_NO,
  herbicide_licence: YES_NO,
  education: EDUCATION,
  student: STUDENT,
  over_18: YES_NO,
  right_to_work: YES_NO,
  contact_current_employer: CONTACT_EMPLOYER,
  can_fulfil_duties: YES_NO,
  drug_free_workplace: YES_NO,
};

/**
 * The yes-or-no answers that only HR and admins read (2026-12-07): at least 18, able to show
 * identification and the right to work, whether a current employer may be contacted, able to do
 * the job's duties with or without a reasonable accommodation, and agreeing to the drug-free
 * workplace. Stored like the rest, but in no field map.
 */
export const MANUAL_STAFF_KEYS = ["over_18", "right_to_work", "contact_current_employer", "can_fulfil_duties", "drug_free_workplace"];

/** Longest value kept per key, in characters. A key not listed here is an option list. */
export const MANUAL_LIMITS = {
  worked_before_details: 300,
  applied_before_details: 300,
  certifications: 600,
  licence_class: 60, // the import's rule for this box: 60 characters at most, and never five digits in a row
  relevant_skills: 2000,
  other_qualifications: 1500,
  name: 200, location: 200, title: 200, start: 40, end: 40, reason: 300, responsibilities: 1000, // per employer
};

/** Written answers that keep their line breaks; every other written answer is one line. */
export const MANUAL_MULTILINE = ["certifications", "relevant_skills", "other_qualifications", "responsibilities"];

const employerKeys = [];
for (let n = 1; n <= EMPLOYERS; n++) for (const p of EMPLOYER_PARTS) employerKeys.push(employerKey(n, p));

/** Every key a paper application stores besides `manual_notes`, in the paper form's order. */
export const MANUAL_ANSWER_KEYS = [
  "worked_before", "worked_before_details", "applied_before", "applied_before_details",
  "contact_method", "over_18", "right_to_work", "forklift", "herbicide_licence", "certifications", "licence_class",
  "education", "student", "relevant_skills", "contact_current_employer",
  ...employerKeys,
  "other_qualifications", "can_fulfil_duties", "drug_free_workplace",
];

/** The free-text rest: whatever on the paper has no box of its own. Managers see it. */
export const MANUAL_NOTES_KEY = "manual_notes";

/** A paper application's field map: each key points at itself. The staff-only answers are not in it. */
export const MANUAL_FIELD_MAP = {
  ...Object.fromEntries(MANUAL_ANSWER_KEYS.filter((k) => !k.startsWith("employer_") && !MANUAL_STAFF_KEYS.includes(k)).map((k) => [k, k])),
  employers: Array.from({ length: EMPLOYERS }, (_, i) => Object.fromEntries(EMPLOYER_PARTS.map((p) => [p, employerKey(i + 1, p)]))),
};

/** The limit for a written key ("employer_2_title" uses the limit for "title"), or 0 for an option list. */
export function manualLimit(key) {
  const m = /^employer_\d+_(.+)$/.exec(key);
  return MANUAL_LIMITS[m ? m[1] : key] ?? 0;
}

/** True when the key's value keeps its line breaks. */
export function manualMultiline(key) {
  const m = /^employer_\d+_(.+)$/.exec(key);
  return MANUAL_MULTILINE.includes(m ? m[1] : key);
}
