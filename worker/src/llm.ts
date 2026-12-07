import Anthropic from '@anthropic-ai/sdk';
import { db } from './db.js';
import { NonRetryableError } from './errors.js';

const client = new Anthropic();
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-5';
const DAILY_TOKEN_CAP = Number(process.env.LLM_DAILY_TOKEN_CAP || 2_000_000);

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
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: opts.maxTokens ?? 1500,
    system: opts.system,
    messages: [{ role: 'user', content: opts.user }],
  });
  await db.from('usage').insert({
    project_id: opts.projectId,
    agent: opts.agent,
    model: MODEL,
    tokens_in: res.usage.input_tokens,
    tokens_out: res.usage.output_tokens,
  });
  return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
}
