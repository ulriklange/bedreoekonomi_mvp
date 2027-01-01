
"""Unified transaction rules stored in Lakebase."""

from .database import get_connection


def ensure_rules(connection):
    from .category_rules import ensure_rules as ensure_category_rules
    from .fixed_expense_rules import ensure_rules as ensure_fixed_expense_rules

    ensure_category_rules(connection)
    ensure_fixed_expense_rules(connection)

    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS transaction_rules (
            id BIGSERIAL PRIMARY KEY,
            pattern TEXT NOT NULL,
            category TEXT,
            is_fixed_expense BOOLEAN NOT NULL DEFAULT FALSE,
            frequency TEXT,
            expected_amount NUMERIC(10, 2),
            CONSTRAINT transaction_rules_frequency_check
                CHECK (
                    frequency IS NULL OR
                    frequency IN ('monthly', 'quarterly', 'semiannual', 'annual')
                ),
            CONSTRAINT transaction_rules_frequency_required
                CHECK (NOT is_fixed_expense OR frequency IS NOT NULL)
        )
        """
    )

    connection.execute(
        """
        INSERT INTO transaction_rules (pattern, category)
        SELECT old.pattern, old.category
        FROM category_rules old
        WHERE NOT EXISTS (
            SELECT 1
            FROM transaction_rules current
            WHERE lower(current.pattern) = lower(old.pattern)
        )
        """
    )

    connection.execute(
        """
        UPDATE transaction_rules current
        SET is_fixed_expense = TRUE,
            frequency = COALESCE(current.frequency, 'monthly')
        WHERE EXISTS (
            SELECT 1
            FROM fixed_expense_rules old
            WHERE lower(old.pattern) = lower(current.pattern)
        )
        """
    )

    connection.execute(
        """
        INSERT INTO transaction_rules (
            pattern, is_fixed_expense, frequency
        )
        SELECT old.pattern, TRUE, 'monthly'
        FROM fixed_expense_rules old
        WHERE NOT EXISTS (
            SELECT 1
            FROM transaction_rules current
            WHERE lower(current.pattern) = lower(old.pattern)
        )
        """
    )

    connection.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS transaction_rules_pattern_lower_idx
        ON transaction_rules (lower(pattern))
        """
    )


def list_rules():
    with get_connection() as connection:
        ensure_rules(connection)
        rows = connection.execute(
            """
            SELECT id, pattern, category, is_fixed_expense,
                   frequency, expected_amount
            FROM transaction_rules
            ORDER BY length(pattern) DESC, id
            """
        ).fetchall()

    return [
        {
            "id": row[0],
            "pattern": row[1],
            "category": row[2],
            "is_fixed_expense": row[3],
            "frequency": row[4],
            "expected_amount": float(row[5]) if row[5] is not None else None,
        }
        for row in rows
    ]


def add_rule(pattern, category=None, is_fixed_expense=False,
             frequency=None, expected_amount=None):
    pattern = pattern.strip()
    category = category.value if hasattr(category, "value") else category

    if not pattern or len(pattern) > 120:
        raise ValueError("Angiv et gyldigt tekstfilter.")

    if is_fixed_expense and not frequency:
        raise ValueError("Vælg hyppighed for den faste udgift.")

    with get_connection() as connection:
        ensure_rules(connection)

        existing = connection.execute(
            """
            SELECT id FROM transaction_rules
            WHERE lower(pattern) = lower(%s)
            """,
            (pattern,),
        ).fetchone()

        if existing:
            raise ValueError("Tekstfilteret findes allerede.")

        row = connection.execute(
            """
            INSERT INTO transaction_rules (
                pattern, category, is_fixed_expense,
                frequency, expected_amount
            )
            VALUES (%s, %s, %s, %s, %s)
            RETURNING id, pattern, category, is_fixed_expense,
                      frequency, expected_amount
            """,
            (pattern, category, is_fixed_expense, frequency, expected_amount),
        ).fetchone()

    return {
        "id": row[0],
        "pattern": row[1],
        "category": row[2],
        "is_fixed_expense": row[3],
        "frequency": row[4],
        "expected_amount": float(row[5]) if row[5] is not None else None,
    }


def update_rule(ident, pattern, category=None, is_fixed_expense=False,
                frequency=None, expected_amount=None):
    pattern = pattern.strip()
    category = category.value if hasattr(category, "value") else category

    if not pattern or len(pattern) > 120:
        raise ValueError("Angiv et gyldigt tekstfilter.")

    if is_fixed_expense and not frequency:
        raise ValueError("Vælg hyppighed for den faste udgift.")

    with get_connection() as connection:
        ensure_rules(connection)

        duplicate = connection.execute(
            """
            SELECT id FROM transaction_rules
            WHERE lower(pattern) = lower(%s) AND id != %s
            """,
            (pattern, ident),
        ).fetchone()

        if duplicate:
            raise ValueError("Tekstfilteret findes allerede.")

        row = connection.execute(
            """
            UPDATE transaction_rules
            SET pattern = %s,
                category = %s,
                is_fixed_expense = %s,
                frequency = %s,
                expected_amount = %s
            WHERE id = %s
            RETURNING id, pattern, category, is_fixed_expense,
                      frequency, expected_amount
            """,
            (
                pattern, category, is_fixed_expense,
                frequency, expected_amount, ident,
            ),
        ).fetchone()

    if not row:
        return None

    return {
        "id": row[0],
        "pattern": row[1],
        "category": row[2],
        "is_fixed_expense": row[3],
        "frequency": row[4],
        "expected_amount": float(row[5]) if row[5] is not None else None,
    }


def delete_rule(ident):
    with get_connection() as connection:
        ensure_rules(connection)
        return connection.execute(
            """
            DELETE FROM transaction_rules
            WHERE id = %s
            RETURNING id
            """,
            (ident,),
        ).fetchone() is not None

def apply_category_rules(apply=False):
    from .category_rules import match_rule
    from .schemas import BankCategory, main_category_for

    with get_connection() as connection:
        ensure_rules(connection)

        rules = [
            {"pattern": row[0], "category": row[1]}
            for row in connection.execute(
                """
                SELECT pattern, category
                FROM transaction_rules
                WHERE category IS NOT NULL
                ORDER BY length(pattern) DESC, id
                """
            ).fetchall()
        ]

        rows = connection.execute(
            """
            SELECT id, merchant
            FROM transactions
            WHERE category = %s
            """,
            (BankCategory.UNCATEGORIZED.value,),
        ).fetchall()

        matches = [
            (ident, match_rule(merchant, rules))
            for ident, merchant in rows
        ]
        matches = [
            (ident, category)
            for ident, category in matches
            if category
        ]

        if apply:
            for ident, category in matches:
                connection.execute(
                    """
                    UPDATE transactions
                    SET category = %s, main_category = %s
                    WHERE id = %s AND category = %s
                    """,
                    (
                        category,
                        main_category_for(category),
                        ident,
                        BankCategory.UNCATEGORIZED.value,
                    ),
                )

    return {"matched": len(matches), "updated": bool(apply)}
