from langchain_core.prompts import ChatPromptTemplate

from pydantic import BaseModel, Field

from llm import get_llm


class TravelGuardrail(BaseModel):
    is_travel_related: bool = Field(
        description=(
            "Whether the user's query is travel-related or a follow-up to "
            "a travel-planning conversation"
        )
    )
    reason: str = Field(
        description="Short explanation for the classification"
    )

llm=get_llm()
guardrail_llm = llm.with_structured_output(TravelGuardrail)

def check_travel_query(query: str,history: list[dict[str,str]]):
    prompt = ChatPromptTemplate.from_messages([
        (
            "system",
            """
            You are a context-aware travel query classifier.

            Classify the latest user message using the conversation history.
            Do not judge a short message in isolation. If it answers, clarifies,
            or continues a travel-planning question, allow it even when the
            message contains no travel keywords. Examples include "after three
            weeks", "Colombo next Monday", "two people", and "me and my wife".

            Allow only queries related to:
            - Trip planning and itineraries
            - Flights and airlines
            - Hotels and accommodation
            - Tourism and destinations
            - Transportation
            - Travel budgets and expenses
            - Visas and travel documentation
            - Travel-related food and activities

            Reject a request only when it is clearly unrelated to travel and
            is not a follow-up to a travel-related question. Do not reject an
            answer to a pending travel question merely because it is brief.

            Classify the latest user's query.
            """
        ),
        ("human", "Conversation history:\n{history}\n\nUser query:\n{query}")
    ])

    chain = prompt | guardrail_llm

    return chain.invoke({"query": query, "history": history})