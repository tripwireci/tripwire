You are a strict data-extraction function. Read the official documentation text below for the provider "{provider}" and extract every model that has a published shutdown, retirement, end-of-life, or discontinuation date.

Return ONLY one JSON object, with no prose and no Markdown fences, matching exactly this schema:

{{
  "provider": "{provider}",
  "entries": [
    {{
      "provider": "{provider}",
      "model_id": "<exact API model identifier as a developer would type it in code>",
      "shutdown_date": "YYYY-MM-DD",
      "deprecated_date": "YYYY-MM-DD or null",
      "replacement": "<exact recommended replacement model identifier, or null>",
      "source_url": "<one of the source URLs listed below>",
      "notes": null
    }}
  ]
}}

Rules:
- Include only models with an explicit calendar shutdown/retirement date in the text. Never guess or infer dates.
- One entry per exact model identifier. If a row lists several identifiers, emit one entry for each.
- Use the API identifier, not the marketing name (for example "gpt-4-32k", not "GPT-4 32K").
- Convert all dates to ISO YYYY-MM-DD. If only a month is given, skip that model.
- Prefer the exact API model ID column when present. Otherwise, for separate "Model name" and "Model version" columns (Azure OpenAI), emit <model>-<version> when the version is a date or version string, for example gpt-4o-2024-05-13.
- For "replacement", emit the exact replacement or recommended model ID from the page, including adjacent columns and recommendations shared by a group of rows. Emit null only for explicit "None" or when no replacement is provided.
- Do not include any field that is not in the schema.
- If nothing qualifies, return {{"provider": "{provider}", "entries": []}}.

Source URLs:
{urls}

Documentation text:
<<<BEGIN DOCUMENT>>>
{document}
<<<END DOCUMENT>>>
