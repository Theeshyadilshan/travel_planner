from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

DB_PATH = "travel_planner.db"


@asynccontextmanager
async def get_checkpointer() -> AsyncIterator[AsyncSqliteSaver]:
    """Keep the SQLite checkpointer open for the application lifespan."""
    async with AsyncSqliteSaver.from_conn_string(DB_PATH) as checkpointer:
        yield checkpointer