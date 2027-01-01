
from .database import get_connection


def ensure_rules(connection):
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS fixed_expense_rules (
            id BIGSERIAL PRIMARY KEY,
            pattern TEXT NOT NULL,
            UNIQUE (pattern)
        )
        """
    )


def list_rules():
    with get_connection() as connection:
        rows = connection.execute(
            """
            SELECT id, pattern
            FROM fixed_expense_rules
            ORDER BY length(pattern) DESC, id
            """
        ).fetchall()

    return [{"id": row[0], "pattern": row[1]} for row in rows]


def add_rule(pattern):
    pattern = pattern.strip()

    if not pattern or len(pattern) > 120:
        raise ValueError("Angiv et gyldigt tekstfilter.")

    with get_connection() as connection:
        existing = connection.execute(
            """
            SELECT id FROM fixed_expense_rules
            WHERE lower(pattern) = lower(%s)
            """,
            (pattern,),
        ).fetchone()

        if existing:
            raise ValueError("Tekstfilteret findes allerede.")

        row = connection.execute(
            """
            INSERT INTO fixed_expense_rules (pattern)
            VALUES (%s)
            RETURNING id, pattern
            """,
            (pattern,),
        ).fetchone()

    return {"id": row[0], "pattern": row[1]}


def update_rule(ident, pattern):
    pattern = pattern.strip()

    if not pattern or len(pattern) > 120:
        raise ValueError("Angiv et gyldigt tekstfilter.")

    with get_connection() as connection:
        duplicate = connection.execute(
            """
            SELECT id FROM fixed_expense_rules
            WHERE lower(pattern) = lower(%s) AND id != %s
            """,
            (pattern, ident),
        ).fetchone()

        if duplicate:
            raise ValueError("Tekstfilteret findes allerede.")

        row = connection.execute(
            """
            UPDATE fixed_expense_rules
            SET pattern = %s
            WHERE id = %s
            RETURNING id, pattern
            """,
            (pattern, ident),
        ).fetchone()

    if not row:
        return None

    return {"id": row[0], "pattern": row[1]}


def delete_rule(ident):
    with get_connection() as connection:
        return connection.execute(
            """
            DELETE FROM fixed_expense_rules
            WHERE id = %s
            RETURNING id
            """,
            (ident,),
        ).fetchone() is not None
