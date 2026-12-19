"""Summarisation service for the canary app."""

import os

import cohere
from anthropic import Anthropic
from openai import OpenAI

PRIMARY_MODEL = "gpt-4-32k"
REVIEW_MODEL = 'claude-3-sonnet-20240229'


def summarise(text: str) -> str:
    client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])
    resp = client.chat.completions.create(
        model=PRIMARY_MODEL,
        messages=[{"role": "user", "content": f"Summarise:\n{text}"}],
    )
    return resp.choices[0].message.content


def review(text: str) -> str:
    client = Anthropic()
    msg = client.messages.create(model=REVIEW_MODEL, max_tokens=512, messages=[{"role": "user", "content": text}])
    return msg.content[0].text


def classify(text: str) -> str:
    co = cohere.Client(os.environ["COHERE_API_KEY"])
    # The command line flag below is unrelated to any model name.
    command = os.environ.get("CANARY_COMMAND", "run")
    return co.chat(model="command", message=f"{command}: {text}").text
