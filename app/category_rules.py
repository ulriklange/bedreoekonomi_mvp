"""Shared merchant categorization rules stored in Lakebase."""
from .database import get_connection
from .schemas import BankCategory, main_category_for

DEFAULT_RULES = [
    ("APPLE.COM", "Film, musik, apps og software"),
    ("MCD", "Take away og fast food"),
    ("NETTO", "Dagligvarer"),
    ("Coop", "Dagligvarer"),
    ("Apotek", "Tandlæge, læge og medicin"),
    ("SHOWERLABS", "Vedligeholdelse"),
    ("DISNEYPLUS", "Telefon, internet, streaming og TV"),
    ("SKYSHOWTIME", "Telefon, internet, streaming og TV"),
    ("HARALD NYBORG", "Vedligeholdelse"),
]

def ensure_rules(connection):
    connection.execute("""CREATE TABLE IF NOT EXISTS category_rules (
        id BIGSERIAL PRIMARY KEY, pattern TEXT NOT NULL, category TEXT NOT NULL,
        UNIQUE (pattern))""")
    # Seed once, so removing a default rule does not recreate it on every startup.
    connection.execute("""CREATE TABLE IF NOT EXISTS category_rules_setup (
        id INTEGER PRIMARY KEY)""")
    inserted = connection.execute(
        "INSERT INTO category_rules_setup (id) VALUES (1) ON CONFLICT DO NOTHING RETURNING id"
    ).fetchone()
    if inserted:
        for pattern, category in DEFAULT_RULES:
            connection.execute("INSERT INTO category_rules (pattern, category) VALUES (%s,%s) ON CONFLICT DO NOTHING",
                               (pattern, category))

def list_rules():
    with get_connection() as c:
        return [{"id": row[0], "pattern": row[1], "category": row[2]}
                for row in c.execute("SELECT id, pattern, category FROM category_rules ORDER BY length(pattern) DESC, id").fetchall()]

def clean_rule_text(value):
    import re

    value = re.sub(
        r"\bVDK\s+(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{8})\b",
        "",
        value,
        flags=re.IGNORECASE,
    )
    value = re.sub(r"\bDK\s+\d{5}\b", "", value, flags=re.IGNORECASE)
    return re.sub(r"\s+", " ", value).strip(" -")
    
def match_rule(merchant, rules):
    text = clean_rule_text(merchant).casefold()
    return next(
        (
            rule["category"]
            for rule in rules
            if clean_rule_text(rule["pattern"]).casefold() in text
        ),
        None,
    )

def add_rule(pattern, category):
    pattern = clean_rule_text(pattern)
    if not pattern or len(pattern) > 120 or category in (BankCategory.UNCATEGORIZED, BankCategory.UNCATEGORIZED_TRANSFER):
        raise ValueError("Angiv et gyldigt filter og en kategori.")
    with get_connection() as c:
        if c.execute("SELECT id FROM category_rules WHERE lower(pattern) = lower(%s)", (pattern,)).fetchone():
            raise ValueError("Filteret findes allerede.")
        row = c.execute("INSERT INTO category_rules (pattern, category) VALUES (%s,%s) RETURNING id",
                        (pattern, category.value)).fetchone()
    return {"id": row[0], "pattern": pattern, "category": category.value}

def update_rule(ident, pattern, category):
    pattern = clean_rule_text(pattern)

    if (
        not pattern
        or len(pattern) > 120
        or category in (
            BankCategory.UNCATEGORIZED,
            BankCategory.UNCATEGORIZED_TRANSFER,
        )
    ):
        raise ValueError("Angiv et gyldigt filter og en kategori.")

    with get_connection() as c:
        duplicate = c.execute(
            "SELECT id FROM category_rules "
            "WHERE lower(pattern) = lower(%s) AND id != %s",
            (pattern, ident),
        ).fetchone()

        if duplicate:
            raise ValueError("Filteret findes allerede.")

        row = c.execute(
            "UPDATE category_rules SET pattern = %s, category = %s "
            "WHERE id = %s RETURNING id, pattern, category",
            (pattern, category.value, ident),
        ).fetchone()

    if not row:
        return None

    return {"id": row[0], "pattern": row[1], "category": row[2]}

def delete_rule(ident):
    with get_connection() as c:
        return c.execute("DELETE FROM category_rules WHERE id = %s RETURNING id", (ident,)).fetchone() is not None

def apply_rules(apply=False):
    with get_connection() as c:
        rules = [{"pattern": r[0], "category": r[1]} for r in c.execute(
            "SELECT pattern, category FROM category_rules ORDER BY length(pattern) DESC, id").fetchall()]
        rows = c.execute("SELECT id, merchant FROM transactions WHERE category = %s",
                         (BankCategory.UNCATEGORIZED.value,)).fetchall()
        matches = [(ident, match_rule(merchant, rules)) for ident, merchant in rows]
        matches = [(ident, category) for ident, category in matches if category]
        if apply:
            for ident, category in matches:
                c.execute("UPDATE transactions SET category = %s, main_category = %s WHERE id = %s AND category = %s",
                          (category, main_category_for(category), ident, BankCategory.UNCATEGORIZED.value))
    return {"matched": len(matches), "updated": bool(apply)}
