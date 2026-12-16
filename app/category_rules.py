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

def match_rule(merchant, rules):
    text = merchant.casefold()
    return next((rule["category"] for rule in rules if rule["pattern"].casefold() in text), None)

def add_rule(pattern, category):
    pattern = pattern.strip()
    if not pattern or len(pattern) > 120 or category in (BankCategory.UNCATEGORIZED, BankCategory.UNCATEGORIZED_TRANSFER):
        raise ValueError("Angiv et gyldigt filter og en kategori.")
    with get_connection() as c:
        if c.execute("SELECT id FROM category_rules WHERE lower(pattern) = lower(%s)", (pattern,)).fetchone():
            raise ValueError("Filteret findes allerede.")
        row = c.execute("INSERT INTO category_rules (pattern, category) VALUES (%s,%s) RETURNING id",
                        (pattern, category.value)).fetchone()
    return {"id": row[0], "pattern": pattern, "category": category.value}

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
