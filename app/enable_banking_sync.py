"""Server-side, read-only Enable Banking import for Cloudflare Workers."""

import asyncio
import base64
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import os
import re
import time
from decimal import Decimal

from . import category_rules, bank_balances
from .bank_duplicates import ensure_duplicate_table, queue_duplicate
from .database import get_connection
from .schemas import BankCategory, EXCLUDED_MAIN_CATEGORY, TRANSFER_CATEGORIES, main_category_for


API_BASE = "https://api.enablebanking.com"
SYNC_DAYS = 2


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
    for attempt in range(4):
        try:
            response = await fetch(
                API_BASE + path + query,
                to_js(options, dict_converter=Object.fromEntries),
            )
        except Exception as exc:
            if attempt == 3:
                raise EnableBankingSyncError("Forbindelsen til banken mislykkedes efter fire forsøg.") from exc
            await asyncio.sleep(2 ** attempt)
            continue
        if response.status not in (408, 429, 500, 502, 503, 504) or attempt == 3:
            break
        retry_after = response.headers.get("Retry-After")
        delay = min(30, max(2 ** attempt, int(retry_after))) if retry_after and str(retry_after).isdigit() else 2 ** attempt
        await asyncio.sleep(delay)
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


async def sync_enable_banking(env, days: int = SYNC_DAYS, as_of: date | None = None) -> dict:
    started = time.monotonic()
    timings = {}
    required = ("ENABLE_BANKING_APP_ID", "ENABLE_BANKING_PRIVATE_KEY")
    values = {name: getattr(env, name, None) for name in required}
    missing = [name for name, value in values.items() if not value]
    if missing:
        # Report binding names only; never include secret values in errors or logs.
        raise EnableBankingSyncError(
            "Worker’en kan ikke læse hemmelighed(er): " + ", ".join(missing) + "."
        )
    app_id = values["ENABLE_BANKING_APP_ID"]
    private_key = values["ENABLE_BANKING_PRIVATE_KEY"]
    accounts = _read_accounts(env)
    token = await _signed_token(app_id, private_key)
    timings["godkendelse"] = round(time.monotonic() - started, 2)
    stage = time.monotonic()
    rules, history = _classified_rules_and_history()
    timings["kategoriregler og historik"] = round(time.monotonic() - stage, 2)
    if days not in (2, 7, 30):
        raise ValueError("Bankperioden skal være 2, 7 eller 30 dage.")
    end_date = as_of or copenhagen_datetime(int(time.time() * 1000)).date()
    start_date = (end_date - timedelta(days=days - 1)).isoformat()
    # Limit concurrent bank requests to avoid overwhelming the provider.
    semaphore = asyncio.Semaphore(3)

    async def fetch_account(account):
        account_rows = []
        continuation = None
        seen: set[str] = set()
        async with semaphore:
            while True:
                params = {"date_from": start_date, "date_to": end_date.isoformat(), "transaction_status": "BOOK"}
                if continuation:
                    params["continuation_key"] = continuation
                page = await _api_json(
                    f"/accounts/{account['uid']}/transactions", token, params=params
                )
                for raw in page.get("transactions", []):
                    normalized = _normalize(raw, account, rules, history)
                    if normalized:
                        account_rows.append(normalized)
                continuation = page.get("continuation_key")
                if not continuation:
                    break
                if continuation in seen:
                    raise EnableBankingSyncError("Bankens sidehenvisning gentog sig; ingen data blev gemt.")
                seen.add(continuation)
        return account_rows

    # Wait for every account before writing anything, including when one fails.
    stage = time.monotonic()
    pages = await asyncio.gather(*(fetch_account(account) for account in accounts), return_exceptions=True)
    for page in pages:
        if isinstance(page, BaseException):
            raise page
    timings["hentning fra banken"] = round(time.monotonic() - stage, 2)
    stage = time.monotonic()
    unique = {row[5]: row for page in pages for row in page}
    inserted = known = review = 0
    if unique:
        with get_connection() as connection:
            fingerprints = list(unique)
            existing = {
                row[0] for row in connection.execute(
                    "SELECT source_fingerprint FROM transactions WHERE source_fingerprint = ANY(%s)",
                    (fingerprints,),
                ).fetchall()
            }
            # Preserve the date/amount duplicate check for existing transactions.
            candidates = [row for key, row in unique.items() if key not in existing]
            known = len(existing)
            ensure_duplicate_table(connection)
            legacy = {}
            pending = {item[0] for item in connection.execute(
                "SELECT fingerprint FROM bank_duplicate_reviews WHERE fingerprint = ANY(%s)",
                (fingerprints,),
            ).fetchall()}
            if candidates:
                dates = [row[2] for row in candidates]
                matches = connection.execute(
                    "SELECT account_ref, transaction_date, amount, id FROM transactions "
                    "WHERE transaction_date >= %s AND transaction_date <= %s",
                    (min(dates), max(dates)),
                ).fetchall()
                legacy = {(row[0], row[1], row[2]): row[3] for row in matches}
            to_insert = []
            waiting = []
            first_in_batch = {}
            for row in candidates:
                _, amount, booked, _, _, fingerprint, account_ref, _ = row
                if fingerprint in pending:
                    continue
                key = (account_ref, booked, amount)
                existing_id = legacy.get(key) or legacy.get((None, booked, amount))
                if existing_id:
                    queue_duplicate(connection, row, existing_id)
                    review += 1
                elif key in first_in_batch:
                    waiting.append((row, first_in_batch[key]))
                else:
                    first_in_batch[key] = fingerprint
                    to_insert.append(row)
            saved_ids = {}
            for offset in range(0, len(to_insert), 100):
                batch = to_insert[offset:offset + 100]
                placeholders = ",".join(["(%s,%s,%s,%s,%s,%s,%s,%s)"] * len(batch))
                saved = connection.execute(
                    "INSERT INTO transactions "
                    "(merchant, amount, transaction_date, main_category, category, source_fingerprint, account_ref, account_name) "
                    f"VALUES {placeholders} ON CONFLICT (source_fingerprint) DO NOTHING RETURNING id, source_fingerprint",
                    tuple(value for row in batch for value in row),
                ).fetchall()
                saved_ids.update({fingerprint: ident for ident, fingerprint in saved})
                inserted += len(saved)
                known += len(batch) - len(saved)
            if waiting:
                missing_ids = list({fingerprint for _, fingerprint in waiting if fingerprint not in saved_ids})
                if missing_ids:
                    saved_ids.update({fingerprint: ident for ident, fingerprint in connection.execute(
                        "SELECT id, source_fingerprint FROM transactions WHERE source_fingerprint = ANY(%s)",
                        (missing_ids,),
                    ).fetchall()})
                for row, fingerprint in waiting:
                    if fingerprint in saved_ids:
                        queue_duplicate(connection, row, saved_ids[fingerprint])
                        review += 1
    timings["lagring af posteringer"] = round(time.monotonic() - stage, 2)
    stage = time.monotonic()
    async def fetch_balance(account):
        if account['name'].strip().casefold() not in bank_balances.LIMITS:
            return None
        try:
            async with semaphore:
                data = await _api_json(f"/accounts/{account['uid']}/balances", token)
            selected = bank_balances.select_balance(data.get('balances', []))
            return account, selected, None if selected else 'Ingen brugbar DKK-saldo'
        except Exception as exc:
            return account, None, type(exc).__name__

    balances = [item for item in await asyncio.gather(*(fetch_balance(a) for a in accounts)) if item]
    if balances:
        bank_balances.save_balances(balances)
    timings["saldi"] = round(time.monotonic() - stage, 2)
    timings["samlet server"] = round(time.monotonic() - started, 2)
    return {
        "timings": timings,
        "fetched": len(unique),
        "inserted": inserted,
        "known": known,
        "review": review,
        "from_date": start_date,
        "to_date": end_date.isoformat(),
        "synced_at": datetime.now(timezone.utc).isoformat(),
    }


def copenhagen_datetime(timestamp_ms: int) -> datetime:
    """Convert a Cloudflare UTC timestamp to Danish local time."""
    from calendar import monthrange

    instant = datetime.fromtimestamp(timestamp_ms / 1000, tz=timezone.utc)

    def last_sunday(month: int) -> date:
        final_date = date(instant.year, month, monthrange(instant.year, month)[1])
        return final_date - timedelta(days=(final_date.weekday() + 1) % 7)

    summer_start = datetime.combine(last_sunday(3), datetime.min.time(), timezone.utc).replace(hour=1)
    summer_end = datetime.combine(last_sunday(10), datetime.min.time(), timezone.utc).replace(hour=1)
    offset = 2 if summer_start <= instant < summer_end else 1
    return instant.astimezone(timezone(timedelta(hours=offset)))


def should_sync_at_copenhagen_hour(timestamp_ms: int, wanted_hours: set[int] | None = None) -> bool:
    hours = set(range(6, 19)) if wanted_hours is None else wanted_hours
    return copenhagen_datetime(timestamp_ms).hour in hours


def scheduled_sync_days(timestamp_ms: int) -> int:
    local = copenhagen_datetime(timestamp_ms)
    if local.hour == 6:
        return 30 if local.weekday() == 0 else 7
    return 2
