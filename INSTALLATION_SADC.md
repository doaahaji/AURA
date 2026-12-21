# Backend LongCat — ALDG, SADC et émotions

Copier le contenu du ZIP dans le dossier existant `longcat_expressif/` (pas dans `frontend/`). Remplacer `backend/app.py` et `backend/inference.py`, ajouter `backend/sadc.py`, placer `checkpoints/best.pt` dans le dossier checkpoints. Conserver tous les autres fichiers. Le checkpoint fourni est déjà un fichier PyTorch au format ZIP natif, renommé `.pt` sans changer ses octets.

## Démarrage

Depuis la racine du projet, dans l'environnement Python GPU existant :

```bash
python -m pip install -r backend/requirements.txt
python -m uvicorn backend.app:app --host 127.0.0.1 --port 8000 --workers 1
```

Conserver les variables LONGCAT_API_KEY (secret de 24 caractères minimum), LONGCAT_CORS_ORIGINS et LONGCAT_DEVICE de l'installation existante. Git, FFmpeg, PyTorch CUDA et les dépendances LongCat restent nécessaires. Les modèles de contrôle qualité sont chargés au premier dialogue (CPU par défaut, `LONGCAT_QC_DEVICE=0` pour GPU si la mémoire le permet). Les téléchargements des modèles nécessitent Internet au premier lancement.

## API

Single Voice : `POST /v1/jobs` inchangé. Dialogue : `POST /v1/dialogue/jobs`, multipart/form-data, avec un champ `manifest` JSON et un champ `audios` répété pour chaque référence, dans l'ordre de `speakers`. Exemple :

```js
const form = new FormData();
form.append('manifest', JSON.stringify({
  speakers: [{id:'A',reference_transcript:''},{id:'B',reference_transcript:''}],
  lines: [{speaker_id:'A',text:'Hello!',emotion:'happiness'},
          {speaker_id:'B',text:'Hi, how are you?',emotion:'none'}]
}));
form.append('audios', audioA);
form.append('audios', audioB);
const response = await fetch(`${apiBase}/v1/dialogue/jobs`, {
  method:'POST', headers:{Authorization:`Bearer ${apiKey}`}, body:form
});
const job = await response.json();
```

Ne pas fixer manuellement Content-Type. Utiliser le même polling `GET /v1/jobs/{job_id}` et le même téléchargement `GET /v1/jobs/{job_id}/audio` que Single Voice, avec l'en-tête Authorization. Ne pas publier la clé API dans un frontend public. `strength` facultatif par ligne; les valeurs par défaut du backend sont conservées. `none` / `neutral` désactive le conditionnement. Le résultat inclut `needs_review` et les métriques par segment. Une intervention signalée peut être renvoyée avec l'audio; ne pas présenter ce statut comme une validation de l'émotion. Utiliser uniquement des références autorisées.

Limites applicatives choisies : 2–10 locuteurs, 2–100 lignes, 120 segments maximum, 6000 caractères par ligne, 20 MiB par référence, 12 secondes de référence. Ce ne sont pas des limites théoriques de SADC. Contrôles optimisés pour l'anglais. Le port reprend TPC, APR V2/V4.1, triple ASR, WavLM, et assemblage acoustique (issu de V5-B); ALDG estime la durée du texte préfixé et découpe les interventions longues. Le modèle est partagé avec Single Voice. La fusion ALDG + SADC + émotions, le changement de durée et le fonctionnement de l'adaptateur avec CFG doivent encore être validés sur GPU. La qualité émotionnelle n'est pas mesurée par les ASR. Frontend source non fourni : le contrat de la nouvelle route doit être raccordé côté React si nécessaire.
