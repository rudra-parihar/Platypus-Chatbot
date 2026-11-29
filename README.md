# Platypus // PDF Quest

Platypus is a local, grounded PDF assistant. Upload a PDF, ask questions, and get answers built from the passages actually retrieved from that document, with page citations and a source inspector.

It works offline with a built-in extractive fallback. Add an OpenAI-compatible API key only if you want written, natural-language answers.

## Table of Contents

- [About](#about)
- [Features](#features)
- [Tech Stack](#tech-stack)
- [Architecture](#architecture)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Configuration](#configuration)
- [API Reference](#api-reference)
- [Shortcuts](#shortcuts)

## About

Platypus turns a folder of PDFs into a playful “document quest.” The app extracts text, indexes it locally, retrieves the most relevant passages for each question, and shows where the answer came from. The interface uses a pixel/Minecraft-inspired style while keeping the workflow simple: **load → ask → cite**.

No document content is sent to an LLM unless you configure an API key. Without a key, the app still returns cited excerpts from the best matching passages.

## Features

- **Multi-document library** — upload, activate, and delete PDFs; the library survives restarts.
- **Grounded answers** — hybrid retrieval using Chroma embeddings plus keyword signals.
- **Page citations** — every answer links back to the passages used.
- **Source Chest** — inspect retrieved passages and ask follow-ups from a specific chunk.
- **Streaming replies** — answers stream word by word for a typewriter effect.
- **Offline mode** — no API key required; returns a short, sentence-scored answer.
- **Quick Spells** — one-click summary, key facts, and quiz prompts.
- **Collapsible sidebar** — full sidebar collapse plus collapsible sections with saved state.
- **Session tools** — per-document history, follow-up suggestions, export, theme toggle, and shortcuts.
- **Local-first data** — PDFs, vector indexes, and metadata stay in `data/`.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Backend | Python, FastAPI, Uvicorn, Pydantic |
| Retrieval | ChromaDB, `all-MiniLM-L6-v2` ONNX embeddings, NumPy |
| PDF parsing | pypdf |
| LLM client | httpx, OpenAI-compatible chat-completions API |
| Configuration | python-dotenv |
| Uploads | python-multipart |
| Frontend | Vanilla HTML, CSS, JavaScript |
| Styling | Pixel/Minecraft-inspired custom CSS; Google Fonts (Press Start 2P, Pixelify Sans, Outfit) |

All backend and frontend dependencies are open source. The optional LLM provider may be commercial or free-tier.

## Architecture

```mermaid
flowchart LR
  A[Browser<br/>static/] -->|HTTP / SSE| B[FastAPI<br/>app/main.py]
  B --> C[RAG engine<br/>app/rag.py]
  C --> D[(ChromaDB<br/>data/chroma/)]
  C --> E[(Library<br/>data/library.json)]
  C --> F[LLM adapter<br/>app/llm.py]
  F --> G{API key set?}
  G -->|Yes| H[OpenAI-compatible<br/>chat API]
  G -->|No| I[Offline extractive<br/>fallback]
  B --> A
```

**Flow:** upload → extract text → chunk → embed → store in Chroma → retrieve top passages → build a grounded prompt → stream answer + citations → render in the UI.

## Project Structure

```text
Platypus/
├─ app/
│  ├─ main.py          # API routes, SSE streaming, static UI
│  ├─ rag.py           # PDF extraction, chunking, indexing, retrieval, library
│  ├─ llm.py           # OpenAI-compatible calls + offline fallback
│  ├─ config.py        # Paths, limits, tuning, environment variables
│  └─ __init__.py
├─ static/
│  ├─ index.html       # App shell and sidebar markup
│  ├─ styles.css       # Pixel theme, layout, responsive rules
│  └─ app.js           # UI state, API calls, streaming renderer
├─ data/
│  ├─ sample-platypus.pdf
│  ├─ uploads/         # Stored uploaded PDFs (generated)
│  ├─ chroma/          # Persistent vector index (generated)
│  └─ library.json     # Document metadata (generated)
├─ .env.example        # Copy to .env to configure an LLM API
├─ requirements.txt
├─ run.py              # Uvicorn launcher
└─ README.md
```

## Getting Started

### Prerequisites

- Python 3.10+
- A modern browser

### Run locally

```bash
cd C:\Users\rudra\OneDrive\Documents\Platypus
python -m venv .venv
```

Activate the environment:

```bash
# Windows
.venv\Scripts\activate

# macOS / Linux
source .venv/bin/activate
```

Install and start:

```bash
pip install -r requirements.txt
python run.py
```

Open **http://127.0.0.1:8000**.

On first launch, Chroma downloads the MiniLM ONNX embedding model. After that, indexing and retrieval run locally. Upload a PDF or click **STARTER KIT: SAMPLE PDF** to try it immediately.

## Configuration

### Where to put your API key

Put LLM credentials in **`.env` at the project root**, next to `requirements.txt`. Do **not** put API keys in `static/app.js`, `index.html`, or any other frontend file.

```bash
# Windows
copy .env.example .env

# macOS / Linux
cp .env.example .env
```

Then edit `.env` and restart `python run.py`.

### Environment variables

| Variable | Required? | Purpose |
| --- | --- | --- |
| `LLM_API_KEY` | Optional | Your API key. Leave blank for offline retrieval-only mode. |
| `LLM_BASE_URL` | Optional | OpenAI-compatible base URL. Do not include `/chat/completions`. |
| `LLM_MODEL` | Optional | Model ID to use. |

Defaults are Groq values. The sidebar shows **LLM ONLINE** when a key is present, otherwise **OFFLINE MODE · RETRIEVAL ONLY**.

### Provider examples

| Provider | Where to get a key | `LLM_BASE_URL` | Suggested `LLM_MODEL` |
| --- | --- | --- | --- |
| Groq (free tier) | https://console.groq.com/keys | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` |
| OpenAI | https://platform.openai.com/api-keys | `https://api.openai.com/v1` | `gpt-4o-mini` |
| OpenRouter | https://openrouter.ai/keys | `https://openrouter.ai/api/v1` | `openai/gpt-4o-mini` |

Example `.env` for Groq:

```env
LLM_API_KEY=gsk_your_key_here
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_MODEL=llama-3.3-70b-versatile
```

Example `.env` for OpenAI:

```env
LLM_API_KEY=sk-your_key_here
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=gpt-4o-mini
```

Any provider with an OpenAI-compatible `/chat/completions` endpoint should work.

### Code-level tuning

Edit `app/config.py` if needed, then restart the server:

| Constant | Default | Meaning |
| --- | --- | --- |
| `CHUNK_SIZE` | `180` | Words per indexed passage |
| `CHUNK_OVERLAP` | `36` | Overlap between passages |
| `TOP_K` | `5` | Passages retrieved per question |
| `MAX_UPLOAD_BYTES` | `25 MB` | Upload size limit |

## API Reference

The frontend calls these local endpoints. You can also use them directly.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/` | Serve the chat UI |
| `GET` | `/health` or `/api/health` | Health check |
| `GET` | `/api/status` | Active document, library, and LLM status |
| `GET` | `/api/documents` | List indexed documents |
| `POST` | `/api/upload` | Upload/index a PDF as multipart form field `file` |
| `POST` | `/api/sample` | Load the bundled sample PDF |
| `POST` | `/api/documents/{doc_id}/activate` | Switch active document |
| `DELETE` | `/api/documents/{doc_id}` | Delete a document and its index |
| `POST` | `/api/ask` | Ask a question; returns answer + sources |
| `POST` | `/api/ask/stream` | Same as above, streamed as SSE events |

Ask request body:

```json
{
  "question": "What is the main conclusion?",
  "doc_id": "optional-document-id"
}
```

SSE events from `/api/ask/stream`: `meta`, `delta`, `done`, and `error`.

Quick examples:

```bash
curl -F "file=@my-document.pdf" http://127.0.0.1:8000/api/upload

curl -X POST http://127.0.0.1:8000/api/ask \
  -H "Content-Type: application/json" \
  -d "{\"question\":\"What is the main conclusion?\"}"
```

## Shortcuts

| Key | Action |
| --- | --- |
| `Ctrl/⌘ + B` | Collapse / reopen the sidebar |
| `Ctrl/⌘ + K` | Focus the question box |
| `Ctrl/⌘ + N` | Download chat, then start a fresh page |
| `Enter` / `Shift + Enter` | Send / newline |
| `Esc` | Close the source chest or mobile menu |
