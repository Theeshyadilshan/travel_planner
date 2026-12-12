from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from pydantic import BaseModel
from database import get_checkpointer
from workflow import build_travel_graph


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    async with get_checkpointer() as checkpointer:
        app.state.checkpointer = checkpointer
        app.state.graph = build_travel_graph(checkpointer)
        yield


app = FastAPI(lifespan=lifespan)
load_dotenv()


class ChatRequest(BaseModel):
    session_id: str
    message: str


@app.delete("/sessions/{session_id}")
async def delete_session(session_id: str, request: Request):
    checkpointer = request.app.state.checkpointer
    await checkpointer.aget_tuple(
        {"configurable": {"thread_id": session_id}},
    )
    await checkpointer.adelete_thread(session_id)
    return {"deleted": True}


@app.post("/chat")
async def chat(payload: ChatRequest, request: Request):
    session_id = payload.session_id
    result = await request.app.state.graph.ainvoke(
        {
            "session_id": session_id,
            "user_message": payload.message,
        },
        config={"configurable": {"thread_id": session_id}},
    )

    if result.get("status") == "rejected":
        return {
            "status": "rejected",
            "final_answer": result.get("final_answer"),
        }

    # Information missing?
    if result.get("status") == "collecting":

        return {
            "status": "collecting_information",
            "message": result["next_question"],
            "missing_fields": result["missing_fields"],
            "trip_details": {
                key: result.get(key)
                for key in [
                    "origin",
                    "destination",
                    "departure_date",
                    "return_date",
                    "travelers",
                    "budget",
                    "preferences"
                ]
            }
        }

    return {
        "status": "completed",
        "final_answer": result.get("final_answer"),
    }