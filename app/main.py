from pydantic import BaseModel, Field, field_validator
from calendar import monthrange
from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response
from .database import lifespan, reset_worker_env, set_worker_env
from .schemas import (
    BankCategory,
    Transaction,
    TransactionCreate,
    TransactionHistory,
    TransactionSummary,
    MonthlyForecast,
    UpcomingBills,
    category_hierarchy,
)
from . import (
    transactions_repository,
    category_rules,
    fixed_expense_rules,
    transaction_rules,
    bank_duplicates,
    bank_balances,
)
from .genie import router as genie_router
from .enable_banking_sync import EnableBankingSyncError, sync_enable_banking


class CategoryRuleInput(BaseModel):
    pattern: str = Field(min_length=1, max_length=120)
    category: BankCategory

class FixedExpenseRuleInput(BaseModel):
    pattern: str = Field(min_length=1, max_length=120)

class TransactionRuleInput(BaseModel):
    pattern: str = Field(min_length=1, max_length=120)
    category: BankCategory | None = None
    is_fixed_expense: bool = False
    frequency: Literal[
        "monthly", "quarterly", "semiannual", "annual"
    ] | None = None
    expected_amount: float | None = Field(default=None, gt=0)

    @field_validator("category")
    @classmethod
    def selectable_category(cls, value):
        if value in (
            BankCategory.UNCATEGORIZED,
            BankCategory.UNCATEGORIZED_TRANSFER,
        ):
            raise ValueError("Vælg en konkret kategori.")
        return value

    @field_validator("pattern")
    @classmethod
    def clean_pattern(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("Angiv et tekstfilter.")
        return value

    @field_validator("frequency")
    @classmethod
    def validate_frequency(cls, value):
        return value

class BulkCategoryInput(BaseModel):
    transaction_ids: list[int] = Field(min_length=1, max_length=200)
    category: BankCategory

    @field_validator("transaction_ids")
    @classmethod
    def unique_transaction_ids(cls, values: list[int]) -> list[int]:
        if any(value < 1 for value in values):
            raise ValueError("Transaction id must be positive")
        return list(dict.fromkeys(values))

    @field_validator("category")
    @classmethod
    def selectable_category(cls, value: BankCategory) -> BankCategory:
        if value in (BankCategory.UNCATEGORIZED, BankCategory.UNCATEGORIZED_TRANSFER):
            raise ValueError("Vælg en konkret kategori")
        return value


WEB_DIR = Path(__file__).resolve().parent.parent / "web"


app = FastAPI(
    title="Bedre Økonomi API",
    description="API til Bedre Økonomi MVP.",
    version="0.3.0",
    lifespan=lifespan,
)



class CloudflareDatabaseBindingsMiddleware:
    """Keep Worker bindings scoped to the full ASGI request."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        worker_env = scope.get("env")
        token = set_worker_env(worker_env)
        try:
            # Bindings belong to this request. A global asyncio lock can
            # await work owned by another Worker request.
            await self.app(scope, receive, send)
        finally:
            reset_worker_env(token)


app.add_middleware(CloudflareDatabaseBindingsMiddleware)
app.include_router(genie_router)


async def _worker_asset(request: Request, path: str) -> Response | None:
    """Fetch a bundled static asset when running as a Cloudflare Worker."""
    worker_env = request.scope.get("env")
    assets = getattr(worker_env, "ASSETS", None) if worker_env is not None else None
    if assets is None:
        return None

    asset_response = await assets.fetch(f"https://assets.local/{path}")
    body = await asset_response.bytes()
    return Response(
        content=body,
        status_code=asset_response.status,
        headers=asset_response.headers,
    )


@app.get("/", include_in_schema=False, response_model=None)
async def dashboard(request: Request) -> FileResponse | Response:
    response = await _worker_asset(request, "index.html")
    if response is not None:
        return response
    return FileResponse(WEB_DIR / "index.html")


@app.get("/static/{asset_path:path}", include_in_schema=False, response_model=None)
async def static_asset(asset_path: str, request: Request) -> FileResponse | Response:
    response = await _worker_asset(request, f"static/{asset_path}")
    if response is not None:
        return response

    asset_file = (WEB_DIR / "static" / asset_path).resolve()
    static_root = (WEB_DIR / "static").resolve()
    if not asset_file.is_relative_to(static_root) or not asset_file.is_file():
        raise HTTPException(status_code=404, detail="Static asset not found")
    return FileResponse(asset_file)


@app.get("/bank/callback", include_in_schema=False)
async def bank_callback() -> Response:
    # The local sync tool verifies state and exchanges the code for a session.
    return Response(
        content="<!doctype html><html lang='da'><meta charset='utf-8'>"
        "<title>Bankgodkendelse</title><h1>Bankgodkendelse afsluttet</h1>"
        "<p>Kopiér hele adressen fra browserens adresselinje til det lokale bankværktøj. "
        "Luk derefter fanen. Del ikke adressen med andre.</p></html>",
        media_type="text/html",
        headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
                 "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"},
    )


@app.get("/bank/balance-alerts", tags=["bank"])
async def get_balance_alerts():
    return bank_balances.list_alerts()

@app.post("/bank/sync", tags=["bank"])
async def sync_bank_now(request: Request) -> dict:
    worker_env = request.scope.get("env")
    if worker_env is None:
        raise HTTPException(status_code=503, detail="Bankhentning kan kun startes fra den aktive Worker.")
    try:
        return await sync_enable_banking(worker_env)
    except EnableBankingSyncError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None

class DuplicateDecision(BaseModel):
    decision: Literal["keep", "duplicate"]


@app.get("/bank/duplicates")
async def get_bank_duplicates():
    return bank_duplicates.list_duplicates()


@app.post("/bank/duplicates/{fingerprint}")
async def decide_bank_duplicate(fingerprint: str, payload: DuplicateDecision):
    if not bank_duplicates.resolve_duplicate(fingerprint, payload.decision):
        raise HTTPException(status_code=404, detail="Posteringen blev ikke fundet.")
    return {"ok": True}


@app.get("/privacy", include_in_schema=False, response_model=None)
async def privacy_page(request: Request) -> FileResponse | Response:
    response = await _worker_asset(request, "privacy.html")
    return response if response is not None else FileResponse(WEB_DIR / "privacy.html")


@app.get("/terms", include_in_schema=False, response_model=None)
async def terms_page(request: Request) -> FileResponse | Response:
    response = await _worker_asset(request, "terms.html")
    return response if response is not None else FileResponse(WEB_DIR / "terms.html")

@app.get("/health", tags=["system"])
async def health_check() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/categories", response_model=list[str], tags=["categories"])
async def list_categories() -> list[str]:
    return [category.value for category in BankCategory]


@app.get(
    "/category-hierarchy",
    response_model=dict[str, list[str]],
    tags=["categories"],
)
async def get_category_hierarchy() -> dict[str, list[str]]:
    return category_hierarchy()


@app.post("/transactions", response_model=Transaction, tags=["transactions"])
async def create_transaction(transaction: TransactionCreate) -> Transaction:
    return transactions_repository.create_transaction(transaction)


@app.get("/transactions", response_model=list[Transaction], tags=["transactions"])
async def list_transactions(
    category: BankCategory | None = Query(default=None),
) -> list[Transaction]:
    category_name = category.value if category is not None else None
    return transactions_repository.list_transactions(category_name)


@app.get("/transactions/month", response_model=list[Transaction], tags=["transactions"])
async def get_month_transactions(
    year: int = Query(ge=2000, le=2100),
    month: int = Query(ge=1, le=12),
    kind: Literal["income", "expense", "all"] = Query(default="all"),
    category: BankCategory | None = Query(default=None),
    main_category: str | None = Query(default=None, max_length=80),
) -> list[Transaction]:
    return transactions_repository.list_month_transactions(
        year, month, kind, category, main_category
    )


@app.get(
    "/transactions/summary",
    response_model=TransactionSummary,
    tags=["transactions"],
)
async def get_monthly_summary(
    year: int = Query(ge=2000, le=2100),
    month: int = Query(ge=1, le=12),
) -> TransactionSummary:
    return transactions_repository.summarize_month(year, month)


@app.get("/transactions/comparison")
async def get_category_comparison(
    year: int = Query(ge=2001, le=2100),
    month: int = Query(ge=1, le=12),
    as_of: date = Query(),
    comparison: Literal["month", "year"] = Query(default="month"),
):
    return transactions_repository.compare_category_expenses(year, month, as_of, comparison)


@app.get(
    "/transactions/history",
    response_model=TransactionHistory,
    tags=["transactions"],
)
async def get_transaction_history(
    from_date: date = Query(...),
    to_date: date = Query(...),
) -> TransactionHistory:
    if from_date > to_date:
        raise HTTPException(
            status_code=422,
            detail="from_date must be earlier than or equal to to_date",
        )
    return transactions_repository.get_monthly_history(from_date, to_date)


@app.get(
    "/forecast/monthly",
    response_model=MonthlyForecast,
    tags=["forecast"],
)
async def get_monthly_forecast(
    forecast_year: int = Query(ge=2000, le=2100),
    forecast_month: int = Query(ge=1, le=12),
    history_from: date = Query(...),
    history_to: date = Query(...),
) -> MonthlyForecast:
    if history_from > history_to:
        raise HTTPException(
            status_code=422,
            detail="history_from must be earlier than or equal to history_to",
        )
    if history_from.day != 1 or history_to.day != monthrange(
        history_to.year, history_to.month
    )[1]:
        raise HTTPException(
            status_code=422,
            detail="Forecast history must contain complete calendar months",
        )

    months_used = (
        (history_to.year - history_from.year) * 12
        + history_to.month
        - history_from.month
        + 1
    )
    if months_used < 3:
        raise HTTPException(
            status_code=422,
            detail="At least three complete history months are required",
        )

    forecast_index = forecast_year * 12 + forecast_month
    history_end_index = history_to.year * 12 + history_to.month
    if forecast_index <= history_end_index:
        raise HTTPException(
            status_code=422,
            detail="Forecast month must be later than the history period",
        )

    return transactions_repository.forecast_monthly(
        forecast_year,
        forecast_month,
        history_from,
        history_to,
    )


@app.get("/food-budget/weekly")
async def get_weekly_food_budget(as_of: date = Query()):
    return transactions_repository.weekly_food_spending(as_of)


@app.get(
    "/forecast/upcoming-bills",
    response_model=UpcomingBills,
    tags=["forecast"],
)
async def get_upcoming_bills(
    as_of: date | None = Query(default=None),
    days_ahead: int = Query(default=30, ge=1, le=30),
) -> UpcomingBills:
    return transactions_repository.find_upcoming_bills(
        as_of or date.today(), days_ahead
    )


@app.get("/category-rules")
async def get_category_rules():
    return category_rules.list_rules()


@app.post("/category-rules")
async def create_category_rule(rule: "CategoryRuleInput"):
    try:
        return category_rules.add_rule(rule.pattern, rule.category)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@app.delete("/category-rules/{rule_id}")
async def remove_category_rule(rule_id: int):
    if not category_rules.delete_rule(rule_id):
        raise HTTPException(status_code=404, detail="Reglen findes ikke.")
    return {"ok": True}


@app.post("/category-rules/apply")
async def apply_category_rules(confirm: bool = False):
    return category_rules.apply_rules(confirm)


@app.get("/transactions/uncategorized", response_model=list[Transaction])
async def uncategorized_transactions(limit: int = Query(default=50, ge=1, le=200),
                                     offset: int = Query(default=0, ge=0)) -> list[Transaction]:
    return transactions_repository.list_uncategorized(limit, offset)


@app.get("/transactions/uncategorized/count")
async def uncategorized_transaction_count() -> dict[str, int]:
    return {"count": transactions_repository.count_uncategorized()}


@app.patch("/transactions/{transaction_id}/category", response_model=Transaction)
async def set_transaction_category(transaction_id: int, category: BankCategory) -> Transaction:
    result = transactions_repository.categorize_transaction(transaction_id, category)
    if result is None:
        raise HTTPException(status_code=404, detail="Transaction not found")
    return result


@app.patch("/transactions/categories")
async def set_categories_for_transactions(payload: BulkCategoryInput) -> dict[str, int]:
    updated = transactions_repository.categorize_transactions(
        payload.transaction_ids, payload.category
    )
    return {"updated": updated}


@app.get(
    "/transactions/{transaction_id}",
    response_model=Transaction,
    tags=["transactions"],
)
async def get_transaction(transaction_id: int) -> Transaction:
    transaction = transactions_repository.get_transaction(transaction_id)
    if transaction is None:
        raise HTTPException(status_code=404, detail="Transaction not found")
    return transaction


@app.put(
    "/transactions/{transaction_id}",
    response_model=Transaction,
    tags=["transactions"],
)
async def update_transaction(
    transaction_id: int,
    transaction: TransactionCreate,
) -> Transaction:
    updated_transaction = transactions_repository.update_transaction(
        transaction_id, transaction
    )
    if updated_transaction is None:
        raise HTTPException(status_code=404, detail="Transaction not found")
    return updated_transaction
@app.patch("/category-rules/{rule_id}")
async def update_category_rule(rule_id: int, rule: CategoryRuleInput):
    try:
        result = category_rules.update_rule(
            rule_id, rule.pattern, rule.category
        )
        if result is None:
            raise HTTPException(status_code=404, detail="Reglen findes ikke.")
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None

@app.delete(
    "/transactions/{transaction_id}",
    status_code=204,
    tags=["transactions"],
)
async def delete_transaction(transaction_id: int) -> None:
    deleted = transactions_repository.delete_transaction(transaction_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Transaction not found")

@app.get("/transaction-rules")
async def get_transaction_rules():
    return transaction_rules.list_rules()


@app.post("/transaction-rules")
async def create_transaction_rule(rule: TransactionRuleInput):
    if not rule.category and not rule.is_fixed_expense:
        raise HTTPException(
            status_code=400,
            detail="Vælg kategorisering eller fast udgift.",
        )

    if rule.is_fixed_expense and not rule.frequency:
        raise HTTPException(
            status_code=400,
            detail="Vælg hyppighed for den faste udgift.",
        )

    if not rule.is_fixed_expense and (
        rule.frequency or rule.expected_amount is not None
    ):
        raise HTTPException(
            status_code=400,
            detail="Hyppighed og beløb kræver en fast udgift.",
        )

    try:
        return transaction_rules.add_rule(
            rule.pattern,
            rule.category,
            rule.is_fixed_expense,
            rule.frequency,
            rule.expected_amount,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@app.patch("/transaction-rules/{rule_id}")
async def edit_transaction_rule(
    rule_id: int,
    rule: TransactionRuleInput,
):
    if not rule.category and not rule.is_fixed_expense:
        raise HTTPException(
            status_code=400,
            detail="Vælg kategorisering eller fast udgift.",
        )

    if rule.is_fixed_expense and not rule.frequency:
        raise HTTPException(
            status_code=400,
            detail="Vælg hyppighed for den faste udgift.",
        )

    if not rule.is_fixed_expense and (
        rule.frequency or rule.expected_amount is not None
    ):
        raise HTTPException(
            status_code=400,
            detail="Hyppighed og beløb kræver en fast udgift.",
        )

    try:
        result = transaction_rules.update_rule(
            rule_id,
            rule.pattern,
            rule.category,
            rule.is_fixed_expense,
            rule.frequency,
            rule.expected_amount,
        )

        if result is None:
            raise HTTPException(
                status_code=404,
                detail="Reglen findes ikke.",
            )

        return result

    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@app.delete("/transaction-rules/{rule_id}")
async def remove_transaction_rule(rule_id: int):
    if not transaction_rules.delete_rule(rule_id):
        raise HTTPException(
            status_code=404,
            detail="Reglen findes ikke.",
        )

    return {"ok": True}

@app.get("/fixed-expense-rules")
async def get_fixed_expense_rules():
    return fixed_expense_rules.list_rules()


@app.post("/fixed-expense-rules")
async def create_fixed_expense_rule(rule: FixedExpenseRuleInput):
    try:
        return fixed_expense_rules.add_rule(rule.pattern)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@app.patch("/fixed-expense-rules/{rule_id}")
async def update_fixed_expense_rule(rule_id: int, rule: FixedExpenseRuleInput):
    try:
        result = fixed_expense_rules.update_rule(rule_id, rule.pattern)
        if result is None:
            raise HTTPException(status_code=404, detail="Reglen findes ikke.")
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@app.delete("/fixed-expense-rules/{rule_id}")
async def remove_fixed_expense_rule(rule_id: int):
    if not fixed_expense_rules.delete_rule(rule_id):
        raise HTTPException(status_code=404, detail="Reglen findes ikke.")
    return {"ok": True}

@app.get("/diagnostics/lakebase-tcp", include_in_schema=False)
async def lakebase_tcp_diagnostic(request: Request):
    import socket
    import time
    import hmac

    env = request.scope.get("env")

    expected = getattr(env, "DB_DIAGNOSTIC_TOKEN", None) if env else None
    supplied = request.query_params.get("token", "")

    if not expected or not hmac.compare_digest(str(expected), supplied):
        raise HTTPException(status_code=404, detail="Not found")

    host = getattr(env, "DB_HOST", None)
    port = int(getattr(env, "DB_PORT", 5432))

    if not host:
        return {"success": False, "error": "DB_HOST missing"}

    started = time.monotonic()

    try:
        connection = socket.create_connection((host, port), timeout=5)
        connection.close()

        return {
            "success": True,
            "result": "TCP connection successful",
            "elapsed_ms": round((time.monotonic() - started) * 1000)
        }

    except Exception as exc:
        return {
            "success": False,
            "error_type": type(exc).__name__,
            "error": str(exc),
            "elapsed_ms": round((time.monotonic() - started) * 1000)
        }

@app.get("/diagnostics/lakebase-postgres", include_in_schema=False)
async def lakebase_postgres_diagnostic(request: Request):
    import hmac
    from .database import get_connection

    env = request.scope.get("env")
    expected = getattr(env, "DB_DIAGNOSTIC_TOKEN", None) if env else None
    supplied = request.query_params.get("token", "")

    if not expected or not hmac.compare_digest(str(expected), supplied):
        raise HTTPException(status_code=404, detail="Not found")

    try:
        with get_connection():
            pass

        return {
            "success": True,
            "result": "PostgreSQL connection successful"
        }

    except Exception as exc:
        import traceback
        return {
            "success": False,
            "error_type": type(exc).__name__,
            "error": str(exc),
            "traceback": traceback.format_exc()
        }

@app.get("/diagnostics/lakebase-tls", include_in_schema=False)
async def lakebase_tls_diagnostic(request: Request):
    import hmac
    import socket
    import ssl
    import struct
    import time

    env = request.scope.get("env")
    expected = getattr(env, "DB_DIAGNOSTIC_TOKEN", None) if env else None
    supplied = request.query_params.get("token", "")

    if not expected or not hmac.compare_digest(str(expected), supplied):
        raise HTTPException(status_code=404, detail="Not found")

    host = getattr(env, "DB_HOST", None)
    port = int(getattr(env, "DB_PORT", 5432))

    if not host:
        return {"success": False, "stage": "configuration", "error": "DB_HOST missing"}

    sock = None
    stage = "tcp"
    started = time.monotonic()

    try:
        sock = socket.create_connection((host, port), timeout=5)
        sock.settimeout(5)

        stage = "postgres_ssl_request"
        sock.sendall(struct.pack("!II", 8, 80877103))
        response = sock.recv(1)

        if response != b"S":
            return {
                "success": False,
                "stage": stage,
                "error": f"Unexpected PostgreSQL SSL response: {response!r}"
            }

        stage = "tls_handshake"
        context = ssl.create_default_context()
        tls_sock = context.wrap_socket(sock, server_hostname=host)
        sock = None

        result = {
            "success": True,
            "result": "PostgreSQL TLS handshake successful",
            "tls_version": tls_sock.version(),
            "elapsed_ms": round((time.monotonic() - started) * 1000)
        }

        tls_sock.close()
        return result

    except Exception as exc:
        return {
            "success": False,
            "stage": stage,
            "error_type": type(exc).__name__,
            "error": str(exc),
            "elapsed_ms": round((time.monotonic() - started) * 1000)
        }

    finally:
        if sock is not None:
            sock.close()


@app.get("/diagnostics/lakebase-endpoint-status", include_in_schema=False)
async def lakebase_endpoint_status(request: Request):
    import hmac
    import json

    from js import fetch, Object
    from pyodide.ffi import to_js

    env = request.scope.get("env")

    expected = getattr(env, "DB_DIAGNOSTIC_TOKEN", None) if env else None
    supplied = request.query_params.get("token", "")

    if not expected or not hmac.compare_digest(str(expected), supplied):
        raise HTTPException(status_code=404, detail="Not found")

    databricks_token = getattr(env, "DATABRICKS_TOKEN", None) if env else None

    if not databricks_token:
        raise HTTPException(status_code=503, detail="Databricks token mangler.")

    url = (
        "https://dbc-c0ef005a-db2b.cloud.databricks.com"
        "/api/2.0/postgres/projects/bedre-oekonomi"
        "/branches/production/endpoints/primary"
    )

    options = {
        "method": "GET",
        "headers": {
            "Authorization": f"Bearer {databricks_token}",
            "Accept": "application/json",
        },
    }

    try:
        response = await fetch(
            url,
            to_js(options, dict_converter=Object.fromEntries),
        )

        if not response.ok:
            raise HTTPException(
                status_code=502,
                detail=f"Databricks API svarede med HTTP {response.status}.",
            )

        result = await response.json()
        result = result.to_py() if hasattr(result, "to_py") else result

        status = result.get("status", {})

        return {
            "success": True,
            "endpoint": "primary",
            "disabled": status.get("disabled"),
            "state": status.get("state"),
        }

    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Kunne ikke hente endpoint-status fra Databricks.",
        ) from None


@app.post("/diagnostics/lakebase-enable", include_in_schema=False)
async def lakebase_enable_endpoint(request: Request):
    import hmac

    from js import fetch, Object
    from pyodide.ffi import to_js

    env = request.scope.get("env")

    expected = getattr(env, "DB_DIAGNOSTIC_TOKEN", None) if env else None
    supplied = request.query_params.get("token", "")

    if not expected or not hmac.compare_digest(str(expected), supplied):
        raise HTTPException(status_code=404, detail="Not found")

    databricks_token = getattr(env, "DATABRICKS_TOKEN", None) if env else None

    if not databricks_token:
        raise HTTPException(status_code=503, detail="Databricks token mangler.")

    url = (
        "https://dbc-c0ef005a-db2b.cloud.databricks.com"
        "/api/2.0/postgres/projects/bedre-oekonomi"
        "/branches/production/endpoints/primary"
        "?update_mask=spec.disabled"
    )

    options = {
        "method": "PATCH",
        "headers": {
            "Authorization": f"Bearer {databricks_token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        "body": (
            '{"name":"projects/bedre-oekonomi/branches/production/'
            'endpoints/primary","spec":{"disabled":false}}'
        ),
    }

    try:
        response = await fetch(
            url,
            to_js(options, dict_converter=Object.fromEntries),
        )

        if not response.ok:
            return {
                "success": False,
                "http_status": response.status,
                "message": "Databricks afviste aktiveringen.",
            }

        return {
            "success": True,
            "message": "Aktiveringsanmodning sendt til Databricks.",
        }

    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Kunne ikke sende aktiveringsanmodningen.",
        ) from None
