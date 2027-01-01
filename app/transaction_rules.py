
"""Unified transaction rules stored in Lakebase."""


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

    # Migrate existing categorization rules without deleting the originals.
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

    # Merge existing fixed-expense rules into matching unified rules.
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

    # Add fixed-expense rules that did not previously have a category.
    connection.execute(
        """
        INSERT INTO transaction_rules (
            pattern,
            is_fixed_expense,
            frequency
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
