# Agent K provider profiles

Use `providers.local.json` for local model/provider settings. It is ignored by
git. The checked-in `providers.example.json` documents the same shape without
real credentials.

1. Put `AGENT_K_REAL_WORKERS=1` in the project `.env`.
2. Set `AGENT_K_PROVIDER_CONFIG=config/providers.local.json` (the local start
   and verification scripts auto-select this file when it exists).
3. Put Gemini API keys in `.env` and reference them as `${GEMINI_API_KEY}` and
   `${GEMINI_API_KEY_BACKUP}`, or put literal keys in the ignored local JSON file.
4. Edit model names, endpoints, retry limits, media limits, or SigLIP paths in
   the JSON profile without changing Python code.

The current local profile points to the trained artifacts in the preserved
`ireportAI-v1` project. It does not copy or overwrite those artifacts.

Start the local API with:

```powershell
.\scripts\start-local-api.ps1
```

To load the SigLIP weights and run one local image inference without calling
Gemini:

```powershell
.\.venv\Scripts\python.exe scripts\verify_vision_runtime.py --image C:\path\to\image.jpg
```

To call the configured Gemini reasoning and vision workers with a local image:

```powershell
.\.venv\Scripts\python.exe scripts\verify_real_providers.py --image C:\path\to\image.jpg
```

These scripts print provider status and model results, never API key values.
