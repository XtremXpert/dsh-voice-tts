/**
 * Préparer un texte écrit pour la bouche d'une synthèse.
 *
 * Une réponse d'agent est du Markdown : titres, listes, blocs de code, liens,
 * emphases. Rien de cela ne se prononce. `toSpoken` retire ce qui ne se dit
 * pas ; `planSpeech` découpe ensuite tout le texte en morceaux entiers, que la
 * synthèse dit l'un après l'autre. Aucune partie de la réponse n'est écartée.
 */

/** Position après le dernier point final de `window` (0 si aucune phrase entière). */
function lastSentenceEnd(window) {
  const matches = window.match(/[.!?…]["»)\]]?(?=\s|$)/g)
  if (matches === null) return 0
  const last = matches[matches.length - 1]
  const at = window.lastIndexOf(last)
  return at < 0 ? 0 : at + last.length
}

/**
 * Nettoyage pour l'oral : blocs de code, tableaux, balisage, liens et URL.
 * @param {string} text texte Markdown de l'agent
 * @returns {string} texte prononçable, espaces normalisés
 */
export function toSpoken(text) {
  if (typeof text !== 'string' || text === '') return ''
  const stripped = text
    // Un bloc de code ne se lit pas : on le remplace par une respiration.
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    // Code en ligne et emphases : le contenu reste, les marques partent.
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|[\s(])_([^_]+)_(?=[\s).,!?]|$)/g, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1')
    // Images et liens : l'ancre se dit, la cible non.
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // URL nues.
    .replace(/https?:\/\/\S+/g, ' ')

  // Ligne à ligne : titres, puces, citations, règles, séparateurs de tableau.
  const lines = []
  for (const line of stripped.split('\n')) {
    const trimmed = line.trim()
    if (/^\|?[\s:|-]+\|[\s:|-]*$/.test(trimmed)) continue // |---|---|
    let cleaned = trimmed
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/^(-{3,}|\*{3,})$/, '')
      .replace(/\s*\|\s*/g, ', ')
    cleaned = cleaned.trim()
    if (cleaned !== '') lines.push(cleaned)
  }

  return lines.join(' ')
    .replace(/\s+/g, ' ')
    // Ponctuation doublée par les remplacements ; l'espace avant « : » et « ; »
    // est la typographie française, on le garde.
    .replace(/\s+([.,])/g, '$1')
    .replace(/([,;:])\1+/g, '$1')
    .replace(/[,;:]+$/, '')
    .trim()
}

/**
 * Motif d'un résumé parlé explicite : une ligne « En bref : … ».
 *
 * La convention laisse l'agent choisir une version courte à l'oral, plutôt que
 * de faire dire toute la réponse. Elle est lisible à l'écran, donc rien n'est
 * caché à qui lit la réponse complète.
 */
const SUMMARY_LINE = /^[ \t>*-]*\*{0,2}En bref\*{0,2}[ \t]*:[ \t]*(.+)$/im

/**
 * Préparer une réponse pour la voix : le résumé explicite s'il existe, sinon
 * tout le texte, découpé en morceaux.
 *
 * Le texte entier est prononcé : `max` est la longueur d'un morceau envoyé à la
 * synthèse, pas un plafond de lecture. Une réponse longue s'entend donc en
 * entier, recollée par le service.
 * @param {string} text réponse de l'agent, en Markdown
 * @param {number} max longueur visée d'un morceau
 * @returns {{spoken: string, pieces: readonly string[], summarized: boolean}}
 */
export function planSpeech(text, max = 700) {
  const raw = String(text ?? '')
  const explicit = raw.match(SUMMARY_LINE)
  const spoken = toSpoken(explicit === null ? raw : explicit[1])
  const chunk = Number.isInteger(max) && max > 0 ? max : 700
  return { spoken, pieces: splitSpoken(spoken, chunk), summarized: explicit !== null }
}

/**
 * Découper pour la synthèse : Kokoro et `say` respirent mieux par phrases.
 * @param {string} text texte prononçable
 * @param {number} maxChars longueur visée d'un morceau
 * @returns {readonly string[]} morceaux non vides, dans l'ordre
 */
export function splitSpoken(text, maxChars = 240) {
  const pieces = []
  let rest = text.trim()
  while (rest !== '') {
    if (rest.length <= maxChars) { pieces.push(rest); break }
    const window = rest.slice(0, maxChars)
    const sentence = lastSentenceEnd(window)
    const at = sentence > maxChars * 0.4 ? sentence : Math.max(1, window.lastIndexOf(' '))
    pieces.push(rest.slice(0, at).trim())
    rest = rest.slice(at).trim()
  }
  return pieces.filter((piece) => piece !== '')
}
