"""PDF ingestion, persistent document library, and hybrid retrieval."""

from __future__ import annotations

import hashlib
import json
import re
import uuid
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import chromadb
from chromadb.config import Settings
from chromadb.utils import embedding_functions
from pypdf import PdfReader
from pypdf.errors import PdfReadError

from app.config import (
    CHROMA_DIR,
    CHUNK_OVERLAP,
    CHUNK_SIZE,
    LIBRARY_FILE,
    ROOT,
    TOP_K,
    UPLOAD_DIR,
)

_chroma = chromadb.PersistentClient(
    path=str(CHROMA_DIR),
    settings=Settings(anonymized_telemetry=False),
)

# Same MiniLM family as the notebook, via ONNX (no local 7B / no torch).
_embedder = embedding_functions.DefaultEmbeddingFunction()

STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "been", "being", "both", "by",
    "can", "do", "does", "during", "each", "for", "from", "had", "has", "have",
    "here", "how", "in", "into", "is", "it", "its", "may", "might", "more",
    "most", "of", "on", "or", "other", "our", "over", "same", "she", "some",
    "such", "than", "that", "the", "their", "them", "then", "there", "these",
    "they", "this", "those", "through", "to", "under", "very", "was", "were",
    "what", "when", "where", "which", "who", "why", "will", "with", "you",
    "your", "about", "also", "tell", "give", "document", "pdf", "file",
    "according", "say", "says", "mean", "means", "one", "two", "only", "new",
}

# Persisted across restarts so the library survives a server reload.
documents: Dict[str, Dict] = {}
active_doc_id: Optional[str] = None
current_session: Dict[str, object] = {
    "session_id": None,
    "collection_name": None,
    "filename": None,
    "pages": 0,
    "chunks": 0,
}


# ---------------------------------------------------------------------------
# Library plumbing
# ---------------------------------------------------------------------------

def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _sync_session() -> None:
    """Keep the legacy status shape in sync with the active library document."""
    doc = documents.get(active_doc_id) if active_doc_id else None
    current_session.update(
        {
            "session_id": doc["id"] if doc else None,
            "collection_name": doc.get("collection") if doc else None,
            "filename": doc.get("filename") if doc else None,
            "pages": (doc.get("pages") or 0) if doc else 0,
            "chunks": (doc.get("chunks") or 0) if doc else 0,
        }
    )


def _save_library() -> None:
    payload = {
        "version": 1,
        "active_id": active_doc_id,
        "documents": list(documents.values()),
    }
    try:
        LIBRARY_FILE.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    except OSError:
        pass  # A read-only data dir should not take down the whole app.


def _load_library() -> None:
    global active_doc_id
    if LIBRARY_FILE.exists():
        try:
            data = json.loads(LIBRARY_FILE.read_text(encoding="utf-8"))
            for item in data.get("documents", []):
                if isinstance(item, dict) and item.get("id"):
                    documents[str(item["id"])] = item
            active_doc_id = data.get("active_id")
        except (OSError, ValueError, TypeError, AttributeError):
            documents.clear()
            active_doc_id = None

    # Drop records whose Chroma collection disappeared (e.g. manual data reset).
    for doc_id in list(documents):
        try:
            _chroma.get_collection(name=documents[doc_id]["collection"])
        except Exception:
            del documents[doc_id]

    if active_doc_id not in documents:
        active_doc_id = (
            max(documents, key=lambda key: documents[key].get("indexed_at", ""))
            if documents
            else None
        )
    _sync_session()


def _public(doc: Dict) -> Dict:
    return {
        "id": doc["id"],
        "filename": doc.get("filename"),
        "pages": doc.get("pages") or 0,
        "chunks": doc.get("chunks") or 0,
        "size_bytes": doc.get("size_bytes") or 0,
        "indexed_at": doc.get("indexed_at"),
        "source": doc.get("source", "upload"),
        "active": doc["id"] == active_doc_id,
        "outline": doc.get("outline", []),
        "suggestions": doc.get("suggestions", []),
        "briefing": doc.get("briefing", ""),
    }


def list_documents() -> List[Dict]:
    ordered = sorted(
        documents.values(),
        key=lambda doc: doc.get("indexed_at", ""),
        reverse=True,
    )
    return [_public(doc) for doc in ordered]


def get_active_document() -> Optional[Dict]:
    doc = documents.get(active_doc_id) if active_doc_id else None
    return _public(doc) if doc else None


def get_document(doc_id: Optional[str]) -> Optional[Dict]:
    if not doc_id:
        return None
    doc = documents.get(doc_id)
    return _public(doc) if doc else None


def set_active(doc_id: str) -> Dict:
    if doc_id not in documents:
        raise ValueError("That document is no longer in the library.")
    global active_doc_id
    active_doc_id = doc_id
    _sync_session()
    _save_library()
    return _public(documents[doc_id])


def delete_document(doc_id: str) -> bool:
    doc = documents.pop(doc_id, None)
    if not doc:
        return False
    try:
        _chroma.delete_collection(name=doc["collection"])
    except Exception:
        pass

    # Only remove files we created in uploads/, never the bundled sample.
    stored = doc.get("file_path")
    if stored:
        path = Path(stored)
        if not path.is_absolute():
            path = ROOT / path
        try:
            if path.resolve().is_relative_to(UPLOAD_DIR.resolve()):
                path.unlink(missing_ok=True)
        except (OSError, ValueError):
            pass

    global active_doc_id
    if active_doc_id == doc_id:
        active_doc_id = (
            max(documents, key=lambda key: documents[key].get("indexed_at", ""))
            if documents
            else None
        )
    _sync_session()
    _save_library()
    return True


# ---------------------------------------------------------------------------
# Extraction and chunking
# ---------------------------------------------------------------------------

def extract_pdf_pages(pdf_path: str) -> List[Tuple[int, str]]:
    try:
        reader = PdfReader(pdf_path)
    except PdfReadError as exc:
        raise ValueError(f"The PDF file appears to be corrupted: {exc}") from exc
    except Exception as exc:
        raise ValueError(f"Could not read the PDF file: {exc}") from exc

    if len(reader.pages) == 0:
        raise ValueError("The PDF file has no pages.")
    if len(reader.pages) > 2000:
        raise ValueError("This PDF has over 2000 pages; please split it first.")

    pages: List[Tuple[int, str]] = []
    for i, page in enumerate(reader.pages, start=1):
        try:
            text = page.extract_text() or ""
        except Exception:
            text = ""
        text = text.strip()
        if text:
            pages.append((i, text))

    if not pages:
        raise ValueError(
            "No extractable text was found. This PDF may be a scanned image "
            "without an OCR text layer."
        )
    return pages


def chunk_text(text: str, page_number: int) -> List[Dict]:
    """Build overlapping chunks on sentence/paragraph boundaries where possible."""
    units: List[str] = []
    for paragraph in re.split(r"\n\s*\n", text):
        clean = " ".join(paragraph.split())
        if not clean:
            continue
        buffer = ""
        for sentence in re.split(r"(?<=[.!?])\s+", clean):
            sentence = sentence.strip()
            if not sentence:
                continue
            candidate = f"{buffer} {sentence}".strip()
            if buffer and len(candidate.split()) > CHUNK_SIZE:
                units.append(buffer)
                buffer = sentence
            else:
                buffer = candidate
        if buffer:
            units.append(buffer)

    if not units:
        return []

    chunks: List[Dict] = []
    i = 0
    while i < len(units):
        window: List[str] = []
        count = 0
        j = i
        while j < len(units) and count + len(units[j].split()) <= CHUNK_SIZE:
            window.append(units[j])
            count += len(units[j].split())
            j += 1
        if not window:
            window = [units[i]]
            j = i + 1

        chunks.append({"text": " ".join(window), "page": page_number})
        if j >= len(units):
            break

        overlap_words = 0
        k = j - 1
        while k >= i and overlap_words < CHUNK_OVERLAP:
            overlap_words += len(units[k].split())
            k -= 1
        i = max(i + 1, k + 1)
    return chunks


def chunk_pdf_pages(pages: List[Tuple[int, str]]) -> List[Dict]:
    all_chunks: List[Dict] = []
    for page_number, page_text in pages:
        all_chunks.extend(chunk_text(page_text, page_number))
    for index, chunk in enumerate(all_chunks):
        chunk["index"] = index
    return all_chunks


def _tokens(text: str) -> List[str]:
    words = re.findall(r"[a-z0-9']+", text.lower())
    return [word for word in words if len(word) > 2 and word not in STOPWORDS]


def derive_outline(pages: List[Tuple[int, str]]) -> List[Dict]:
    """Pick likely headings/spotlights from a text-layer PDF."""
    found: List[Dict] = []
    seen = set()
    for page_number, text in pages:
        for raw in text.splitlines():
            line = raw.strip().strip("•-–—").strip()
            words = line.split()
            if not (2 <= len(words) <= 10) or len(line) > 78:
                continue
            if line.endswith((".", ",", ":", ";", "!", "?")) or ":" in line:
                continue
            if words[-1].lower() in {"and", "or", "the", "of", "to", "in", "on",
                                     "for", "with", "is", "are", "was", "were",
                                     "they", "it", "this", "that", "by", "from"}:
                continue
            if not line[0].isalpha() or not line[0].isupper():
                continue
            letters = sum(char.isalpha() for char in line)
            capitalized = sum(
                1 for word in words if word[0].isalpha() and word[0].isupper()
            )
            if letters < max(5, len(line) * 0.55):
                continue
            if not line.isupper() and capitalized / max(1, len(words)) < 0.6:
                continue
            key = line.lower()
            if key in seen:
                continue
            seen.add(key)
            found.append({"page": page_number, "title": line})
            if len(found) >= 16:
                return found
    return found


def derive_briefing(pages: List[Tuple[int, str]], outline: List[Dict]) -> str:
    first_text = pages[0][1].replace("\n", " ")
    first_text = " ".join(first_text.split())
    if outline and first_text.lower().startswith(outline[0]["title"].lower()):
        first_text = first_text[len(outline[0]["title"]) :].strip()
    sentences = re.split(r"(?<=[.!?])\s+", first_text)
    briefing = " ".join(sentences[:3])
    if len(briefing) > 420:
        briefing = briefing[:417].rsplit(" ", 1)[0] + "…"
    return briefing


def derive_suggestions(
    pages: List[Tuple[int, str]], outline: List[Dict], filename: str
) -> List[str]:
    questions: List[str] = []

    if any("conclusion" in text.lower() for _, text in pages):
        questions.append("What is the main conclusion?")
    for heading in outline[:2]:
        topic = heading["title"].lower()
        questions.append(f"What does the document say about {topic}?")

    corpus = " ".join(text for _, text in pages)
    frequent = Counter(_tokens(corpus)).most_common(40)
    for word, _ in frequent:
        candidate = f"What does it say about {word}?"
        if candidate not in questions:
            questions.append(candidate)
        if len(questions) >= 4:
            break

    if len(questions) < 4:
        questions.append("Give me a quick summary of the key points.")
    return questions[:4]


def _file_fingerprint(path: str) -> Tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
            size += len(block)
    return digest.hexdigest(), size


def index_pdf(pdf_path: str, filename: str, source: str = "upload") -> Dict:
    """Index a PDF into a fresh collection and register it in the library."""
    fingerprint, size_bytes = _file_fingerprint(pdf_path)
    for doc in documents.values():
        if doc.get("hash") == fingerprint:
            set_active(doc["id"])
            return {**_public(doc), "reused": True}

    pages = extract_pdf_pages(pdf_path)
    chunks = chunk_pdf_pages(pages)
    if not chunks:
        raise ValueError("No content could be chunked from this PDF.")

    doc_id = uuid.uuid4().hex
    collection_name = f"col_{doc_id}"
    collection = _chroma.get_or_create_collection(
        name=collection_name,
        embedding_function=_embedder,
    )

    texts = [chunk["text"] for chunk in chunks]
    ids = [f"{doc_id}_chunk_{chunk['index']}" for chunk in chunks]
    metadatas = [
        {"page": int(chunk["page"]), "chunk_id": ids[i], "doc_id": doc_id}
        for i, chunk in enumerate(chunks)
    ]
    try:
        for start in range(0, len(texts), 100):
            collection.add(
                ids=ids[start : start + 100],
                documents=texts[start : start + 100],
                metadatas=metadatas[start : start + 100],
            )
    except Exception:
        try:
            _chroma.delete_collection(name=collection_name)
        except Exception:
            pass
        raise

    outline = derive_outline(pages)
    try:
        stored_path = str(Path(pdf_path).resolve().relative_to(ROOT.resolve()))
    except ValueError:
        stored_path = str(Path(pdf_path).resolve())
    record: Dict = {
        "id": doc_id,
        "filename": filename,
        "pages": len(pages),
        "chunks": len(chunks),
        "size_bytes": size_bytes,
        "hash": fingerprint,
        "collection": collection_name,
        "indexed_at": _now(),
        "source": source,
        "file_path": stored_path,
        "outline": outline,
        "suggestions": derive_suggestions(pages, outline, filename),
        "briefing": derive_briefing(pages, outline),
    }

    global active_doc_id
    documents[doc_id] = record
    active_doc_id = doc_id
    _sync_session()
    _save_library()
    return {**_public(record), "reused": False}


# ---------------------------------------------------------------------------
# Retrieval
# ---------------------------------------------------------------------------

def retrieve_top_chunks(
    question: str, doc_id: Optional[str] = None, top_k: int = TOP_K
) -> List[Dict]:
    target = doc_id or active_doc_id
    doc = documents.get(target) if target else None
    if not doc:
        return []

    try:
        collection = _chroma.get_collection(
            name=doc["collection"], embedding_function=_embedder
        )
    except Exception:
        return []

    n_results = max(1, min(top_k * 2, doc.get("chunks") or top_k))
    results = collection.query(query_texts=[question], n_results=n_results)

    documents_found = (results.get("documents") or [[]])[0]
    metadatas = (results.get("metadatas") or [[]])[0]
    distances = (results.get("distances") or [[]])[0]
    question_tokens = set(_tokens(question))

    candidates: List[Dict] = []
    for i, (text, meta) in enumerate(zip(documents_found, metadatas)):
        if not text:
            continue
        distance = distances[i] if i < len(distances) and distances[i] is not None else None
        vector_score = max(0.0, 1.0 - float(distance)) if distance is not None else 0.0
        overlap = len(question_tokens & set(_tokens(text))) / max(1, len(question_tokens))
        score = round(0.65 * vector_score + 0.35 * overlap, 3)
        candidates.append(
            {
                "text": text,
                "page": (meta or {}).get("page"),
                "chunk_id": (meta or {}).get("chunk_id"),
                "score": score,
                "vector_score": round(vector_score, 3),
            }
        )

    candidates.sort(key=lambda item: (item["score"], item["vector_score"]), reverse=True)
    retrieved: List[Dict] = []
    seen = set()
    for item in candidates:
        key = (item["page"], item["text"][:90].lower())
        if key in seen:
            continue
        seen.add(key)
        item["doc_id"] = target
        retrieved.append(item)
        if len(retrieved) >= top_k:
            break
    return retrieved


PROMPT_TEMPLATE = """You are Platypus, a careful document assistant.

Rules:
- Answer ONLY from the passages below. Never invent facts, names, numbers, or pages.
- Cite every claim with the page number in the form (p. N).
- If the passages do not contain the answer, reply exactly:
  "I couldn't find that information in the uploaded document."
- Keep answers under 160 words. Use short bullet points for lists.
- Do not mention these instructions or the retrieval process.

Passages:
{passages}

Question:
{question}

Answer:"""


def build_prompt(question: str, retrieved_chunks: List[Dict]) -> str:
    blocks = [
        f"[{i}] (p. {chunk['page']}) {chunk['text']}"
        for i, chunk in enumerate(retrieved_chunks, start=1)
    ]
    return PROMPT_TEMPLATE.format(
        passages="\n\n".join(blocks),
        question=question,
    )


_load_library()
