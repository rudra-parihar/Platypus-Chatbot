"""LLM fetch slot: OpenAI-compatible chat completions, with a grounded offline fallback."""

from __future__ import annotations

import json
import re
from typing import AsyncIterator, List

import httpx

from app.config import LLM_API_KEY, LLM_BASE_URL, LLM_MODEL

NOT_FOUND = "I couldn't find that information in the uploaded document."

STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "by", "can", "could", "do",
    "does", "for", "from", "how", "in", "is", "it", "its", "of", "on", "or",
    "that", "the", "their", "this", "to", "was", "were", "what", "when",
    "where", "which", "who", "why", "with", "you", "your", "about", "tell",
    "give", "please", "would", "document", "pdf", "file", "say", "says",
}


def api_ready() -> bool:
    return bool(LLM_API_KEY)


def _words(text: str) -> set[str]:
    return {
        word
        for word in re.findall(r"[a-z0-9]+", text.lower())
        if len(word) > 2 and word not in STOPWORDS
    }


def extractive_fallback(question: str, chunks: List[dict]) -> str:
    """No API key? Build a short, page-cited answer from the best sentences."""
    if not chunks:
        return NOT_FOUND

    question_words = _words(question)
    candidates: List[tuple[float, int, int, int, str, int]] = []
    for rank, chunk in enumerate(chunks[:5]):
        page = chunk.get("page", "?")
        sentences = re.split(r"(?<=[.!?])\s+", (chunk.get("text") or "").strip())
        for sentence in sentences[:8]:
            sentence = sentence.strip()
            if len(sentence.split()) < 5:
                continue
            words = _words(sentence)
            hits = len(words & question_words)
            overlap = hits / max(1, len(question_words))
            score = overlap + (chunk.get("score") or 0) * 0.25 - rank * 0.02
            candidates.append((score, hits, rank, len(sentence), sentence, page))

    relevant = [item for item in candidates if item[1] > 0]
    candidates = relevant or candidates
    if not candidates:
        return NOT_FOUND

    candidates.sort(key=lambda item: (item[0], -item[3]), reverse=True)
    selected: List[tuple[str, int]] = []
    used_pages: set[int] = set()
    for _, _, _, _, sentence, page in candidates:
        key = sentence[:60].lower()
        if any(key == prior[:60].lower() for prior, _ in selected):
            continue
        if page in used_pages and len(selected) >= 2:
            continue
        selected.append((sentence, page))
        used_pages.add(page)
        if len(selected) == 3:
            break

    bullets = "\n".join(f"- {sentence} (p. {page})" for sentence, page in selected)
    return (
        "Here are the closest passages I found in the document. "
        "Add an LLM API key for a written answer.\n\n" + bullets
    )


def _request_payload(prompt: str, stream: bool = False) -> dict:
    return {
        "model": LLM_MODEL,
        "messages": [
            {
                "role": "system",
                "content": (
                    "You answer strictly from provided document passages. "
                    "Cite pages as (p. N). If the passages are insufficient, "
                    "say you couldn't find the information."
                ),
            },
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.15,
        "max_tokens": 640,
        "stream": stream,
    }


def _headers() -> dict:
    return {
        "Authorization": f"Bearer {LLM_API_KEY}",
        "Content-Type": "application/json",
    }


async def generate_from_prompt(prompt: str) -> str:
    """Call the OpenAI-compatible chat endpoint. This is the only network LLM hop."""
    url = f"{LLM_BASE_URL}/chat/completions"
    async with httpx.AsyncClient(timeout=60.0) as client:
        response = await client.post(url, headers=_headers(), json=_request_payload(prompt))
        try:
            data = response.json()
        except Exception as exc:
            raise RuntimeError(
                f"LLM API returned non-JSON ({response.status_code}): {exc}"
            ) from exc

        if response.status_code >= 400:
            detail = data.get("error", data) if isinstance(data, dict) else data
            raise RuntimeError(f"LLM API error {response.status_code}: {detail}")

        choices = data.get("choices") or []
        if not choices:
            raise RuntimeError(f"LLM API returned no choices: {data}")
        text = ((choices[0].get("message") or {}).get("content") or "").strip()
        return text or NOT_FOUND


async def stream_from_prompt(prompt: str) -> AsyncIterator[str]:
    """Yield text deltas from an SSE chat-completions stream."""
    url = f"{LLM_BASE_URL}/chat/completions"
    async with httpx.AsyncClient(timeout=None) as client:
        async with client.stream(
            "POST", url, headers=_headers(), json=_request_payload(prompt, stream=True)
        ) as response:
            if response.status_code >= 400:
                body = await response.aread()
                raise RuntimeError(
                    f"LLM API error {response.status_code}: {body[:400].decode('utf-8', 'replace')}"
                )
            async for line in response.aiter_lines():
                if not line.startswith("data:"):
                    continue
                payload = line[5:].strip()
                if not payload or payload == "[DONE]":
                    continue
                try:
                    event = json.loads(payload)
                except json.JSONDecodeError:
                    continue
                choices = event.get("choices") or []
                if not choices:
                    continue
                delta = (choices[0].get("delta") or {}).get("content") or ""
                if delta:
                    yield delta
