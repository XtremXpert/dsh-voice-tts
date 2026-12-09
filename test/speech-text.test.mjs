import assert from 'node:assert/strict'
import test from 'node:test'

import { planSpeech, splitSpoken, toSpoken } from '../lib/speech-text.js'

test('toSpoken retire ce qui ne se prononce pas', () => {
  const answer = [
    '## Résultat',
    '',
    'Le déploiement est **prêt** : voir [le journal](https://exemple.test/j).',
    '',
    '```yaml',
    'replicas: 3',
    '```',
    '',
    '- première ligne',
    '- deuxième ligne',
    '',
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
  ].join('\n')
  const spoken = toSpoken(answer)
  assert.doesNotMatch(spoken, /replicas/, 'le bloc de code ne se dit pas')
  assert.doesNotMatch(spoken, /\*\*|\]\(|https?:/, 'le balisage et les URL partent')
  assert.match(spoken, /Résultat/)
  assert.match(spoken, /Le déploiement est prêt : voir le journal\./)
  assert.match(spoken, /première ligne/)
  assert.match(spoken, /1, 2/, 'une ligne de tableau se dit à plat')
})

test('toSpoken laisse un texte simple intact', () => {
  assert.equal(toSpoken('Bonjour, je vous écoute.'), 'Bonjour, je vous écoute.')
  assert.equal(toSpoken(''), '')
  assert.equal(toSpoken(undefined), '')
})

test('planSpeech ne perd rien d’une réponse longue', () => {
  const answer = `## Bilan\n\n${'La vérification est passée. '.repeat(60)}`
  const plan = planSpeech(answer, 200)
  assert.equal(plan.summarized, false)
  assert.ok(plan.pieces.length > 1)
  assert.equal(plan.pieces.join(' '), plan.spoken, 'les morceaux recollés redonnent le texte parlé')
  assert.ok(plan.pieces.every((piece) => piece.length <= 200))
  assert.doesNotMatch(plan.spoken, /…$/, 'aucune coupe subie')
})

test('splitSpoken découpe par phrases sans perdre de texte', () => {
  const text = 'Une. Deux. Trois. Quatre.'
  const pieces = splitSpoken(text, 10)
  assert.ok(pieces.length > 1)
  assert.equal(pieces.join(' '), text)
  assert.ok(pieces.every((piece) => piece.trim() !== ''))
})

test('planSpeech préfère le résumé explicite au reste de la réponse', () => {
  const answer = 'En bref : la voix dit ceci.\n\n## Détail\n\nTout ceci reste à l’écran et ne se prononce pas.'
  const plan = planSpeech(answer, 700)
  assert.equal(plan.spoken, 'la voix dit ceci.')
  assert.deepEqual(plan.pieces, ['la voix dit ceci.'])
  assert.equal(plan.summarized, true)
})

test('planSpeech prononce tout quand aucun résumé n’est donné', () => {
  const answer = 'Première phrase. Deuxième phrase. Troisième phrase.'
  const plan = planSpeech(answer, 25)
  assert.equal(plan.summarized, false)
  assert.ok(plan.pieces.length > 1)
  assert.equal(plan.pieces.join(' '), plan.spoken)
  assert.match(plan.spoken, /Troisième phrase\.$/)
})
