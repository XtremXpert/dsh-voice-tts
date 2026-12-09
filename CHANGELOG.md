# Journal des versions

## 0.2.0 — 2026-12-09

- **Lecture complète** : une réponse longue n'est plus coupée. Le texte est découpé en morceaux de `maxTextChars`, chaque morceau est synthétisé, puis les WAV sont recollés par `joinWav` (200 ms de silence entre deux morceaux). L'en-tête `x-truncated` reste à `false`.
- Nouvelle route **`POST /spoken`** : rend le plan de lecture (texte nettoyé, phrases de 240 caractères) sans synthétiser, pour que le client commence au premier morceau. Réponse `{pieces, total, summarized}`.
- `maxTextChars` devient la **taille d'un morceau**, plus un plafond de lecture. `POST /synthesize` accepte jusqu'à 256 Ko de corps.
- Nouvel en-tête `x-voice-parts` ; `/status` publie `fullSpeech` et `sentencePlan`.
- Sous le capot : `planSpeech` remplace `pickSpoken`/`limitSpoken`, et `attempt()` garantit un seul moteur pour toute la réponse (pas de changement de voix en cours de route).
- Manifeste publiable : licence MIT, dépôt, mots-clés, compatibilité documentée.

## 0.1.0 — 2026-11-26

- Première version : service HTTP local sur `127.0.0.1:9033`, Piper (défaut) avec repli `say`, carte de configuration dans la fiche du plugin, thèmes WAV du mode conversation.
