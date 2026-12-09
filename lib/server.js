/**
 * Le service de synthèse que le navigateur appelle.
 *
 * La page Web de DSH est servie par le Host ; elle ne peut pas lancer `say`
 * elle-même. Ce service écoute donc sur la boucle locale, fait parler macOS et
 * renvoie un WAV que le navigateur joue. Rien ne sort de la machine, aucune
 * clé n'est lue, et le CORS n'autorise que ce qui est nécessaire : la page
 * peut demander un WAV, pas lire autre chose.
 */

import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { planSpeech } from './speech-text.js'
import { synthesizeWithPiper } from './piper.js'
import { readSettings, writeSettings } from './settings.js'
import { joinWav, probe, resolveVoice, synthesizeWav } from './tts.js'
import { chooseVoice, findVoice, listVoices } from './voices.js'

/** Taille d'un morceau du plan de lecture : court = premier son plus tôt. */
const STREAM_PIECE_CHARS = 240

/** En-têtes communs : la page vient d'un autre port, sur la même machine. */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-expose-headers': 'x-voice-source, x-voice-name, x-voice-locale, x-voice-parts, x-spoken-chars, x-truncated',
  'cache-control': 'no-store',
}

/**
 * Monter le service HTTP (sans l'écouter).
 * @param {object} options
 * @param {object} options.config configuration résolue
 * @param {object} [options.logger] journal du Host
 * @returns {{start: () => Promise<string>, stop: () => Promise<void>, url: string, port: () => number}}
 */
export function createSpeechService({ config, logger }) {
  /** Une synthèse à la fois : `say` sature vite et la page n'attend qu'une réponse. */
  let queue = Promise.resolve()
  let listening = 0
  let lastError = null

  /** Le catalogue change rarement : `listVoices` le garde une minute. */
  const catalog = async () => {
    try { return await listVoices() } catch { return [] }
  }

  const speak = (text, wantedVoice) => {
    const run = queue.then(async () => {
      listening += 1
      try {
        const voices = await catalog()
        let voice
        if (wantedVoice !== undefined) {
          voice = findVoice(voices, wantedVoice)
          if (voice === null) throw new BadRequest(`voix inconnue : ${wantedVoice}`)
        } else {
          voice = chooseVoice(voices, config.tts)
        }
        // Le résumé explicite d'abord ; sinon le texte entier, morceau par morceau.
        const plan = planSpeech(text, config.maxTextChars)
        if (plan.pieces.length === 0) throw new BadRequest('rien à prononcer après nettoyage')
        const { wav, source, meta } = await synthesizeAll(plan.pieces, voice)
        return {
          wav,
          source,
          voice: meta.voice,
          identifier: meta.identifier ?? null,
          sampleRate: meta.sampleRate,
          spoken: plan.spoken,
          parts: plan.pieces.length,
          truncated: false,
          locale: voice?.locale ?? null,
        }
      } catch (error) {
        lastError = { time: new Date().toISOString(), message: messageOf(error) }
        throw error
      } finally {
        listening -= 1
      }
    })
    queue = run.catch(() => {})
    return run
  }

  /**
   * Synthèse en entier : chaque morceau est prononcé, puis les WAV sont
   * recollés en une seule piste. Rien n'est coupé.
   * @param {readonly string[]} pieces morceaux à dire, dans l'ordre
   * @param {object | null} voice voix Apple déjà résolue
   */
  async function synthesizeAll(pieces, voice) {
    const engine = config.tts.provider === 'piper' ? 'piper' : 'say'
    try {
      return await attempt(engine, pieces, voice)
    } catch (error) {
      if (engine !== 'piper') throw error
      lastError = { time: new Date().toISOString(), message: `piper: ${messageOf(error)}` }
      logger?.warn?.(`voice-tts: Piper indisponible (${messageOf(error)}) — repli sur say`)
      return attempt('say', pieces, voice)
    }
  }

  /**
   * Un seul moteur pour toute la réponse : un moteur qui lâcherait au milieu
   * changerait de voix d'un morceau à l'autre. Le repli se décide une fois.
   * @param {'piper'|'say'} engine moteur choisi
   * @param {readonly string[]} pieces morceaux à dire
   * @param {object | null} voice voix Apple déjà résolue
   */
  async function attempt(engine, pieces, voice) {
    const wavs = []
    let meta = null
    for (const piece of pieces) {
      const result = engine === 'piper'
        ? await synthesizeWithPiper(piece, config.tts.piper)
        : await synthesizeWav(piece, config.tts, voice)
      meta = meta ?? result
      wavs.push(result.wav)
    }
    return { wav: wavs.length === 1 ? wavs[0] : joinWav(wavs), source: engine, meta }
  }

  const server = createServer((request, response) => {
    void handle(request, response)
  })

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const send = (status, body, headers = {}) => {
      response.writeHead(status, { ...CORS, ...headers })
      response.end(body)
    }
    const json = (status, body) => {
      const payload = JSON.stringify(body)
      send(status, payload, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) })
    }

    if (request.method === 'OPTIONS') return send(204, '')

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/status')) {
      const voice = chooseVoice(await catalog(), config.tts)
      return json(200, {
        ready: true,
        service: 'dsh-voice-tts',
        engine: config.tts.provider,
        voice: config.tts.provider === 'piper' ? config.tts.piper.name : (voice === null ? null : voice.name),
        voiceLocale: config.tts.provider === 'piper' ? null : (voice?.locale ?? null),
        voiceQuality: config.tts.provider === 'piper' ? null : (voice?.quality ?? null),
        voiceIdentifier: config.tts.provider === 'piper' ? null : (voice?.identifier ?? null),
        model: config.tts.provider === 'piper' ? config.tts.piper.model : null,
        locale: config.tts.locale,
        rate: config.tts.rate,
        maxTextChars: config.maxTextChars,
        /** Repère de version : ce service lit une réponse longue en entier. */
        fullSpeech: true,
        /** Repère de version : le plan de lecture par phrases est publié. */
        sentencePlan: true,
        busy: listening > 0,
        lastError,
      })
    }

    if (request.method === 'GET' && url.pathname === '/voices') {
      const voices = await listVoices({ refresh: true }).catch(() => [])
      const chosen = chooseVoice(voices, config.tts)
      const french = voices.filter((voice) => /^fr\b/i.test(voice.locale))
      return json(200, {
        chosen: chosen === null ? null : chosen.name,
        total: voices.length,
        french: french.map(brief),
        all: voices.length > 400 ? undefined : voices.map(brief),
      })
    }

    if (request.method === 'GET' && url.pathname === '/config') {
      return json(200, {
        provider: config.tts.provider,
        voice: config.tts.voice,
        locale: config.tts.locale,
        rate: config.tts.rate,
        piperModel: config.tts.piper.model,
        stored: await readSettings(),
      })
    }

    if (request.method === 'POST' && url.pathname === '/config') {
      const body = await readBody(request, config.maxBodyBytes).catch(() => undefined)
      if (body === undefined) return json(400, { error: 'corps illisible' })
      let patch
      try { patch = JSON.parse(body.toString('utf8')) } catch { return json(400, { error: 'JSON invalide' }) }
      if (patch === null || typeof patch !== 'object') return json(400, { error: 'objet attendu' })
      const accepted = {}
      if (patch.provider !== undefined) {
        if (patch.provider !== 'say' && patch.provider !== 'piper') return json(400, { error: 'moteur inconnu' })
        accepted.provider = patch.provider
      }
      if (patch.voice !== undefined) {
        if (typeof patch.voice !== 'string') return json(400, { error: 'voix attendue en texte' })
        accepted.voice = patch.voice.trim()
      }
      if (Object.keys(accepted).length === 0) return json(400, { error: 'rien à changer' })
      const stored = await writeSettings(accepted)
      // Appliquer tout de suite : le service relit sa config à chaque phrase.
      if (stored.provider !== undefined) config.tts.provider = stored.provider
      if (stored.voice !== undefined) config.tts.voice = stored.voice
      logger?.info?.(`voice-tts: réglages changés — moteur ${config.tts.provider}, voix ${config.tts.voice || 'automatique'}`)
      return json(200, {
        provider: config.tts.provider,
        voice: config.tts.voice,
        stored,
      })
    }

    // Le plan de lecture : le texte nettoyé, découpé par phrases. Le client
    // demande ensuite chaque morceau à /synthesize et les programme à la suite,
    // si bien que la voix commence au premier morceau au lieu d'attendre la fin.
    if (request.method === 'POST' && url.pathname === '/spoken') {
      const body = await readBody(request, config.maxBodyBytes).catch(() => undefined)
      if (body === undefined) return json(400, { error: 'corps illisible' })
      let text
      try { text = JSON.parse(body.toString('utf8'))?.text } catch { return json(400, { error: 'JSON invalide' }) }
      if (typeof text !== 'string' || text.trim() === '') return json(400, { error: 'texte requis' })
      const plan = planSpeech(text, Math.min(config.maxTextChars, STREAM_PIECE_CHARS))
      return json(200, { pieces: plan.pieces, total: plan.spoken.length, summarized: plan.summarized })
    }

    // Les thèmes du mode conversation : des WAV bouclables, servis tels quels.
    if (request.method === 'GET' && url.pathname.startsWith('/assets/')) {
      const name = url.pathname.slice('/assets/'.length)
      if (!/^theme-(full|light|alert)\.wav$/.test(name)) return json(404, { error: 'asset inconnu' })
      const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', name)
      try {
        const bytes = await readFile(file)
        return send(200, bytes, {
          'content-type': 'audio/wav',
          'content-length': String(bytes.length),
          'cache-control': 'public, max-age=86400',
        })
      } catch {
        return json(404, { error: 'asset absent' })
      }
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      return json(200, { ready: true, ...(await probe(config.tts)), lastError })
    }

    if (request.method === 'POST' && url.pathname === '/synthesize') {
      const body = await readBody(request, config.maxBodyBytes).catch((error) => {
        json(400, { error: messageOf(error) })
        return undefined
      })
      if (body === undefined) return
      let text
      try {
        text = JSON.parse(body.toString('utf8'))?.text
      } catch {
        return json(400, { error: 'JSON invalide' })
      }
      if (typeof text !== 'string' || text.trim() === '') return json(400, { error: 'texte requis' })
      const wanted = url.searchParams.get('voice') ?? undefined
      try {
        const result = await speak(text, wanted)
        logger?.info?.(`voice-tts: ${result.spoken.length} caractères en ${result.parts} morceau(x), dits par ${result.voice} (${result.source})`)
        return send(200, result.wav, {
          'content-type': 'audio/wav',
          'content-length': String(result.wav.length),
          'x-voice-source': result.source,
          'x-voice-name': result.voice,
          'x-voice-identifier': result.identifier ?? '',
          'x-voice-locale': result.locale ?? '',
          'x-voice-parts': String(result.parts),
          'x-spoken-chars': String(result.spoken.length),
          'x-truncated': 'false',
        })
      } catch (error) {
        return json(error instanceof BadRequest ? 400 : 502, { error: messageOf(error) })
      }
    }

    return json(404, { error: 'route inconnue' })
  }

  return {
    url: `http://${config.host}:${config.port}`,
    port: () => {
      const address = server.address()
      return typeof address === 'object' && address !== null ? address.port : config.port
    },
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(config.port, config.host, () => {
          server.off('error', reject)
          resolve()
        })
      })
      return this.url
    },
    async stop() {
      await new Promise((resolve) => {
        server.closeAllConnections?.()
        server.close(() => { resolve() })
      })
    },
  }
}

/** Relire une chaîne reçue en UTF-8 brut comme si elle avait été décodée en latin1. */
function fromLatin1(value) {
  if (!/[-ÿ]/.test(value)) return value
  return Buffer.from(value, 'latin1').toString('utf8')
}

/** Description compacte d'une voix, pour les routes de découverte. */
function brief(voice) {
  return { name: voice.name, locale: voice.locale, quality: voice.quality, identifier: voice.identifier || null }
}

/** Erreur de demande : la faute vient du client, pas de la synthèse. */
class BadRequest extends Error {}

function readBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        reject(new Error(`corps trop gros (> ${maxBytes} octets)`))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => { resolve(Buffer.concat(chunks)) })
    request.on('error', reject)
  })
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
