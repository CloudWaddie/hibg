#!/usr/bin/env python3
"""
Have I Been Gagged? canary monitor.

For every provider in config/providers.json this fetches the published canary,
checks that each expected statement is still on the page word for word, reads
the date the canary carries (if any) and writes the results under data/.

Pages behind a browser challenge are fetched through FlareSolverr when
FLARESOLVERR_URL is set; everything else is fetched directly.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import html
import json
import os
import re
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT_DIR / "config" / "providers.json"
DATA_DIR = ROOT_DIR / "data"
MAX_HISTORY_ENTRIES = 365
# An overdue canary this far past its due date is reported as lapsed instead.
LAPSED_AFTER_DAYS = 365

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Cache-Control": "no-cache",
}

CHALLENGE_MARKERS = (
    "just a moment...",
    "cf-browser-verification",
    "challenge-platform",
    "attention required! | cloudflare",
)

DATE_FORMATS = ("%Y-%m-%d", "%d-%m-%Y", "%B %d %Y", "%b %d %Y", "%d %B %Y", "%d %b %Y", "%Y")


# --------------------------------------------------------------------- text

def normalize(value: str) -> str:
    text = html.unescape(value).replace("\u00a0", " ")
    text = text.replace("\u2018", "'").replace("\u2019", "'")
    text = text.replace("\u201c", '"').replace("\u201d", '"')
    return re.sub(r"\s+", " ", text).strip()


def to_lines(body: str) -> str:
    """Page body as plain text with line breaks kept."""
    if re.search(r"<(html|body|div|pre|p)\b", body, re.I):
        body = re.sub(r"<!--[\s\S]*?-->", "", body)
        body = re.sub(r"<(script|style|noscript|svg)\b[\s\S]*?</\1>", "", body, flags=re.I)
        body = re.sub(r"<[^>]+>", "\n", body)
        body = html.unescape(body)
    lines = (line.strip() for line in body.replace("\r", "").split("\n"))
    return "\n".join(line for line in lines if line)


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def parse_date(raw: str) -> date | None:
    cleaned = re.sub(r"(?<=\d)(st|nd|rd|th)\b", "", raw).replace(",", " ")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    for fmt in DATE_FORMATS:
        try:
            return datetime.strptime(cleaned, fmt).date()
        except ValueError:
            continue
    return None


def pgp_signature_date(text: str) -> date | None:
    """Creation time stored inside the first armored OpenPGP signature."""
    match = re.search(r"BEGIN PGP SIGNATURE-+\n([\s\S]*?)\n-+END PGP SIGNATURE", text)
    if not match:
        return None
    b64 = "".join(
        line
        for line in match.group(1).split("\n")
        if re.fullmatch(r"[A-Za-z0-9+/]+=*", line) and not line.startswith("=")
    )
    try:
        raw = base64.b64decode(b64 + "=" * (-len(b64) % 4))
        first = raw[0]
        if first & 0x40:  # new packet format
            length = raw[1]
            start = 2 if length < 192 else 3 if length < 224 else 6
        else:
            start = 1 + (1, 2, 4)[first & 3]
        body = raw[start:]
        stamp = None
        if body[0] == 3:
            stamp = int.from_bytes(body[3:7], "big")
        elif body[0] in (4, 5, 6):
            width = 2 if body[0] < 6 else 4
            end = 4 + width + int.from_bytes(body[4 : 4 + width], "big")
            pos = 4 + width
            while pos < end:
                size = body[pos]
                pos += 1
                if 192 <= size < 255:
                    size = ((size - 192) << 8) + body[pos] + 192
                    pos += 1
                elif size == 255:
                    size = int.from_bytes(body[pos : pos + 4], "big")
                    pos += 4
                if body[pos] & 0x7F == 2:
                    stamp = int.from_bytes(body[pos + 1 : pos + 5], "big")
                    break
                pos += size
        if stamp:
            return datetime.fromtimestamp(stamp, timezone.utc).date()
    except (IndexError, ValueError):
        pass
    return None


# -------------------------------------------------------------------- fetch

def fetch_direct(url: str, timeout: int = 30) -> dict[str, Any]:
    req = urllib.request.Request(url, headers=HEADERS)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return {
                "http_status": resp.status,
                "body": resp.read().decode("utf-8", errors="replace"),
                "last_modified": resp.headers.get("Last-Modified"),
                "method": "direct",
                "error": None,
            }
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")
        except Exception:
            pass
        return {"http_status": exc.code, "body": body, "last_modified": None,
                "method": "direct", "error": f"HTTP {exc.code}"}
    except Exception as exc:
        reason = getattr(exc, "reason", exc)
        return {"http_status": 0, "body": "", "last_modified": None,
                "method": "direct", "error": str(reason)[:200]}


def fetch_flaresolverr(url: str, endpoint: str, timeout: int = 60) -> dict[str, Any]:
    payload = json.dumps({"cmd": "request.get", "url": url, "maxTimeout": timeout * 1000}).encode()
    req = urllib.request.Request(endpoint, data=payload, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout + 15) as resp:
            reply = json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception as exc:
        return {"http_status": 0, "body": "", "last_modified": None,
                "method": "flaresolverr", "error": f"FlareSolverr: {str(exc)[:160]}"}
    if reply.get("status") != "ok" or "solution" not in reply:
        return {"http_status": 0, "body": "", "last_modified": None,
                "method": "flaresolverr", "error": f"FlareSolverr: {str(reply.get('message'))[:160]}"}
    sol = reply["solution"]
    headers = {k.lower(): v for k, v in (sol.get("headers") or {}).items()}
    return {
        "http_status": int(sol.get("status") or 0),
        "body": sol.get("response") or "",
        "last_modified": headers.get("last-modified"),
        "method": "flaresolverr",
        "error": None,
    }


def is_blocked(res: dict[str, Any]) -> bool:
    if res["http_status"] not in (403, 429, 503):
        return False
    lower = res["body"].lower()
    return res["http_status"] == 403 or any(m in lower for m in CHALLENGE_MARKERS)


def fetch(url: str, prefer_solver: bool, solver: str | None) -> dict[str, Any]:
    """Direct first unless the provider is known to need the solver; fall back either way."""
    order = ["solver", "direct"] if prefer_solver and solver else ["direct", "solver"]
    res: dict[str, Any] | None = None
    for how in order:
        if how == "solver":
            if not solver:
                continue
            attempt = fetch_flaresolverr(url, solver)
        else:
            attempt = fetch_direct(url)
        if attempt["http_status"] == 200 and attempt["body"]:
            return attempt
        if res is None or (how == "direct" and not is_blocked(attempt)):
            res = attempt
        if how == "direct" and not is_blocked(attempt) and attempt["http_status"]:
            break  # a real answer such as 404; the solver would not change it
    assert res is not None
    return res


def resolve_url(provider: dict[str, Any], solver: str | None) -> tuple[str, str | None]:
    """Some projects publish each canary as a new file; find the newest one."""
    latest = provider.get("latest_from")
    if not latest:
        return provider["canary_url"], None
    res = fetch(latest["index_url"], False, solver)
    if res["http_status"] != 200:
        return latest["index_url"], res["error"] or f"HTTP {res['http_status']}"
    names = sorted(set(re.findall(latest["pattern"], res["body"])))
    if not names:
        return latest["index_url"], "No canary file listed on the index page."
    return latest["url_template"].replace("{match}", names[-1]), None


# ----------------------------------------------------------------- evaluate

def evaluate(provider: dict[str, Any], solver: str | None, now: datetime) -> tuple[dict[str, Any], str]:
    # A statement is a string, or {"text", "under"} when it is a list item under a lead-in clause.
    entries = [s if isinstance(s, dict) else {"text": s} for s in provider["statements"]]
    expected = [normalize(e["text"]) for e in entries]
    under = {normalize(e["text"]): e["under"] for e in entries if e.get("under")}

    def statement(text: str, state: str) -> dict[str, Any]:
        out = {"text": text, "state": state}
        if text in under:
            out["under"] = under[text]
        return out

    result: dict[str, Any] = {
        "checked_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "date": now.strftime("%Y-%m-%d"),
        "status": "unreachable",
        "reason": None,
        "source_url": provider["canary_url"],
        "http_status": 0,
        "fetch_method": None,
        "last_modified": None,
        "statements": [statement(s, "unknown") for s in expected],
        "matched_count": 0,
        "expected_count": len(expected),
        "canary_date": None,
        "age_days": None,
        "due_date": None,
        "days_overdue": None,
        "signed": None,
        "text_sha256": None,
    }

    url, problem = resolve_url(provider, solver)
    result["source_url"] = url
    if problem:
        result["reason"] = problem
        return result, ""

    res = fetch(url, bool(provider.get("use_flaresolverr")), solver)
    result.update(http_status=res["http_status"], fetch_method=res["method"],
                  last_modified=res["last_modified"])
    if res["http_status"] != 200 or not res["body"]:
        result["reason"] = res["error"] or f"HTTP {res['http_status']}"
        return result, ""

    lines = to_lines(res["body"])
    flat = normalize(lines)

    found = [s for s in expected if s in flat]
    result["statements"] = [statement(s, "present" if s in found else "missing") for s in expected]
    result["matched_count"] = len(found)
    result["signed"] = bool(re.search(r"BEGIN PGP (SIGNED MESSAGE|SIGNATURE)", flat))
    result["text_sha256"] = sha256("\n".join(found)) if found else None

    rule = provider.get("date")
    canary_date: date | None = None
    date_problem = None
    if rule:
        if rule.get("source") == "pgp_signature":
            canary_date = pgp_signature_date(lines)
        else:
            match = re.search(rule["regex"], flat)
            canary_date = parse_date(match.group(1)) if match else None
        if canary_date is None:
            date_problem = "The canary's date could not be read from the page."
        else:
            result["canary_date"] = canary_date.isoformat()
            result["age_days"] = (now.date() - canary_date).days
            if rule.get("precision") == "year":
                result["canary_date"] = str(canary_date.year)
                result["age_days"] = None
                overdue = canary_date.year < now.year
                due = date(canary_date.year + 1, 1, 1)
                lapsed = canary_date.year < now.year - 1
            else:
                overdue = result["age_days"] > rule["max_age_days"]
                due = canary_date + timedelta(days=rule.get("interval_days", rule["max_age_days"]))
                lapsed = result["age_days"] > rule["max_age_days"] + LAPSED_AFTER_DAYS

            # When the next canary was expected, going by the provider's own schedule.
            result["due_date"] = due.isoformat()
            result["days_overdue"] = max(0, (now.date() - due).days)

    missing = len(expected) - len(found)
    if missing:
        result["status"] = "changed"
        result["reason"] = f"{missing} of {len(expected)} statements not found on the page."
    elif date_problem:
        result["status"] = "changed"
        result["reason"] = date_problem
    elif rule and lapsed:
        result["status"] = "lapsed"
        result["reason"] = "All statements are present, but the canary is more than a year past its stated update interval."
    elif rule and overdue:
        result["status"] = "overdue"
        result["reason"] = "All statements are present, but the canary is older than its stated update interval."
    else:
        result["status"] = "intact"
        result["reason"] = f"All {len(expected)} statements found word for word."
    return result, lines


# ------------------------------------------------------------------ archive

def public_provider(provider: dict[str, Any]) -> dict[str, Any]:
    keys = ("id", "name", "category", "website", "canary_url", "schedule", "notes")
    out = {k: provider.get(k) for k in keys}
    rule = provider.get("date") or {}
    out["max_age_days"] = rule.get("max_age_days")
    out["date_source"] = (
        None if not rule else "pgp_signature" if rule.get("source") == "pgp_signature" else "page_text"
    )
    return out


def archive(provider: dict[str, Any], result: dict[str, Any], text: str) -> dict[str, Any]:
    pdir = DATA_DIR / "providers" / provider["id"]
    (pdir / "snapshots").mkdir(parents=True, exist_ok=True)
    record_path = pdir / "record.json"

    history: list[dict[str, Any]] = []
    if record_path.exists():
        try:
            history = json.loads(record_path.read_text(encoding="utf-8")).get("history", [])
        except json.JSONDecodeError:
            history = []

    entry = {
        "date": result["date"],
        "checked_at": result["checked_at"],
        "status": result["status"],
        "matched_count": result["matched_count"],
        "expected_count": result["expected_count"],
        "canary_date": result["canary_date"],
        "missing": [s["text"] for s in result["statements"] if s["state"] == "missing"],
    }
    history = [h for h in history if h["date"] != entry["date"]]
    previous = history[-1] if history else None
    history = (history + [entry])[-MAX_HISTORY_ENTRIES:]

    # Keep the page text whenever the outcome differs from the previous day.
    differs = previous is None or any(
        previous.get(k) != entry[k] for k in ("status", "canary_date", "missing")
    )
    if text and differs:
        (pdir / "snapshots" / f"{result['date']}.txt").write_text(text + "\n", encoding="utf-8")

    record = {
        "provider": public_provider(provider),
        "latest": result,
        "first_checked": history[0]["date"],
        "total_checks": len(history),
        "history": history,
    }
    record_path.write_text(json.dumps(record, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return record


def run(solver: str | None, only: list[str] | None) -> int:
    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    providers = [p for p in config["providers"] if not only or p["id"] in only]
    now = datetime.now(timezone.utc)

    def work(provider: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
        result, text = evaluate(provider, solver, now)
        return provider, result, text

    with ThreadPoolExecutor(max_workers=6) as pool:
        outcomes = list(pool.map(work, providers))

    rows = []
    for provider, result, text in outcomes:
        archive(provider, result, text)
        rows.append({
            "id": provider["id"],
            "name": provider["name"],
            "category": provider["category"],
            "status": result["status"],
            "matched_count": result["matched_count"],
            "expected_count": result["expected_count"],
            "canary_date": result["canary_date"],
            "age_days": result["age_days"],
            "due_date": result["due_date"],
            "days_overdue": result["days_overdue"],
            "schedule": provider.get("schedule"),
        })
        print(f"{provider['id']:<14} {result['status']:<12} {result['matched_count']}/{result['expected_count']}"
              f"  date={result['canary_date']}  via={result['fetch_method']}  {result['reason']}")

    if not only:
        counts: dict[str, int] = {}
        for row in rows:
            counts[row["status"]] = counts.get(row["status"], 0) + 1
        summary = {
            "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "counts": counts,
            "providers": rows,
        }
        (DATA_DIR / "summary.json").write_text(
            json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Check the configured warrant canaries.")
    ap.add_argument("--flaresolverr-url", default=os.environ.get("FLARESOLVERR_URL"))
    ap.add_argument("--only", nargs="*", help="Provider ids to check (summary.json is left alone).")
    args = ap.parse_args()
    return run(args.flaresolverr_url or None, args.only)


if __name__ == "__main__":
    sys.exit(main())
