"""Read-only bank access via Enable Banking. Run locally, never in the Worker."""
import argparse
import hashlib
from getpass import getpass
import json
import os
import sys
from pathlib import Path
import secrets
import subprocess
from datetime import datetime, timedelta, timezone, date
from decimal import Decimal
from urllib.parse import urlencode, urlparse, parse_qs
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
import webbrowser

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
load_dotenv(ROOT / "user.env")
load_dotenv(ROOT / ".env")
DATA = Path(os.environ.get("BANK_DATA_DIR", str(Path.home() / ".bedre-oekonomi-bank")))
REDIRECT = "https://bedre-oekonomi.ulrikh87.workers.dev/bank/callback"
BASE = "https://api.enablebanking.com"
SESSION = DATA / "session.json"
MAPPING = DATA / "accounts.json"
RULES = DATA / "categories.json"


def save_json(path, value):
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    with temporary.open("w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
    try:
        temporary.chmod(0o600)
    except OSError:
        pass
    temporary.replace(path)


def read_json(path, default):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def token():
    import jwt
    app_id = os.environ.get("ENABLE_BANKING_APP_ID")
    key_path = os.environ.get("ENABLE_BANKING_KEY_FILE")
    if not app_id or not key_path:
        raise ValueError("Angiv ENABLE_BANKING_APP_ID og ENABLE_BANKING_KEY_FILE i user.env.")
    key = Path(key_path).read_text(encoding="utf-8")
    now = datetime.now(timezone.utc)
    return jwt.encode({"iss": "enablebanking.com", "aud": "api.enablebanking.com",
                       "iat": int(now.timestamp()), "exp": int((now + timedelta(minutes=10)).timestamp())},
                      key, algorithm="RS256", headers={"kid": app_id, "typ": "JWT"})


def api(path, body=None, params=None):
    url = BASE + path + ("?" + urlencode(params) if params else "")
    request = Request(url, data=json.dumps(body).encode() if body is not None else None,
                      headers={"Authorization": "Bearer " + token(), "Accept": "application/json",
                               "Content-Type": "application/json"})
    try:
        with urlopen(request, timeout=60) as response:
            return json.load(response)
    except HTTPError as exc:
        try:
            error_code = json.loads(exc.read()).get("error", "")
        except (ValueError, AttributeError):
            error_code = ""
        if not isinstance(error_code, str) or not error_code.replace("_", "").isupper() or len(error_code) > 80:
            error_code = ""
        raise ValueError(f"Enable Banking {path}: HTTP {exc.code} {error_code}".strip()) from None
    except URLError:
        raise ValueError("Kunne ikke kontakte Enable Banking.") from None


def authorize():
    banks = api("/aspsps", params={"country": "DK"})["aspsps"]
    matches = [b for b in banks if "djurslands bank" in b["name"].lower()]
    if len(matches) != 1:
        raise ValueError("Kunne ikke entydigt finde Djurslands Bank på banklisten.")
    bank = matches[0]
    state = secrets.token_urlsafe(32)
    result = api("/auth", {"access": {"balances": True, "transactions": True, "valid_until": (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()},
                           "aspsp": {"name": bank["name"], "country": "DK"},
                           "state": state, "redirect_url": REDIRECT, "psu_type": "personal"})
    print("Åbner bankens godkendelse i din browser.")
    webbrowser.open(result["url"])
    print("Efter godkendelse vises returadressen i browseren. Kopiér hele adressen hertil.")
    returned = urlparse(getpass("Returadresse (skjult): ").strip())
    expected = urlparse(REDIRECT)
    params = parse_qs(returned.query)
    if (returned.scheme, returned.netloc, returned.path) != (expected.scheme, expected.netloc, expected.path):
        raise ValueError("Forkert returadresse.")
    if not secrets.compare_digest(params.get("state", [""])[0], state):
        raise ValueError("Returadressen kunne ikke verificeres. Start igen.")
    if "code" not in params:
        raise ValueError("Godkendelsen blev afbrudt eller afvist.")
    session = api("/sessions", {"code": params["code"][0]})
    safe_accounts = []
    for a in session["accounts"]:
        identifier = (a.get("account_id") or {}).get("iban") or ""
        safe_accounts.append({"uid": a["uid"], "identification_hash": a["identification_hash"],
                              "last_four": identifier[-4:] if identifier else ""})
    save_json(SESSION, {"session_id": session["session_id"], "accounts": safe_accounts,
                        "access": session.get("access", {})})
    print(f"Godkendt: {len(session['accounts'])} konti. Kør accounts for at navngive dem.")


def account_key(account):
    return hashlib.sha256(account["identification_hash"].encode()).hexdigest()


def accounts():
    session = read_json(SESSION, {})
    if not session:
        raise ValueError("Kør authorize først.")
    mapping = read_json(MAPPING, {})
    for index, account in enumerate(session["accounts"], 1):
        key = account_key(account)
        print(f"Konto {index} (slutter på {account.get('last_four') or 'ukendt'}): {mapping.get(key, {}).get('name', 'Ikke navngivet')}")
    return session["accounts"], mapping


def configure():
    items, mapping = accounts()
    for index, account in enumerate(items, 1):
        key = account_key(account)
        name = input(f"Navn til konto {index} (tom beholder): ").strip()
        if not name:
            continue
        number = "".join(input("Kontonummer som i CSV (bruges kun til lokal hash): ").split())
        if not number:
            raise ValueError("Kontonummer mangler.")
        mapping[key] = {"name": name, "account_ref": hashlib.sha256(number.encode()).hexdigest()}
    save_json(MAPPING, mapping)
    print("Kontonavne gemt lokalt.")


def select_accounts():
    items, mapping = accounts()
    print("Vælg kun de konti, der skal importeres.")
    selected = input("Kontonumre på listen, adskilt med komma (fx 1,2): ").strip()
    try:
        indexes = {int(part.strip()) for part in selected.split(",") if part.strip()}
    except ValueError:
        raise ValueError("Brug numrene fra listen.") from None
    if not indexes or any(i < 1 or i > len(items) for i in indexes):
        raise ValueError("Vælg mindst én gyldig konto.")
    if any(not mapping.get(account_key(items[i-1]), {}).get("account_ref") for i in indexes):
        raise ValueError("Navngiv de valgte konti med configure først.")
    for i, account in enumerate(items, 1):
        key = account_key(account)
        if key in mapping:
            mapping[key]["enabled"] = i in indexes
    save_json(MAPPING, mapping)
    print(f"Valg gemt: {len(indexes)} konti. Øvrige konti springes over.")


def load_category_history():
    from collections import defaultdict
    from app.database import get_connection
    from app.schemas import BankCategory, EXCLUDED_MAIN_CATEGORY, TRANSFER_CATEGORIES
    valid = {c.value for c in BankCategory}
    history = defaultdict(set)
    with get_connection() as connection:
        rows = connection.execute(
            "SELECT merchant, amount, category, main_category FROM transactions"
        ).fetchall()
    for merchant, amount, category, main in rows:
        if category in valid and category not in TRANSFER_CATEGORIES and main != EXCLUDED_MAIN_CATEGORY:
            history[(merchant.strip().casefold(), amount > 0)].add(category)
    return history


def classify(merchant, amount, rules):
    from app.schemas import BankCategory, main_category_for
    for rule in rules.get("manual", []):
        if rule.get("contains", "").casefold() in merchant.casefold() and rule.get("contains"):
            category = BankCategory(rule["category"])
            return main_category_for(category.value), category.value
    choices = rules.get("history", {}).get((merchant.strip().casefold(), amount > 0), set())
    if len(choices) == 1:
        category = BankCategory(next(iter(choices)))
        return main_category_for(category.value), category.value
    category = BankCategory.UNCATEGORIZED
    return main_category_for(category.value), category.value


def normalize_transaction(row, account_ref, account_name, rules):
    if row.get("status") != "BOOK":
        return None
    amount_data = row["transaction_amount"]
    if amount_data["currency"] != "DKK":
        raise ValueError("En postering har en anden valuta end DKK.")
    amount = Decimal(amount_data["amount"])
    if not amount.is_finite() or amount == 0:
        raise ValueError("Ugyldigt beløb.")
    direction = row["credit_debit_indicator"]
    if direction not in ("CRDT", "DBIT"):
        raise ValueError("Ukendt fortegn.")
    amount = abs(amount) if direction == "CRDT" else -abs(amount)
    booked = date.fromisoformat(row["booking_date"])
    party = row.get("creditor" if amount < 0 else "debtor") or {}
    text = " ".join(row.get("remittance_information") or [])
    merchant = (party.get("name") or text or "Ukendt modtager").strip()
    main, category = classify(merchant, amount, rules)
    reference = row.get("entry_reference")
    if not reference:
        raise ValueError("Postering uden stabil reference. Ingen data gemmes; kræver manuel afstemning.")
    fingerprint = "eb:" + hashlib.sha256(f"enable-banking:{account_ref}:{reference}".encode()).hexdigest()
    return (merchant, amount, booked, main, category, fingerprint, account_ref, account_name)


def sync(start, apply):
    items, mapping = accounts()
    manual_rules = read_json(RULES, [])
    if not any(mapping.get(account_key(a), {}).get("enabled", False) for a in items):
        raise ValueError("Vælg konti med kommandoen select først.")
    from app.category_rules import list_rules
    saved_rules = [{"contains": r["pattern"], "category": r["category"]} for r in list_rules()]
    rules = {"manual": saved_rules + manual_rules, "history": load_category_history()}
    rows = []
    for account in items:
        config = mapping.get(account_key(account))
        if not config or not config.get("enabled", False):
            continue
        continuation = None
        seen = set()
        while True:
            params = {"date_from": start.isoformat(), "transaction_status": "BOOK"}
            if continuation:
                params["continuation_key"] = continuation
            page = api(f"/accounts/{account['uid']}/transactions", params=params)
            for raw in page.get("transactions", []):
                item = normalize_transaction(raw, config["account_ref"], config["name"], rules)
                if item:
                    rows.append(item)
            continuation = page.get("continuation_key")
            if not continuation:
                break
            if continuation in seen:
                raise ValueError("Gentaget sidehenvisning. Ingen data gemmes.")
            seen.add(continuation)
    unique = {row[5]: row for row in rows}
    print(f"Hentet {len(unique)} bogførte posteringer fra banken.")
    if not apply:
        print("Forhåndsvisning. Ingen data gemt. Brug --apply for at gemme.")
        return
    from app.database import get_connection
    inserted = skipped = review = 0
    with get_connection() as connection:
        with connection.cursor() as cursor:
            for row in unique.values():
                merchant, amount, booked, main, category, fingerprint, account_ref, account_name = row
                cursor.execute("SELECT id FROM transactions WHERE source_fingerprint = %s", (fingerprint,))
                if cursor.fetchone():
                    skipped += 1
                    continue
                # CSV and API use different fingerprints. Flag possible matches for review.
                cursor.execute("SELECT id FROM transactions WHERE (account_ref = %s OR account_ref IS NULL) AND transaction_date = %s AND amount = %s LIMIT 1",
                               (account_ref, booked, amount))
                if cursor.fetchone():
                    review += 1
                    continue
                cursor.execute("""INSERT INTO transactions
                    (merchant, amount, transaction_date, main_category, category, source_fingerprint, account_ref, account_name)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
                    ON CONFLICT (source_fingerprint) DO NOTHING RETURNING id""", row)
                if cursor.fetchone():
                    inserted += 1
                else:
                    skipped += 1
    print(f"Gemt {inserted}, kendte {skipped}, mulige CSV-dubletter til manuel kontrol {review}.")


def publish_worker_secrets():
    """Send the local bank setup to Wrangler over stdin; never write a secret file."""
    app_id = os.environ.get("ENABLE_BANKING_APP_ID")
    key_path = os.environ.get("ENABLE_BANKING_KEY_FILE")
    if not app_id or not key_path:
        raise ValueError("Angiv ENABLE_BANKING_APP_ID og ENABLE_BANKING_KEY_FILE i user.env.")
    private_key = Path(key_path).read_text(encoding="utf-8")
    session = read_json(SESSION, {})
    mapping = read_json(MAPPING, {})
    selected = []
    for account in session.get("accounts", []):
        config = mapping.get(account_key(account), {})
        if config.get("enabled"):
            if not config.get("account_ref") or not config.get("name"):
                raise ValueError("En valgt konto mangler navn eller lokal kontoidentifikation. Kør configure først.")
            selected.append({
                "uid": account["uid"],
                "account_ref": config["account_ref"],
                "name": config["name"],
            })
    if not selected:
        raise ValueError("Vælg først konti med kommandoen select.")
    secret_values = {
        "ENABLE_BANKING_APP_ID": app_id,
        "ENABLE_BANKING_PRIVATE_KEY": private_key,
        "ENABLE_BANKING_ACCOUNTS": json.dumps(selected, ensure_ascii=False),
    }
    try:
        result = subprocess.run(
            "npx wrangler secret bulk",
            cwd=ROOT,
            input=json.dumps(secret_values, ensure_ascii=False),
            text=True,
            encoding="utf-8",
            errors="replace",
            shell=True,
            capture_output=True,
            check=False,
            timeout=120,
        )
    except subprocess.TimeoutExpired:
        raise ValueError("Cloudflare svarede ikke inden for to minutter. Kontrollér Wrangler-login og prøv igen.") from None
    except OSError:
        raise ValueError("Kunne ikke starte Wrangler. Installér projektets npm-pakker først.") from None
    if result.returncode:
        # Do not echo Wrangler output: keep secret values and account metadata out of the terminal log.
        raise ValueError("Cloudflare afviste opsætningen. Kontrollér Wrangler-login og Workerens navn.")
    print(f"Bankopsætning sendt sikkert til Cloudflare for {len(selected)} valgte konti.")
    print("Wrangler aktiverede en ny Worker-version. Banknøglen blev ikke skrevet til en fil i projektet.")


def main():
    parser = argparse.ArgumentParser(description="Hent bogførte posteringer via Enable Banking")
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("authorize", "accounts", "configure", "select", "worker-secrets"):
        sub.add_parser(name)
    p = sub.add_parser("sync")
    p.add_argument("--from-date", type=date.fromisoformat, default=date.today() - timedelta(days=30))
    p.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        if args.command == "authorize":
            authorize()
        elif args.command == "accounts":
            accounts()
        elif args.command == "configure":
            configure()
        elif args.command == "select":
            select_accounts()
        elif args.command == "worker-secrets":
            publish_worker_secrets()
        else:
            sync(args.from_date, args.apply)
    except (ValueError, KeyError, OSError) as exc:
        print(f"Kunne ikke gennemføre: {exc}")
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
