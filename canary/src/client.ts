// Multi-provider client used by the canary app.
import OpenAI from 'openai';

export const LEGACY_COMPLETION_MODEL = 'text-davinci-003';
export const REASONING_MODEL = "o1-preview";

export const VERTEX_ENDPOINT =
  'projects/canary/locations/us-central1/publishers/google/models/gemini-1.5-pro-002';

export const BEDROCK_MODEL_ID = 'us.anthropic.claude-v2:1';

export async function complete(prompt: string): Promise<string> {
  const client = new OpenAI();
  const res = await client.completions.create({ model: LEGACY_COMPLETION_MODEL, prompt });
  return res.choices[0].text;
}
