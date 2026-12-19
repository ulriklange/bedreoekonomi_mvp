from workers import WorkerEntrypoint, asgi

from app.main import app
from app.database import reset_worker_env, set_worker_env
from app.enable_banking_sync import (copenhagen_datetime, scheduled_sync_days,
    should_sync_at_copenhagen_hour, sync_enable_banking)


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        return await asgi.fetch(app, request, self.env)

    async def scheduled(self, controller, env, ctx):
        if not should_sync_at_copenhagen_hour(controller.scheduledTime):
            print(f"bank-sync cron skipped; local hour does not match ({controller.cron})", flush=True)
            return

        # WorkerEntrypoint exposes bindings on self.env for every handler.
        binding_token = set_worker_env(self.env)
        try:
            local = copenhagen_datetime(controller.scheduledTime)
            result = await sync_enable_banking(self.env, days=scheduled_sync_days(controller.scheduledTime), as_of=local.date())
            print(
                "bank-sync cron completed: "
                f"from={result['from_date']} to={result['to_date']} fetched={result['fetched']} inserted={result['inserted']} "
                f"known={result['known']} review={result['review']}",
                flush=True,
            )
        except Exception as exc:
            print(f"bank-sync cron failed: {type(exc).__name__}: {exc}", flush=True)
            raise
        finally:
            reset_worker_env(binding_token)
