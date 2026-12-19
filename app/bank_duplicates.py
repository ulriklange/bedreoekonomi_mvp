"""Review possible bank duplicates without discarding the incoming transaction."""

from datetime import date
from decimal import Decimal
import json

from .database import get_connection


def ensure_duplicate_table(connection):
    connection.execute("""
        CREATE TABLE IF NOT EXISTS bank_duplicate_reviews (
            fingerprint TEXT PRIMARY KEY,
            existing_id BIGINT,
            payload TEXT NOT NULL,
            decision TEXT NOT NULL DEFAULT 'pending'
        )
    """)


def queue_duplicate(connection, row, existing_id):
    merchant, amount, booked, parent, category, fingerprint, account_ref, account_name = row
    payload = json.dumps([merchant, str(amount), booked.isoformat(), parent, category,
                          fingerprint, account_ref, account_name])
    connection.execute(
        "INSERT INTO bank_duplicate_reviews (fingerprint, existing_id, payload) VALUES (%s,%s,%s) "
        "ON CONFLICT (fingerprint) DO NOTHING",
        (fingerprint, existing_id, payload),
    )


def list_duplicates():
    with get_connection() as connection:
        ensure_duplicate_table(connection)
        rows = connection.execute(
            "SELECT r.fingerprint, r.payload, t.id, t.merchant, t.amount, t.transaction_date, t.account_name "
            "FROM bank_duplicate_reviews r LEFT JOIN transactions t ON t.id = r.existing_id "
            "WHERE r.decision = 'pending' ORDER BY r.fingerprint"
        ).fetchall()
    result = []
    for fingerprint, payload, ident, merchant, amount, booked, account in rows:
        incoming = json.loads(payload)
        result.append({
            "id": fingerprint,
            "incoming": {"merchant": incoming[0], "amount": incoming[1], "date": incoming[2], "account_name": incoming[7]},
            "existing": None if ident is None else {
                "merchant": merchant, "amount": str(amount), "date": booked.isoformat(), "account_name": account,
            },
        })
    return result


def resolve_duplicate(fingerprint: str, decision: str):
    with get_connection() as connection:
        ensure_duplicate_table(connection)
        row = connection.execute(
            "SELECT payload, decision FROM bank_duplicate_reviews WHERE fingerprint = %s FOR UPDATE",
            (fingerprint,),
        ).fetchone()
        if not row:
            return False
        if row[1] != "pending":
            return True
        if decision == "keep":
            payload = json.loads(row[0])
            payload[1] = Decimal(payload[1])
            payload[2] = date.fromisoformat(payload[2])
            connection.execute(
                "INSERT INTO transactions (merchant, amount, transaction_date, main_category, category, "
                "source_fingerprint, account_ref, account_name) VALUES (%s,%s,%s,%s,%s,%s,%s,%s) "
                "ON CONFLICT (source_fingerprint) DO NOTHING", tuple(payload),
            )
        connection.execute(
            "UPDATE bank_duplicate_reviews SET decision = %s WHERE fingerprint = %s",
            (decision, fingerprint),
        )
    return True
