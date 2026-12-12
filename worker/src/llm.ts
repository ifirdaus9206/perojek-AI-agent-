import { GoogleGenAI } from '@google/genai';
import { db, audit } from './db.js';
import { NonRetryableError } from './errors.js';
import { notifyOwner } from './notify.js';

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const DAILY_TOKEN_CAP = Number(process.env.LLM_DAILY_TOKEN_CAP || 2_000_000);
// Kadar anggaran tepat Gemini Flash Lite (RM setiap 1 juta token input vs output)
const EST_MYR_PER_M_INPUT = Number(process.env.EST_MYR_PER_M_INPUT || 0.45);
const EST_MYR_PER_M_OUTPUT = Number(process.env.EST_MYR_PER_M_OUTPUT || 1.8);
let warned80Date = '';

// Kitaran 24 jam rasmi MYT: 6:00 pagi hingga 5:59 pagi keesokan hari (reset tepat 6:00 pagi MYT)
function myt6amCycleStartIso(): { dateKey: string; startUtcIso: string } {
  const now = new Date();
  const mytOffsetMs = 8 * 60 * 60 * 1000;
  const mytNow = new Date(now.getTime() + mytOffsetMs);
  if (mytNow.getUTCHours() < 6) {
    mytNow.setUTCDate(mytNow.getUTCDate() - 1);
  }
  const dateKey = mytNow.toISOString().slice(0, 10);
  mytNow.setUTCHours(6, 0, 0, 0);
  const startUtcIso = new Date(mytNow.getTime() - mytOffsetMs).toISOString();
  return { dateKey, startUtcIso };
}

async function usageToday(projectId?: string | null): Promise<{ tokens: number; estMyr: number }> {
  const { startUtcIso } = myt6amCycleStartIso();
  let query = db.from('usage').select('tokens_in, tokens_out').gte('created_at', startUtcIso);
  if (projectId) {
    query = query.eq('project_id', projectId);
  }
  const { data } = await query;
  let tokensIn = 0;
  let tokensOut = 0;
  for (const r of data ?? []) {
    tokensIn += r.tokens_in ?? 0;
    tokensOut += r.tokens_out ?? 0;
  }
  const estMyr = (tokensIn / 1_000_000) * EST_MYR_PER_M_INPUT + (tokensOut / 1_000_000) * EST_MYR_PER_M_OUTPUT;
  return { tokens: tokensIn + tokensOut, estMyr };
}

// Penguatkuasaan had bajet harian projek di backend (kitaran 6:00 pagi – 5:59 pagi MYT)
async function enforceProjectDailyBudget(projectId: string | null): Promise<void> {
  if (!projectId) return;
  const { data: proj } = await db
    .from('projects')
    .select('name, daily_budget_myr')
    .eq('id', projectId)
    .maybeSingle();

  const budgetMyr = Number(proj?.daily_budget_myr ?? 0);
  if (budgetMyr <= 0) return;

  const { tokens: projTokens, estMyr } = await usageToday(projectId);

  if (estMyr >= budgetMyr) {
    await db
      .from('projects')
      .update({ status: 'paused', updated_at: new Date().toISOString() })
      .eq('id', projectId);
    await audit('worker', 'project_budget_exceeded', projectId, {
      est_myr: Number(estMyr.toFixed(4)),
      daily_budget_myr: budgetMyr,
      tokens_today: projTokens,
    });
    await notifyOwner(
      `[Hab Ejen · BAJET HARIAN HABIS]\nProjek "${proj?.name ?? projectId}" dijeda automatik (RM${estMyr.toFixed(2)} / RM${budgetMyr.toFixed(2)}).`
    );
    throw new NonRetryableError(
      `Had bajet harian projek dicapai (RM${estMyr.toFixed(2)} / RM${budgetMyr.toFixed(2)}). Projek dijeda automatik.`
    );
  }
}

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new NonRetryableError('Env GEMINI_API_KEY belum ditetapkan di worker');
  }
  return new GoogleGenAI({ apiKey });
}

export async function ask(opts: {
  projectId: string | null;
  agent: string;
  system: string;
  user: string;
  maxTokens?: number;
}): Promise<string> {
  const { tokens: usedBefore } = await usageToday();
  if (usedBefore >= DAILY_TOKEN_CAP) {
    await notifyOwner(
      `[Hab Ejen · HAD TOKEN 100%]\nPenggunaan hari ini (${usedBefore.toLocaleString()}) mencapai had ${DAILY_TOKEN_CAP.toLocaleString()}.`
    );
    throw new NonRetryableError('Had token LLM harian dicapai. Tugas dihentikan tanpa ulang cuba.');
  }

  // Semak had bajet harian projek sebelum memanggil Gemini API
  await enforceProjectDailyBudget(opts.projectId);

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

  const usedAfter = usedBefore + tokensIn + tokensOut;
  const { dateKey } = myt6amCycleStartIso();
  if (usedAfter >= DAILY_TOKEN_CAP * 0.8 && warned80Date !== dateKey) {
    warned80Date = dateKey;
    await notifyOwner(
      `[Hab Ejen · AMARAN TOKEN 80%]\nPenggunaan hari ini: ${usedAfter.toLocaleString()} / ${DAILY_TOKEN_CAP.toLocaleString()}.`
    );
  }

  return res.text ?? '';
}
