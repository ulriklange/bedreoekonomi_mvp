"""Review uncategorized Enable Banking transactions locally."""
import argparse
from collections import defaultdict
import json
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from dotenv import load_dotenv
load_dotenv(ROOT / "user.env")
load_dotenv(ROOT / ".env")
from app.database import get_connection
from app.schemas import BankCategory, main_category_for, EXCLUDED_MAIN_CATEGORY, TRANSFER_CATEGORIES

DATA = Path(os.environ.get("BANK_DATA_DIR", str(Path.home() / ".bedre-oekonomi-bank")))
PLAN = DATA / "category-review.json"
CATEGORIES = [c.value for c in BankCategory if c.value not in (BankCategory.UNCATEGORIZED.value,)]
VALID = set(CATEGORIES)


def review():
    with get_connection() as connection:
        rows = connection.execute(
            "SELECT id, merchant, amount, category, main_category, source_fingerprint, account_name "
            "FROM transactions ORDER BY id"
        ).fetchall()
    history = defaultdict(set)
    groups = defaultdict(list)
    for ident, merchant, amount, category, main, fingerprint, account in rows:
        key = (merchant.strip().casefold(), amount > 0)
        if category in VALID and category not in TRANSFER_CATEGORIES and main != EXCLUDED_MAIN_CATEGORY:
            history[key].add(category)
        if (fingerprint or "").startswith("eb:") and category == BankCategory.UNCATEGORIZED.value and main == EXCLUDED_MAIN_CATEGORY:
            groups[(key, account or "")].append((ident, merchant))
    if not groups:
        print("Ingen ukategoriserede bankimporter at gennemgå.")
        return
    print("Vælg kategori pr. gruppe. Enter accepterer et forslag, hvis det findes.")
    print("s springer gruppen over. q afslutter og gemmer valgene lokalt.")
    for i, cat in enumerate(CATEGORIES, 1):
        print(f"{i}: {cat}")
    plan = []
    for (key, account), entries in groups.items():
        choices = history.get(key, set())
        suggestion = next(iter(choices)) if len(choices) == 1 else None
        print(f"\n{entries[0][1]} | {account} | {'Ind' if key[1] else 'Ud'} | {len(entries)} posteringer")
        if suggestion:
            print(f"Forslag: {CATEGORIES.index(suggestion)+1} - {suggestion}")
        while True:
            answer = input("Kategori nr., s eller q: ").strip().lower()
            if answer == "q":
                break
            if answer == "s":
                break
            if not answer and suggestion:
                category = suggestion
            elif answer.isdigit() and 1 <= int(answer) <= len(CATEGORIES):
                category = CATEGORIES[int(answer)-1]
            else:
                print("Vælg et gyldigt nummer eller s.")
                continue
            plan.extend({"id": ident, "category": category} for ident, _ in entries)
            break
        if answer == "q":
            break
    if not plan:
        print("Ingen valg gemt.")
        return
    DATA.mkdir(parents=True, exist_ok=True)
    if PLAN.exists():
        print(f"Der findes allerede en plan på {PLAN}. Anvend den eller flyt den først.")
        return
    with PLAN.open("x", encoding="utf-8") as f:
        json.dump(plan, f, ensure_ascii=False, indent=2)
    print(f"{len(plan)} valg gemt lokalt. Kør apply for at opdatere databasen.")


def suggest():
    """Prepare a plan using only a single historical category per merchant and direction."""
    if PLAN.exists():
        raise ValueError(f"Der findes allerede en plan på {PLAN}. Gennemgå den først.")
    with get_connection() as connection:
        rows = connection.execute(
            "SELECT id, merchant, amount, category, main_category, source_fingerprint "
            "FROM transactions ORDER BY id"
        ).fetchall()
    history = defaultdict(set)
    for ident, merchant, amount, category, main, fingerprint in rows:
        if category in VALID and category not in TRANSFER_CATEGORIES and main != EXCLUDED_MAIN_CATEGORY:
            history[(merchant.strip().casefold(), amount > 0)].add(category)
    plan = []
    remaining = 0
    for ident, merchant, amount, category, main, fingerprint in rows:
        if not (fingerprint or "").startswith("eb:") or category != BankCategory.UNCATEGORIZED.value or main != EXCLUDED_MAIN_CATEGORY:
            continue
        choices = history.get((merchant.strip().casefold(), amount > 0), set())
        if len(choices) == 1:
            plan.append({"id": ident, "category": next(iter(choices))})
        else:
            remaining += 1
    if plan:
        DATA.mkdir(parents=True, exist_ok=True)
        with PLAN.open("x", encoding="utf-8") as f:
            json.dump(plan, f, ensure_ascii=False, indent=2)
    print(f"{len(plan)} forslag gemt lokalt, {remaining} kræver manuel gennemgang. Databasen er uændret.")


def apply():
    plan = json.loads(PLAN.read_text(encoding="utf-8"))
    if not isinstance(plan, list) or not plan:
        raise ValueError("Ingen valg i planen.")
    if any(not isinstance(item, dict) or type(item.get("id")) is not int or item.get("category") not in VALID for item in plan):
        raise ValueError("Ugyldig plan.")
    count = 0
    with get_connection() as connection:
        with connection.cursor() as cursor:
            for item in plan:
                cursor.execute(
                    "UPDATE transactions SET category = %s, main_category = %s "
                    "WHERE id = %s AND source_fingerprint LIKE 'eb:%%' AND category = %s AND main_category = %s",
                    (item["category"], main_category_for(item["category"]), item["id"],
                     BankCategory.UNCATEGORIZED.value, EXCLUDED_MAIN_CATEGORY),
                )
                count += cursor.rowcount
    print(f"Opdateret {count} posteringer. Øvrige var allerede ændret eller findes ikke.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["review", "suggest", "apply"])
    args = parser.parse_args()
    if args.command == "review":
        review()
    elif args.command == "suggest":
        suggest()
    else:
        apply()
