# Waypoint Travel Planner Architecture

Waypoint is a React chat interface backed by a FastAPI service. The service uses a LangGraph workflow to collect trip details, look up flight and hotel information, and generate a travel plan. LangGraph checkpoints each conversation in SQLite using the browser-generated session ID as its thread ID.

## Demo

<video src="./1e1938fc-5761-4b1a-a3d6-6c3af116e412.mp4" controls muted playsinline>
  Your browser does not support embedded videos.
</video>

[Download or open the demo video](./1e1938fc-5761-4b1a-a3d6-6c3af116e412.mp4)

## Architecture

```mermaid
flowchart LR
    Traveler --> UI["React + TypeScript UI"]
    UI <--> LocalStorage["Browser localStorage<br/>sessions, titles, and chat messages"]
    UI -->|"/api/chat"| Vite["Vite development proxy"]
    UI -->|"/api/sessions/{id}"| Vite
    Vite -->|"/chat and /sessions/{id}"| API["FastAPI"]

    API --> Graph["LangGraph travel workflow"]
    API --> Saver["AsyncSqliteSaver"]
    Saver --> DB[("travel_planner.db")]
    Graph --> Groq["Groq LLM"]
    Graph --> AviationStack["AviationStack flights API"]
    Graph --> Tavily["Tavily hotel search"]

    Graph --> API
    API --> UI
```

The Vite proxy is for local development: it forwards requests from `/api` to the backend at `http://127.0.0.1:8000` and removes the `/api` prefix. A production deployment needs an equivalent frontend-to-backend route.

## Chat and trip-planning flow

```mermaid
flowchart TD
    Start([POST /chat]) --> Guardrail["Classify the message<br/>with conversation context"]
    Guardrail -->|Travel-related or follow-up| Intake["Extract and update trip details"]
    Guardrail -->|Clearly unrelated| Reject["Return travel-only response"]

    Intake --> Validate["Check required trip details"]
    Validate -->|Details missing| Ask["Ask for the next missing detail"]
    Ask --> SaveQuestion["Checkpoint conversation state"]
    SaveQuestion --> EndCollecting([Return collecting_information])

    Validate -->|Details complete| Flights["Search flights<br/>AviationStack"]
    Flights --> Hotels["Search hotels<br/>Tavily"]
    Hotels --> Itinerary["Generate itinerary<br/>Groq"]
    Itinerary --> Final["Compose final response<br/>Groq"]
    Final --> SaveResult["Checkpoint conversation state"]
    SaveResult --> EndComplete([Return completed])
    Reject --> EndRejected([Return rejected])
```

## Session lifecycle

1. The frontend creates a UUID with `crypto.randomUUID()` when the user starts a trip. It stores the session list, titles, messages, and active session in browser `localStorage`.
2. Each chat request sends `POST /chat` with `session_id` and `message`. FastAPI calls `graph.ainvoke` with that ID as LangGraph's `thread_id`.
3. If trip details are missing, the graph checkpoints the state and returns a follow-up question. The next message with the same session ID continues that thread.
4. Once the required details are available, the graph gathers flight and hotel research and generates a final itinerary.
5. Renaming a session updates its browser-local title. Deleting a session removes it from local storage and calls `DELETE /sessions/{session_id}` to remove its SQLite checkpoints.

## Main components

| Component | Responsibility |
| --- | --- |
| `frontend/src/App.tsx` | Session creation, selection, rename/delete controls, chat UI, and Markdown rendering |
| `frontend/vite.config.ts` | Local `/api` proxy to FastAPI |
| `backend/main.py` | FastAPI routes and application lifespan |
| `backend/workflow.py` | Travel state, guardrail, detail collection, research agents, and LangGraph topology |
| `backend/guardrail.py` | Context-aware travel-topic classification |
| `backend/llm.py` | Groq client configuration |
| `backend/database.py` | Async SQLite checkpoint lifecycle |

The workflow requires an origin, destination, departure date, return date, and traveler count. Budget and preferences are optional. The frontend session list is local to the browser; the conversation state is checkpointed on the backend.
