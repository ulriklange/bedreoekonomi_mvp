from contextlib import asynccontextmanager
from contextvars import ContextVar
import os
from pathlib import Path

from dotenv import load_dotenv
from .schemas import CATEGORY_PARENTS


PROJECT_ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = PROJECT_ROOT / "user.env"
if not ENV_FILE.exists():
    ENV_FILE = PROJECT_ROOT / ".env"
load_dotenv(ENV_FILE)

_worker_env: ContextVar[object | None] = ContextVar("worker_env", default=None)


def set_worker_env(env: object | None):
    """Set Cloudflare bindings for the current ASGI request."""
    return _worker_env.set(env)


def reset_worker_env(token) -> None:
    _worker_env.reset(token)


class WorkerConnection:
    """Provide the connection operations used by the repository with pg8000."""

    def __init__(self, connection):
        self.connection = connection

    def execute(self, query, parameters=None):
        cursor = self.connection.cursor()
        print("lakebase: query starting", flush=True)
        cursor.execute(query, parameters or ())
        print("lakebase: query completed", flush=True)
        return cursor

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        try:
            if exc_type is None:
                print("lakebase: commit starting", flush=True)
                self.connection.commit()
                print("lakebase: commit completed", flush=True)
            else:
                self.connection.rollback()
        finally:
            print("lakebase: closing connection", flush=True)
            self.connection.close()
            print("lakebase: connection closed", flush=True)


def get_connection():
    """Connect to Lakebase using the driver appropriate for the runtime."""
    env = _worker_env.get()
    required = ("DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD")
    if env is not None:
        settings = {name: getattr(env, name, None) for name in required}
    else:
        settings = {name: os.getenv(name) for name in required}
    missing = [name for name, value in settings.items() if not value]
    if missing:
        raise RuntimeError(f"Missing database settings: {', '.join(missing)}")

    if env is not None:
        from pg8000 import dbapi
        import ssl

        mode = getattr(env, "DB_SSLMODE", "require")
        if mode not in ("require", "verify-full", "disable"):
            raise RuntimeError("Unsupported DB_SSLMODE for Cloudflare")
        tls = ssl.create_default_context() if mode == "verify-full" else mode == "require"
        print("lakebase: connection starting", flush=True)
        try:
            connection = dbapi.connect(
                host=settings["DB_HOST"],
                port=int(getattr(env, "DB_PORT", 5432)),
                database=settings["DB_NAME"],
                user=settings["DB_USER"],
                password=settings["DB_PASSWORD"],
                ssl_context=tls,
                tcp_keepalive=False,
            )
        except Exception as exc:
            import traceback
            print(
                f"lakebase: connection failed ({type(exc).__name__}): {str(exc)}\n"
                f"{traceback.format_exc()}",
                flush=True
            )
            raise
        print("lakebase: connection established", flush=True)
        return WorkerConnection(connection)

    import psycopg

    return psycopg.connect(
        host=settings["DB_HOST"],
        port=int(os.getenv("DB_PORT", "5432")),
        dbname=settings["DB_NAME"],
        user=settings["DB_USER"],
        password=settings["DB_PASSWORD"],
        sslmode=os.getenv("DB_SSLMODE", "require"),
    )



def ensure_schema(connection) -> None:
    """Create or migrate the transaction table to the current schema."""
    from .category_rules import ensure_rules
    from .fixed_expense_rules import ensure_rules as ensure_fixed_expense_rules
    from .transaction_rules import ensure_rules as ensure_transaction_rules

    ensure_rules(connection)
    ensure_fixed_expense_rules(connection)
    ensure_transaction_rules(connection)
    
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS transactions (
            id BIGSERIAL PRIMARY KEY,
            merchant TEXT NOT NULL,
            amount NUMERIC(10, 2) NOT NULL,
            transaction_date DATE NOT NULL,
            main_category TEXT NOT NULL,
            category TEXT NOT NULL,
            source_fingerprint TEXT,
            account_ref TEXT,
            account_name TEXT
        )
        """
    )
    connection.execute(
        "ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_amount_check"
    )
    connection.execute(
        "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS main_category TEXT"
    )
    connection.execute(
        "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS source_fingerprint TEXT"
    )
    connection.execute(
        "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS account_ref TEXT"
    )
    connection.execute(
        "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS account_name TEXT"
    )
    for category, main_category in CATEGORY_PARENTS.items():
        connection.execute(
            "UPDATE transactions SET main_category = %s "
            "WHERE category = %s AND main_category IS NULL",
            (main_category, category.value),
        )
    connection.execute(
        "UPDATE transactions SET main_category = 'Ukategoriseret' "
        "WHERE main_category IS NULL"
    )
    connection.execute(
        "ALTER TABLE transactions ALTER COLUMN main_category SET NOT NULL"
    )
    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS transactions_source_fingerprint_key "
        "ON transactions (source_fingerprint)"
    )


@asynccontextmanager
async def lifespan(app):
    """Create or migrate the transaction table when the API starts."""
    # Local FastAPI runs prepare a fresh database. Cloudflare deployments use
    # the already initialized Lakebase schema and receive credentials per request.
    if all(os.getenv(name) for name in ("DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD")):
        with get_connection() as connection:
            ensure_schema(connection)
    yield
