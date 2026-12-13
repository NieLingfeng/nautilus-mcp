"""LangGraph / 任意 Python agent 的记忆适配（HTTP）。"""
import requests

BASE = "http://127.0.0.1:8787"
HEADERS = {"Authorization": "Bearer secret"}

def memory_context(query: str, max_chars: int = 2000) -> str:
    r = requests.post(f"{BASE}/context", json={"query": query, "maxChars": max_chars}, headers=HEADERS, timeout=10)
    r.raise_for_status()
    return r.json().get("text", "")

def memory_save(text: str, source: str = "user", **kwargs) -> dict:
    r = requests.post(f"{BASE}/memory/save", json={"text": text, "source": source, **kwargs}, headers=HEADERS, timeout=10)
    r.raise_for_status()
    return r.json()

# 在构造 system prompt 时：
# memory = memory_context(user_query)
# system = memory + "\n\n" + base_system
