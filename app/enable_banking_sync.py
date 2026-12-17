"""Server-side, read-only Enable Banking import for Cloudflare Workers."""

import base64
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import os
import re
import time
from decimal import Decimal

from . import category_rules
from .database import get_connection
from .schemas import BankCategory, EXCLUDED_MAIN_CATEGORY, TRANSFER_CATEGORIES, main_category_for


API_BASE = "https://api.enablebanking.com"
SYNC_DAYS = 30


class EnableBankingSyncError(RuntimeError):
    pass


def _b64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _uint8(data: bytes):
    from js import Uint8Array
    from pyodide.ffi import to_js

    result = Uint8Array.new(len(data))
    result.set(to_js(list(data)))
    return result


async def _signed_token(app_id: str, private_key_pem: str) -> str:
    from js import Object, crypto
    from pyodide.ffi import to_js

    pem_body = re.sub(
        r"-----BEGIN (?:RSA )?PRIVATE KEY-----|-----END (?:RSA )?PRIVATE KEY-----|\s+",
        "",
        private_key_pem,
    )
    try:
        private_key_der = base64.b64decode(pem_body, validate=True)
    except (ValueError, TypeError) as exc:
        raise EnableBankingSyncError("Den gemte Enable Banking-nøgle kunne ikke læses.") from exc

    algorithm = to_js(
        {"name": "RSASSA-PKCS1-v1_5", "hash": "SHA-256"},
        dict_converter=Object.fromEntries,
    )
    key = await crypto.subtle.importKey(
        "pkcs8",
        _uint8(private_key_der).buffer,
        algorithm,
        False,
        to_js(["sign"]),
    )
    now = int(time.time())
    header = {"alg": "RS256", "kid": app_id, "typ": "JWT"}
    payload = {
        "iss": "enablebanking.com",
        "aud": "api.enablebanking.com",
        "iat": now,
        "exp": now + 600,
    }
    message = f"{_b64url(json.dumps(header, separators=(',', ':')).encode())}.{_b64url(json.dumps(payload, separators=(',', ':')).encode())}"
    signature = await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5", key, _uint8(message.encode("ascii")).buffer
    )
    from js import Uint8Array

    signature_bytes = bytes(Uint8Array.new(signature).to_py())
    return f"{message}.{_b64url(signature_bytes)}"


async def _api_json(path: str, token: str, params: dict | None = None, body: dict | None = None):
    from js import Object, fetch
    from pyodide.ffi import to_js

    query = ""
    if params:
        from urllib.parse import urlencode

        query = "?" + urlencode(params)
    options = {
        "method": "POST" if body is not None else "GET",
        "headers": {
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        },
    }
    if body is not None:
        options["body"] = json.dumps(body, separators=(",", ":"))
    response = await fetch(
        API_BASE + path + query,
        to_js(options, dict_converter=Object.fromEntries),
    )
    try:
        result = await response.json()
        result = result.to_py() if hasattr(result, "to_py") else result
    except Exception:
        result = {}
    if not response.ok:
        code = result.get("error", "") if isinstance(result, dict) else ""
        if not isinstance(code, str) or not re.fullmatch(r"[A-Z0-9_]{1,80}", code):
            code = ""
        suffix = f" {code}" if code else ""
        raise EnableBankingSyncError(
            f"Enable Banking svarede med HTTP {response.status}{suffix}. Kontrollér samtykket og bankforbindelsen."
        )
    return result


def _read_accounts(env) -> list[dict]:
    value = getattr(env, "ENABLE_BANKING_ACCOUNTS", None)
    if not value:
        raise EnableBankingSyncError("Der mangler valgte konti til bankhentning.")
    try:
        accounts = json.loads(value)
    except (TypeError, ValueError) as exc:
        raise EnableBankingSyncError("Serverens kontoliste kunne ikke læses.") from exc
    if not isinstance(accounts, list) or not accounts:
        raise EnableBankingSyncError("Vælg mindst én konto til automatisk bankhentning.")
    for account in accounts:
        if not all(account.get(field) for field in ("uid", "account_ref", "name")):
            raise EnableBankingSyncError("En valgt konto mangler opsætningsoplysninger.")
    return accounts


def _classified_rules_and_history():
    rules = category_rules.list_rules()
    valid_categories = {item.value for item in BankCategory}
    history: dict[tuple[str, bool], set[str]] = {}
    with get_connection() as connection:
        rows = connection.execute(
            "SELECT merchant, amount, category, main_category FROM transactions"
        ).fetchall()
    for merchant, amount, category, parent in rows:
        if (
            category in valid_categories
            and category not in TRANSFER_CATEGORIES
            and parent != EXCLUDED_MAIN_CATEGORY
        ):
            history.setdefault((merchant.strip().casefold(), amount > 0), set()).add(category)
    return rules, history


def _classify(merchant: str, amount: Decimal, rules: list[dict], history: dict) -> tuple[str, str]:
    found = category_rules.match_rule(merchant, rules)
    if found:
        return main_category_for(found), found
    previous = history.get((merchant.strip().casefold(), amount > 0), set())
    if len(previous) == 1:
        category = next(iter(previous))
        return main_category_for(category), category
    category = BankCategory.UNCATEGORIZED.value
    return main_category_for(category), category


def _normalize(raw: dict, account: dict, rules: list[dict], history: dict) -> tuple | None:
    if raw.get("status") != "BOOK":
        return None
    amount_data = raw.get("transaction_amount") or {}
    if amount_data.get("currency") != "DKK":
        raise EnableBankingSyncError("En bogført postering har en anden valuta end DKK; importen blev afbrudt uden at gemme.")
    try:
        amount = Decimal(amount_data["amount"])
        booked = date.fromisoformat(raw["booking_date"])
    except (KeyError, TypeError, ValueError, ArithmeticError) as exc:
        raise EnableBankingSyncError("En bogført postering fra banken havde ugyldige data.") from exc
    if not amount.is_finite() or amount == 0:
        raise EnableBankingSyncError("En bogført postering havde et ugyldigt beløb.")
    direction = raw.get("credit_debit_indicator")
    if direction not in ("CRDT", "DBIT"):
        raise EnableBankingSyncError("En bogført postering manglede et gyldigt fortegn.")
    amount = abs(amount) if direction == "CRDT" else -abs(amount)
    party = raw.get("creditor" if amount < 0 else "debtor") or {}
    remittance = raw.get("remittance_information") or []
    text = " ".join(remittance) if isinstance(remittance, list) else str(remittance)
    merchant = (party.get("name") or text or "Ukendt modtager").strip()
    main_category, category = _classify(merchant, amount, rules, history)
    reference = raw.get("entry_reference")
    if not reference:
        raise EnableBankingSyncError("Banken returnerede en postering uden stabil reference; intet blev gemt.")
    fingerprint = "eb:" + hashlib.sha256(
        f"enable-banking:{account['account_ref']}:{reference}".encode()
    ).hexdigest()
    return (
        merchant,
        amount,
        booked,
        main_category,
        category,
        fingerprint,
        account["account_ref"],
        account["name"],
    )


async def sync_enable_banking(env) -> dict:
    app_id = getattr(env, "ENABLE_BANKING_APP_ID", None)
    private_key = getattr(env, "ENABLE_BANKING_PRIVATE_KEY", None)
    if not app_id or not private_key:
        raise EnableBankingSyncError("Enable Banking er ikke sat op som hemmelighed på Worker’en endnu.")
    accounts = _read_accounts(env)
    token = await _signed_token(app_id, private_key)
    rules, history = _classified_rules_and_history()
    start_date = (datetime.now(timezone.utc).date() - timedelta(days=SYNC_DAYS)).isoformat()
    rows = []
    for account in accounts:
        continuation = None
        seen: set[str] = set()
        while True:
            params = {"date_from": start_date, "transaction_status": "BOOK"}
            if continuation:
                params["continuation_key"] = continuation
            page = await _api_json(
                f"/accounts/{account['uid']}/transactions", token, params=params
            )
            for raw in page.get("transactions", []):
                normalized = _normalize(raw, account, rules, history)
                if normalized:
                    rows.append(normalized)
            continuation = page.get("continuation_key")
            if not continuation:
                break
            if continuation in seen:
                raise EnableBankingSyncError("Bankens sidehenvisning gentog sig; ingen data blev gemt.")
            seen.add(continuation)

    unique = {row[5]: row for row in rows}
    inserted = known = review = 0
    with get_connection() as connection:
        for row in unique.values():
            merchant, amount, booked, parent, category, fingerprint, account_ref, account_name = row
            if connection.execute(
                "SELECT id FROM transactions WHERE source_fingerprint = %s", (fingerprint,)
            ).fetchone():
                known += 1
                continue
            # CSV and bank API fingerprints differ; keep likely matches for manual review.
            if connection.execute(
                "SELECT id FROM transactions WHERE (account_ref = %s OR account_ref IS NULL) "
                "AND transaction_date = %s AND amount = %s LIMIT 1",
                (account_ref, booked, amount),
            ).fetchone():
                review += 1
                continue
            saved = connection.execute(
                "INSERT INTO transactions "
                "(merchant, amount, transaction_date, main_category, category, source_fingerprint, account_ref, account_name) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s) "
                "ON CONFLICT (source_fingerprint) DO NOTHING RETURNING id",
                row,
            ).fetchone()
            if saved:
                inserted += 1
            else:
                known += 1
    return {
        "fetched": len(unique),
        "inserted": inserted,
        "known": known,
        "review": review,
        "from_date": start_date,
        "synced_at": datetime.now(timezone.utc).isoformat(),
    }


def should_sync_at_copenhagen_hour(timestamp_ms: int, wanted_hours: set[int] | None = None) -> bool:
    """Cloudflare Cron uses UTC; apply Denmark's CET/CEST switch without tzdata."""
    from calendar import monthrange

    instant = datetime.fromtimestamp(timestamp_ms / 1000, tz=timezone.utc)
    wanted_hours = wanted_hours or {7, 12, 15}

    def last_sunday(month: int) -> date:
        final_day = monthrange(instant.year, month)[1]
        final_date = date(instant.year, month, final_day)
        return final_date - timedelta(days=(final_date.weekday() + 1) % 7)

    summer_time_start = datetime.combine(last_sunday(3), datetime.min.time(), timezone.utc).replace(hour=1)
    summer_time_end = datetime.combine(last_sunday(10), datetime.min.time(), timezone.utc).replace(hour=1)
    offset = 2 if summer_time_start <= instant < summer_time_end else 1
    return (instant.hour + offset) in wanted_hours
