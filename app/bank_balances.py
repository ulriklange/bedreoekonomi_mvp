"""Read and store selected bank balances for the dashboard."""
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

from .database import get_connection

LIMITS = {"budget": Decimal("-20000"), "forbrug": Decimal("-10000"),
          "mad": Decimal("0"), "kassekredit": Decimal("-75000")}


def balance_alert(name, amount):
    limit = LIMITS.get(name.strip().casefold())
    return limit is not None and amount < limit


def select_balance(balances):
    # Prefer the booked balance so an agreed overdraft is not counted twice.
    for kind in ("ITBD", "CLBD", "ITAV", "CLAV"):
        for balance in balances:
            if balance.get("balance_type") != kind:
                continue
            value = balance.get("balance_amount") or {}
            if value.get("currency") != "DKK":
                continue
            try:
                amount = Decimal(value["amount"])
            except (KeyError, InvalidOperation, TypeError, ValueError):
                continue
            if amount.is_finite():
                return amount, kind
    return None


def ensure_table(connection):
    connection.execute("""CREATE TABLE IF NOT EXISTS bank_account_balances (
        account_ref TEXT PRIMARY KEY, account_name TEXT NOT NULL,
        amount NUMERIC(18, 2), balance_type TEXT, checked_at TIMESTAMPTZ NOT NULL,
        error TEXT)""")


def save_balances(results):
    now = datetime.now(timezone.utc)
    with get_connection() as connection:
        ensure_table(connection)
        for account, selected, error in results:
            amount, kind = selected if selected else (None, None)
            connection.execute("""INSERT INTO bank_account_balances
                (account_ref, account_name, amount, balance_type, checked_at, error)
                VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT (account_ref) DO UPDATE SET
                account_name=EXCLUDED.account_name, amount=EXCLUDED.amount,
                balance_type=EXCLUDED.balance_type, checked_at=EXCLUDED.checked_at,
                error=EXCLUDED.error""", (account['account_ref'], account['name'], amount, kind, now, error))


def list_alerts():
    with get_connection() as connection:
        ensure_table(connection)
        rows = connection.execute("SELECT account_name, amount, balance_type, checked_at, error FROM bank_account_balances").fetchall()
    alerts, errors = [], []
    for name, amount, kind, checked, error in rows:
        if name.strip().casefold() not in LIMITS:
            continue
        if error or amount is None:
            errors.append(name)
        elif balance_alert(name, amount):
            alerts.append({"name": name, "amount": str(amount), "limit": str(LIMITS[name.strip().casefold()]),
                           "balance_type": kind, "checked_at": checked.isoformat()})
    return {"alerts": alerts, "errors": errors}