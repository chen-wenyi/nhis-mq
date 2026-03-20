import OpenAI from 'openai';
import { zodResponseFormat } from 'openai/helpers/zod.mjs';
import { createUserPrompt, systemPrompt } from './prompt';
import { Schema } from './schema';

async function invokeChatCompletion(areas: string[]) {
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
  });
  const response = await client.chat.completions.parse({
    model: 'gpt-5-mini',
    messages: [
      {
        role: 'system',
        content: systemPrompt,
      },
      {
        role: 'user',
        content: createUserPrompt(areas),
      },
    ],
    response_format: zodResponseFormat(Schema, 'ThunderstormAISummary'),
  });
  return response.choices[0].message.parsed || [];
}
