from __future__ import annotations

import asyncio
import json
import re
import time
import uuid
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.config import DATA_DIR, LLM_MODEL, MAX_UPLOAD_BYTES, STATIC_DIR, UPLOAD_DIR
from app import llm, rag

app = FastAPI(title="Platypus", description="Pixel-perfect grounded PDF chat")
app.mount("/assets", StaticFiles(directory=STATIC_DIR), name="assets")


class AskBody(BaseModel):
    question: str = Field(..., min_length=1, max_length=4000)
    doc_id: Optional[str] = None


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _clean_question(question: str) -> str:
    question = question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Please enter a question.")
    if len(question.split()) > 200:
        raise HTTPException(
            status_code=400, detail="Please shorten the question to under 200 words."
        )
    return question


def _resolve_doc(doc_id: Optional[str]) -> str:
    if not doc_id:
        target = rag.active_doc_id
    else:
        target = doc_id
    if not target or not rag.get_document(target):
        raise HTTPException(status_code=400, detail="Upload and index a PDF first.")
    return target


@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
@app.get("/health")
def health():
    return {"ok": True, "service": "Platypus", "version": "2.0"}


@app.get("/api/status")
def status():
    return {
        "indexed": bool(rag.current_session.get("collection_name")),
        "document": rag.get_active_document(),
        "documents": rag.list_documents(),
        "llm_ready": llm.api_ready(),
        "llm_model": LLM_MODEL if llm.api_ready() else None,
    }


@app.get("/api/documents")
def documents():
    return {"documents": rag.list_documents()}


@app.post("/api/documents/{doc_id}/activate")
def activate(doc_id: str):
    try:
        return {"ok": True, "document": rag.set_active(doc_id)}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.delete("/api/documents/{doc_id}")
def remove(doc_id: str):
    if not rag.delete_document(doc_id):
        raise HTTPException(status_code=404, detail="Document not found.")
    return {"ok": True, "documents": rag.list_documents()}


@app.post("/api/upload")
async def upload(file: UploadFile = File(...)):
    name = Path(file.filename or "document.pdf").name
    if not name.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Please upload a PDF file.")

    declared_size = getattr(file, "size", None)
    if declared_size is not None and declared_size > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="PDFs must be under 25 MB.")

    contents = await file.read()
    if not contents:
        raise HTTPException(status_code=400, detail="The uploaded file is empty.")
    if len(contents) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="PDFs must be under 25 MB.")
    if b"%PDF" not in contents[:1024]:
        raise HTTPException(status_code=400, detail="This file does not look like a valid PDF.")

    dest = UPLOAD_DIR / f"{uuid.uuid4().hex}.pdf"
    dest.write_bytes(contents)

    try:
        info = rag.index_pdf(str(dest), filename=name)
    except ValueError as exc:
        dest.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        dest.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Indexing failed: {exc}") from exc

    return {
        "ok": True,
        **info,
        "llm_ready": llm.api_ready(),
        "documents": rag.list_documents(),
    }


@app.post("/api/sample")
def load_sample():
    sample = DATA_DIR / "sample-platypus.pdf"
    if not sample.exists():
        raise HTTPException(status_code=404, detail="Sample PDF is missing.")
    try:
        info = rag.index_pdf(str(sample), filename=sample.name, source="sample")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "ok": True,
        **info,
        "llm_ready": llm.api_ready(),
        "documents": rag.list_documents(),
    }


@app.post("/api/ask")
async def ask(body: AskBody):
    started = time.perf_counter()
    question = _clean_question(body.question)
    doc_id = _resolve_doc(body.doc_id)

    chunks = rag.retrieve_top_chunks(question, doc_id=doc_id)
    if not chunks:
        answer, used_llm = llm.NOT_FOUND, False
    elif not llm.api_ready():
        answer, used_llm = llm.extractive_fallback(question, chunks), False
    else:
        prompt = rag.build_prompt(question, chunks)
        try:
            answer, used_llm = await llm.generate_from_prompt(prompt), True
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    document = rag.get_document(doc_id) or {}
    return {
        "answer": answer,
        "sources": chunks,
        "used_llm": used_llm,
        "doc_id": doc_id,
        "elapsed_ms": round((time.perf_counter() - started) * 1000),
        "followups": [
            item for item in document.get("suggestions", []) if item.lower() != question.lower()
        ][:3],
    }


async def _typed_pieces(text: str):
    """Words with their trailing whitespace, streamed for the typewriter effect."""
    for piece in re.findall(r"\S+\s*", text):
        yield piece
        await asyncio.sleep(0.012)


@app.post("/api/ask/stream")
async def ask_stream(body: AskBody):
    question = _clean_question(body.question)
    doc_id = _resolve_doc(body.doc_id)

    async def events():
        started = time.perf_counter()
        try:
            chunks = rag.retrieve_top_chunks(question, doc_id=doc_id)
            document = rag.get_document(doc_id) or {}
            yield _sse(
                "meta",
                {
                    "sources": chunks,
                    "doc_id": doc_id,
                    "used_llm": llm.api_ready() and bool(chunks),
                    "followups": [
                        item
                        for item in document.get("suggestions", [])
                        if item.lower() != question.lower()
                    ][:3],
                },
            )

            used_llm = False
            if not chunks:
                async for piece in _typed_pieces(llm.NOT_FOUND):
                    yield _sse("delta", {"text": piece})
            elif not llm.api_ready():
                answer = llm.extractive_fallback(question, chunks)
                async for piece in _typed_pieces(answer):
                    yield _sse("delta", {"text": piece})
            else:
                used_llm = True
                prompt = rag.build_prompt(question, chunks)
                emitted = False
                try:
                    async for delta in llm.stream_from_prompt(prompt):
                        emitted = True
                        yield _sse("delta", {"text": delta})
                except Exception:
                    if emitted:
                        yield _sse(
                            "error", {"detail": "The answer stream was interrupted."}
                        )
                        return
                    try:
                        answer = await llm.generate_from_prompt(prompt)
                    except Exception as exc:
                        yield _sse("error", {"detail": str(exc)})
                        return
                    async for piece in _typed_pieces(answer):
                        yield _sse("delta", {"text": piece})

            yield _sse(
                "done",
                {
                    "used_llm": used_llm,
                    "elapsed_ms": round((time.perf_counter() - started) * 1000),
                },
            )
        except Exception as exc:
            yield _sse("error", {"detail": str(exc)})

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
