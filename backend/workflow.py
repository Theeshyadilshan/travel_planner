
import os
from dotenv import load_dotenv
import requests

from typing import Any, TypedDict, Optional

from pydantic import BaseModel, Field
from langchain_core.messages import SystemMessage, HumanMessage
from langchain_community.tools.tavily_search import TavilySearchResults

from langgraph.graph import START, END, StateGraph
from guardrail import check_travel_query
from llm import get_llm
load_dotenv()

# =====================================
# 1. TRAVEL STATE
# =====================================

class TravelState(TypedDict, total=False):
    session_id: str

    user_message: str
    conversation_history: list[dict[str, str]]

    origin: str
    destination: str
    departure_date: str
    return_date: str
    travelers: int
    budget: str
    preferences: str
    itinerary: str
    missing_fields: list[str]
    next_question: str
    status: str
    final_answer: str
    flight_data: Any
    hotel_data: Any
    is_allowed: bool
    guardrail_reason: str


# =====================================
# 2. STRUCTURED OUTPUT
# =====================================

class TripDetails(BaseModel):

    origin: Optional[str] = None
    destination: Optional[str] = None

    departure_date: Optional[str] = None
    return_date: Optional[str] = None

    travelers: Optional[int] = None

    budget: Optional[str] = None
    preferences: Optional[str] = None


# =====================================
# 3. LLM
# =====================================

llm = get_llm()

extractor = llm.with_structured_output(TripDetails)


def guardrail_node(state: TravelState):
    history = state.get("conversation_history", [])[-5:]
    pending_question = state.get("next_question")
    if pending_question:
        history = [*history, {"role": "assistant", "content": pending_question}]

    result = check_travel_query(state.get("user_message", ""), history)

    return {
        "is_allowed": result.is_travel_related,
        "guardrail_reason": result.reason
    }

def route_after_guardrail(state: TravelState):
    if state["is_allowed"]:
        return "intake_agent"

    return "rejected"

def rejected_node(state: TravelState):
    return {
        "status": "rejected",
        "final_answer": (
            "I'm a travel planning assistant. "
            "I can only help with travel-related questions. "
            "Please ask me about destinations, flights, "
            "hotels, itineraries, or travel budgets."
        )
    }
# =====================================
# 4. INTAKE AGENT
# =====================================

def intake_agent(state: TravelState):

    existing_details = {
        "origin": state.get("origin"),
        "destination": state.get("destination"),
        "departure_date": state.get("departure_date"),
        "return_date": state.get("return_date"),
        "travelers": state.get("travelers"),
        "budget": state.get("budget"),
        "preferences": state.get("preferences")
    }

    prompt = f"""
    You are a travel information extraction agent.

    Existing travel details:
    {existing_details}

    Conversation history:
    {state.get("conversation_history", [])}

    Pending assistant question:
    {state.get("next_question", "")}

    Latest user message:
    {state.get("user_message", "")}

    Extract travel information from the latest message.

    Rules:
    - Preserve previously collected information.
    - Update values if the user corrects them.
    - Never invent information.
    - Use YYYY-MM-DD for dates.
    - If the pending question asks for a return date and the user answers with a duration
      such as "after three weeks", calculate the return date from the existing departure_date.
      Add 21 days for three weeks and return the resulting date in YYYY-MM-DD format.
    - Do not leave return_date null when both the departure date and a clear return duration
      are available.
    - Use airport IATA codes when confidently identifiable.
    - Otherwise preserve the city name.
    - Return null for unknown values.
    """

    extracted = extractor.invoke([
        SystemMessage(
            content="Extract structured travel information."
        ),
        HumanMessage(content=prompt)
    ])

    updates = {
        key: value
        for key, value in extracted.model_dump().items()
        if value is not None
    }

    return updates


# =====================================
# 5. VALIDATION NODE
# =====================================

REQUIRED_FIELDS = [
    "origin",
    "destination",
    "departure_date",
    "return_date",
    "travelers"
]


def validate_trip(state: TravelState):

    missing = []

    for field in REQUIRED_FIELDS:

        value = state.get(field)

        if value is None or value == "":
            missing.append(field)

    return {
        "missing_fields": missing,
        "status": "collecting" if missing else "ready"
    }


# =====================================
# 6. ASK USER NODE
# =====================================

def ask_user(state: TravelState):

    questions = {

        "origin":
            "Which city or airport are you travelling from?",

        "destination":
            "Where would you like to travel?",

        "departure_date":
            "When would you like to depart?",

        "return_date":
            "When would you like to return?",

        "travelers":
            "How many people are travelling?"
    }

    missing = state.get("missing_fields", [])

    if not missing:
        return {"next_question": ""}

    question = questions[missing[0]]

    return {
        "next_question": question,
        "status": "collecting"
    }


# =====================================
# 7. CONDITIONAL ROUTING
# =====================================

def route_after_validation(state: TravelState):

    if state.get("missing_fields"):
        return "ask_user"

    return "flight_agent"


# =====================================
# 8. FLIGHT AGENT
# =====================================

def flight_agent(state: TravelState):

    key = os.getenv("AVIATIONSTACK_API_KEY")

    if not key:
        return {
            "flight_data": {
                "status": "unavailable",
                "message": "AVIATIONSTACK_API_KEY is missing."
            }
        }

    params = {
        "access_key": key,
        "dep_iata": state["origin"].upper(),
        "arr_iata": state["destination"].upper(),
        "limit": 10
    }

    try:

        response = requests.get(
            "https://api.aviationstack.com/v1/flights",
            params=params,
            timeout=25
        )

        payload = response.json()

        if response.status_code != 200 or payload.get("error"):

            return {
                "flight_data": {
                    "status": "error",
                    "message": payload.get("error", payload),
                    "results": []
                }
            }

        return {
            "flight_data": {
                "status": "ok",
                "source": "AviationStack",
                "results": payload.get("data", [])
            }
        }

    except Exception as exc:

        return {
            "flight_data": {
                "status": "error",
                "message": str(exc),
                "results": []
            }
        }


# =====================================
# 9. HOTEL AGENT
# =====================================

def hotel_agent(state: TravelState):

    key = os.getenv("TAVILY_API_KEY")

    if not key:
        return {
            "hotel_data": {
                "status": "unavailable",
                "message": "TAVILY_API_KEY is missing."
            }
        }

    query = (
        f"Hotels in {state['destination']} "
        f"from {state['departure_date']} "
        f"to {state['return_date']}. "
        f"Travelers: {state['travelers']}. "
        f"Budget: {state.get('budget', 'Not specified')}. "
        f"Preferences: {state.get('preferences', 'None')}."
    )

    try:

        search = TavilySearchResults(
            max_results=6,
            search_depth="advanced",
            include_answer=True
        )

        results = search.invoke({"query": query})

        return {
            "hotel_data": {
                "status": "ok",
                "source": "Tavily",
                "results": results
            }
        }

    except Exception as exc:

        return {
            "hotel_data": {
                "status": "error",
                "message": str(exc)
            }
        }


def last_two_research_results(data: Any) -> Any:
    if not isinstance(data, dict):
        return data

    results = data.get("results")
    if isinstance(results, list):
        return {**data, "results": results[-2:]}

    return data


def itinerary_agent(state: TravelState):
    history = state.get("conversation_history", [])
    flight_data = last_two_research_results(state.get("flight_data"))
    hotel_data = last_two_research_results(state.get("hotel_data"))
    prompt = f"""
        Create a practical travel itinerary using the supplied research.

        TRIP
        Origin airport IATA: {state['origin']}
        Destination airport IATA: {state['destination']}
        Departure: {state['departure_date']}
        Return: {state['return_date']}
        Travelers: {state['travelers']}
        Budget: {state.get('budget', 'Not specified')}
        Preferences: {state.get('preferences', 'Not specified')}

        FLIGHT RESEARCH (AviationStack)
        {flight_data}

        HOTEL RESEARCH (Tavily)
        {hotel_data}

        RECENT CONVERSATION
        {history}

        Requirements:
        - Clearly distinguish verified API/search results from suggestions and estimates.
        - Do not invent flight numbers, schedules, hotel prices, availability, or booking links.
        - If flight data is empty/unavailable, say so and give the user the exact next step.
        - Make a day-by-day itinerary appropriate to the trip dates.
        - Include practical transport, meal, and activity suggestions.
        - Mention that hotel search results are not live room availability and prices must be checked.
        - Keep it readable with headings and bullet points.
        """
    itinerary = llm.invoke([
        SystemMessage(
            content="You are an experienced travel-planning agent. Be accurate, transparent, and practical."
        ),
        HumanMessage(content=prompt),
    ])
    if not isinstance(itinerary.content, str):
        raise TypeError("The itinerary agent expected a text response.")
    return {"itinerary": itinerary.content}


def final_response_agent(state: TravelState):
    flight_data = last_two_research_results(state.get("flight_data", {}))
    hotel_data = last_two_research_results(state.get("hotel_data", {}))
    prompt = f"""
        Turn the research and itinerary into a helpful final response for the traveler.
        Keep important caveats. Do not claim that anything has been booked.
        Include a short 'Before you book' checklist.

        Itinerary:
        {state.get('itinerary', '')}

        Flight source data:
        {flight_data}

        Hotel search data:
        {hotel_data}
        """
    answer = llm.invoke([
        SystemMessage(
            content="You are the final response agent in a multi-agent travel planner. Be concise, clear, and honest."
        ),
        HumanMessage(content=prompt),
    ])
    if not isinstance(answer.content, str):
        raise TypeError("The final response agent expected a text response.")
    return {"final_answer": answer.content}
# =====================================
# 10. BUILD GRAPH
# =====================================

def build_travel_graph(checkpointer):

    graph = StateGraph(TravelState)

    graph.add_node("intake_agent", intake_agent)
    graph.add_node("guardrail_node", guardrail_node)
    graph.add_node("rejected", rejected_node)
    graph.add_node("validate_trip", validate_trip)
    graph.add_node("ask_user", ask_user)

    graph.add_node("flight_agent", flight_agent)
    graph.add_node("hotel_agent", hotel_agent)
    graph.add_node("itinerary_agent", itinerary_agent)
    graph.add_node("final_response_agent", final_response_agent)

    graph.add_edge(START, "guardrail_node")
    graph.add_conditional_edges(
        "guardrail_node",
        route_after_guardrail,
        {
            "intake_agent": "intake_agent",
            "rejected": "rejected"
        }
    )
    graph.add_edge("rejected", END)
    graph.add_edge("intake_agent", "validate_trip")

    graph.add_conditional_edges(
        "validate_trip",
        route_after_validation,
        {
            "ask_user": "ask_user",
            "flight_agent": "flight_agent"
        }
    )

    # If information is missing, stop and return a question.
    graph.add_edge("ask_user", END)

    # Run flight and hotel searches in parallel.
    graph.add_edge("flight_agent", "hotel_agent")
    graph.add_edge("hotel_agent", "itinerary_agent")
    graph.add_edge("itinerary_agent", "final_response_agent")
    graph.add_edge("final_response_agent", END)

    return graph.compile(checkpointer=checkpointer)
