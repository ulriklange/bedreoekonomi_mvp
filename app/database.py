from contextlib import asynccontextmanager
from contextvars import ContextVar
import os
from pathlib import Path

import psycopg
from dotenv import load_dotenv
from psycopg.conninfo import make_conninfo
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


def get_connection():
    """Open a connection to the Lakebase Postgres database."""
    env = _worker_env.get()
    if env is not None:
        # Cloudflare Worker secrets are provided on the ASGI request scope,
        # rather than as process environment variables.
        required = ("DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD")
        missing = [name for name in required if not getattr(env, name, None)]
        if missing:
            raise RuntimeError(
                f"Missing Cloudflare Worker secrets: {', '.join(missing)}"
            )
        return psycopg.connect(
            host=env.DB_HOST,
            port=5432,
            dbname=env.DB_NAME,
            user=env.DB_USER,
            password=env.DB_PASSWORD,
            sslmode=getattr(env, "DB_SSLMODE", "require"),
        )

    required = ("DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD")
    missing = [name for name in required if not os.getenv(name)]
    if missing:
        raise RuntimeError(
            f"Missing database settings in {ENV_FILE.name}: {', '.join(missing)}"
        )
    connection_string = make_conninfo(
        host=os.environ["DB_HOST"],
        port=5432,
        dbname=os.environ["DB_NAME"],
        user=os.environ["DB_USER"],
        password=os.environ["DB_PASSWORD"],
        sslmode=os.getenv("DB_SSLMODE", "require"),
    )
    return psycopg.connect(connection_string)


def ensure_schema(connection) -> None:
    """Create or migrate the transaction table to the current schema."""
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
