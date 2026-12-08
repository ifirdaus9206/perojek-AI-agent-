import { GoogleGenAI } from '@google/genai';
import { db } from './db.js';
import { NonRetryableError } from './errors.js';

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const DAILY_TOKEN_CAP = Number(process.env.LLM_DAILY_TOKEN_CAP || 2_000_000);

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new NonRetryableError('Env GEMINI_API_KEY belum ditetapkan di worker');
  }
  return new GoogleGenAI({ apiKey });
}

async function tokensUsedToday(): Promise<number> {
  // Kira dari 00:00 waktu Malaysia (UTC+8)
  const now = new Date();
  const mytOffsetMs = 8 * 60 * 60 * 1000;
  const mytNow = new Date(now.getTime() + mytOffsetMs);
  mytNow.setUTCHours(0, 0, 0, 0);
  const startUtcIso = new Date(mytNow.getTime() - mytOffsetMs).toISOString();

  const { data } = await db
    .from('usage')
    .select('tokens_in, tokens_out')
    .gte('created_at', startUtcIso);
  return (data ?? []).reduce((sum, r) => sum + r.tokens_in + r.tokens_out, 0);
}

export async function ask(opts: {
  projectId: string | null;
  agent: string;
  system: string;
  user: string;
  maxTokens?: number;
}): Promise<string> {
  if ((await tokensUsedToday()) >= DAILY_TOKEN_CAP) {
    throw new NonRetryableError('Had token LLM harian dicapai. Tugas dihentikan tanpa ulang cuba.');
  }

  const ai = getClient();
  const res = await ai.models.generateContent({
    model: MODEL,
    contents: opts.user,
    config: {
      systemInstruction: opts.system,
      maxOutputTokens: opts.maxTokens ?? 1500,
    },
  });

  const tokensIn = res.usageMetadata?.promptTokenCount ?? 0;
  const tokensOut = res.usageMetadata?.candidatesTokenCount ?? 0;

  await db.from('usage').insert({
    project_id: opts.projectId,
    agent: opts.agent,
    model: MODEL,
    tokens_in: tokensIn,
    tokens_out: tokensOut,
  });

  return res.text ?? '';
}
