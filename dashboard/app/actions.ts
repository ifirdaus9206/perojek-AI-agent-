'use server';

import { revalidatePath } from 'next/cache';
import { db } from '@/lib/supabase';
import { audit } from '@/lib/audit';

const envName = (prefix: string, slug: string) =>
  `${prefix}_${slug.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

async function removeStorageUrls(urls: string[]): Promise<void> {
  const marker = '/storage/v1/object/public/videos/';
  const paths = urls
    .map((u) => {
      const idx = u.indexOf(marker);
      return idx >= 0 ? decodeURIComponent(u.slice(idx + marker.length).split('?')[0]) : null;
    })
    .filter((p): p is string => Boolean(p));

  if (paths.length) {
    await db.storage.from('videos').remove(paths).catch(() => {});
  }
}

function validatePublicHttpsUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('URL tidak sah');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('URL mesti bermula dengan https://');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    host === '::1' ||
    host === '0.0.0.0'
  ) {
    throw new Error('URL alamat dalaman atau persendirian tidak dibenarkan');
  }
  return parsed.toString();
}

export type PricingTier = {
  name: string;
  price_myr: number;
  cycle: 'once' | 'monthly' | 'yearly';
};

async function upsertProjectPricing(
  projectId: string,
  priceMyr: number,
  priceCycle: string,
  tiers?: PricingTier[]
): Promise<void> {
  const cleanTiers: PricingTier[] = Array.isArray(tiers)
    ? tiers
        .filter((t) => t.name.trim().length > 0 && Number.isFinite(t.price_myr) && t.price_myr >= 0)
        .slice(0, 4)
        .map((t) => ({
          name: t.name.trim().slice(0, 32),
          price_myr: Math.round(t.price_myr * 100) / 100,
          cycle: t.cycle === 'monthly' || t.cycle === 'yearly' ? t.cycle : 'once',
        }))
    : [];

  const firstPaid = cleanTiers.find((t) => t.price_myr > 0);
  const safePrice = firstPaid
    ? firstPaid.price_myr
    : Number.isFinite(priceMyr) && priceMyr >= 0
      ? Math.round(priceMyr * 100) / 100
      : 0;
  const safeCycle = firstPaid
    ? firstPaid.cycle
    : priceCycle === 'monthly' || priceCycle === 'yearly'
      ? priceCycle
      : 'once';
  const now = new Date().toISOString();

  const { data: existing } = await db
    .from('project_profiles')
    .select('verified_facts')
    .eq('project_id', projectId)
    .maybeSingle();

  const prevFacts = (existing?.verified_facts as any) ?? {};
  const nextFacts = {
    ...prevFacts,
    price_myr: safePrice,
    price_cycle: safeCycle,
    ...(tiers ? { pricing_tiers: cleanTiers } : {}),
  };

  if (existing) {
    await db
      .from('project_profiles')
      .update({ verified_facts: nextFacts, updated_at: now })
      .eq('project_id', projectId);
  } else {
    await db.from('project_profiles').insert({
      project_id: projectId,
      raw_profile: '',
      verified_facts: nextFacts,
      updated_at: now,
    });
  }
}

export type AddProjectState = { error?: string; ok?: string } | null;

export async function addProject(_prev: AddProjectState, formData: FormData): Promise<AddProjectState> {
  try {
    const slug = String(formData.get('slug') || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-');
    if (!/^[a-z0-9-]+$/.test(slug)) {
      return { error: 'Slug hanya boleh guna huruf kecil, nombor dan sengkang (-).' };
    }

    let rawUrl = String(formData.get('url') || '').trim();
    if (rawUrl && !/^https?:\/\//i.test(rawUrl)) {
      rawUrl = `https://${rawUrl}`;
    }
    const url = validatePublicHttpsUrl(rawUrl);

    const budget = Number(formData.get('budget') || 0);
    if (!Number.isFinite(budget) || budget < 0) {
      return { error: 'Bajet harian mesti nombor 0 atau lebih.' };
    }

    const { data, error } = await db
      .from('projects')
      .insert({
        slug,
        name: String(formData.get('name') || '').trim() || slug,
        url,
        toyyibpay_category_code: String(formData.get('category') || '').trim() || null,
        secret_env_key: envName('TOYYIBPAY_SECRET_KEY', slug),
        database_env_key: envName('DATABASE_URL', slug),
        daily_budget_myr: budget,
      })
      .select('id')
      .single();
    if (error) return { error: `Gagal simpan projek: ${error.message}` };

    const tiers: PricingTier[] = [];
    for (let i = 0; i < 4; i++) {
      const tName = String(formData.get(`tier_name_${i}`) || '').trim();
      const tPrice = Number(formData.get(`tier_price_${i}`) || 0);
      const tCycleRaw = String(formData.get(`tier_cycle_${i}`) || 'monthly').trim();
      const tCycle: PricingTier['cycle'] =
        tCycleRaw === 'once' || tCycleRaw === 'yearly' ? tCycleRaw : 'monthly';
      if (tName) {
        tiers.push({ name: tName, price_myr: Number.isFinite(tPrice) && tPrice >= 0 ? tPrice : 0, cycle: tCycle });
      }
    }
    const priceMyr = Number(formData.get('price_myr') || 0);
    const priceCycle = String(formData.get('price_cycle') || 'once').trim();
    await upsertProjectPricing(data.id, priceMyr, priceCycle, tiers.length ? tiers : undefined);

    await db.from('tasks').insert({
      project_id: data.id,
      agent: 'orchestrator',
      kind: 'onboard',
      worker_role: 'cloud',
      priority: 10,
      payload: {},
    });
    await audit('owner', 'project_added', data.id, { slug, url });
    revalidatePath('/');
    return { ok: `Projek "${slug}" berjaya didaftarkan! Ejen sedang menjalankan pendaftaran awal (tunggu ~15 saat & muat semula).` };
  } catch (err: any) {
    return { error: err?.message ?? 'Ralat tidak dijangka semasa mendaftar projek.' };
  }
}

export async function decideApproval(formData: FormData) {
  const id = String(formData.get('id') || '').trim();
  if (!id) throw new Error('ID kelulusan tidak sah');

  const rawDecision = String(formData.get('decision') || '').trim();
  if (rawDecision !== 'approved' && rawDecision !== 'rejected') {
    throw new Error(`Keputusan tidak sah: ${rawDecision}`);
  }
  const decision = rawDecision;
  const rejectionReason = String(formData.get('rejection_reason') || '').trim() || null;
  const editedSummary = String(formData.get('edited_summary') || '').trim() || null;

  // Hanya kemas kini jika masih 'pending' untuk elak klik berganda (race condition)
  const { data: appr, error } = await db
    .from('approvals')
    .update({
      decision,
      edited_summary: decision === 'approved' ? editedSummary : null,
      rejection_reason: decision === 'rejected' ? rejectionReason : null,
      decided_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('decision', 'pending')
    .select('task_id, project_id, kind, summary')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!appr) {
    revalidatePath('/');
    return;
  }

  const now = new Date().toISOString();

  if (decision === 'approved') {
    await db.from('tasks').update({ status: 'done', updated_at: now }).eq('id', appr.task_id);

    if (appr.kind === 'onboarding') {
      await db.from('projects').update({ status: 'active', updated_at: now }).eq('id', appr.project_id);
    }

    if (appr.kind === 'content') {
      // Cari aset kandungan berkaitan & hantar tugas render video ke PC Video Studio (Mod Hybrid)
      const { data: asset } = await db
        .from('content_assets')
        .select('id, caption, script')
        .eq('approval_id', id)
        .maybeSingle();

      if (asset?.id) {
        await db
          .from('content_assets')
          .update({
            status: 'video_queued',
            ...(editedSummary ? { script: editedSummary } : {}),
            updated_at: now,
          })
          .eq('id', asset.id);
      }

      await db.from('tasks').insert({
        project_id: appr.project_id,
        agent: 'studio-video',
        kind: 'video_gen',
        worker_role: 'pc-video',
        priority: 40,
        dedupe_key: `video_gen:${id}`,
        payload: {
          approval_id: id,
          source_task_id: appr.task_id,
          asset_id: asset?.id ?? null,
          script: editedSummary ?? asset?.script ?? '',
          caption: asset?.caption ?? '',
        },
      });
    }

    if (appr.kind === 'storyboard') {
      // Baca susunan 2 babak TEPAT daripada tugasan asal (appr.task_id) supaya setiap video ada imej & ayat BERLAINAN!
      const [{ data: srcTask }, { data: prof }] = await Promise.all([
        db.from('tasks').select('result').eq('id', appr.task_id).maybeSingle(),
        db.from('project_profiles').select('verified_facts').eq('project_id', appr.project_id).maybeSingle(),
      ]);

      const taskScenes: any[] = Array.isArray((srcTask?.result as any)?.scenes)
        ? (srcTask!.result as any).scenes
        : [];
      const scenes: any[] =
        taskScenes.length > 0 ? taskScenes : ((prof?.verified_facts as any)?.storyboard?.scenes ?? []);
      const combinedScript =
        editedSummary ||
        scenes.map((s: any) => s.narration_ms).filter(Boolean).join(' ') ||
        'Tonton demo aplikasi ini sekarang dan klik pautan di bio!';

      const { data: asset } = await db
        .from('content_assets')
        .insert({
          project_id: appr.project_id,
          platform: 'tiktok',
          caption: `${scenes[0]?.narration_ms ?? ''} Klik pautan di bio!`,
          script: combinedScript,
          status: 'video_queued',
        })
        .select('id')
        .single();

      await db.from('tasks').insert({
        project_id: appr.project_id,
        agent: 'studio-video',
        kind: 'video_gen',
        worker_role: 'pc-video',
        priority: 20,
        dedupe_key: `video_gen_sb:${id}`,
        payload: {
          approval_id: id,
          source_task_id: appr.task_id,
          asset_id: asset?.id ?? null,
          script: combinedScript,
          caption: `${scenes[0]?.narration_ms ?? ''} Klik pautan di bio!`,
          custom_scenes: scenes,
        },
      });
    }

    if (appr.kind === 'video') {
      // Video diluluskan pemilik: JANGAN hantar ke TikTok lagi — simpan & susun mengikut Hari 1, Hari 2, ... dalam fail projek!
      const { data: asset } = await db
        .from('content_assets')
        .select('id, caption, script, video_url')
        .eq('approval_id', id)
        .maybeSingle();

      // Kira nombor hari seterusnya untuk projek ini (Hari 1, Hari 2, Hari 3, ...)
      const { count: approvedCount } = await db
        .from('content_assets')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', appr.project_id)
        .eq('status', 'approved');
      const dayNumber = (approvedCount ?? 0) + 1;

      const { data: prof } = await db
        .from('project_profiles')
        .select('verified_facts')
        .eq('project_id', appr.project_id)
        .maybeSingle();

      const facts = (prof?.verified_facts as any) ?? {};
      const scenes: any[] = Array.isArray(facts?.storyboard?.scenes) ? facts.storyboard.scenes : [];
      const sceneImageUrls = scenes.map((s: any) => s.image_url).filter(Boolean);

      const finalCaption = `[HARI ${dayNumber}] ${(editedSummary ?? asset?.caption ?? '').replace(/^\[HARI \d+\]\s*/i, '')}`.trim();

      if (asset?.id) {
        await db
          .from('content_assets')
          .update({
            status: 'approved',
            caption: finalCaption,
            claim_warnings: sceneImageUrls, // Simpan pautan imej babak hari ini untuk paparan galeri Hari N
            updated_at: now,
          })
          .eq('id', asset.id);
      }

      // Kosongkan scenes lama daripada storyboard aktif & simpan ayat lepas supaya imej & ayat SAMA tidak pernah diulang!
      const pastScripts: string[] = Array.isArray(facts.past_scripts) ? facts.past_scripts.slice(-10) : [];
      const openingLine = scenes[0]?.narration_ms || asset?.script?.slice(0, 120) || '';
      const nextScripts = openingLine ? [...pastScripts, openingLine].slice(-12) : pastScripts;

      await db
        .from('project_profiles')
        .update({
          verified_facts: {
            ...facts,
            past_scripts: nextScripts,
            storyboard: { ...(facts.storyboard ?? {}), scenes: [] },
          },
          updated_at: now,
        })
        .eq('project_id', appr.project_id);

      // Hantar tugas 'archive_day' ke PC untuk susun fail ke folder projects/<slug>/Hari-<N>/
      await db.from('tasks').insert({
        project_id: appr.project_id,
        agent: 'studio-video',
        kind: 'archive_day',
        worker_role: 'pc-video',
        priority: 15,
        dedupe_key: `archive_day:${id}`,
        payload: {
          day_number: dayNumber,
          asset_id: asset?.id ?? null,
          video_url: asset?.video_url ?? '',
          image_urls: sceneImageUrls,
          caption: finalCaption,
          script: asset?.script ?? '',
        },
      });
    }
  } else {
    await db.from('tasks').update({ status: 'cancelled', updated_at: now }).eq('id', appr.task_id);

    // Auto-padam fail video / imej yang DITOLAK daripada Supabase Storage & pangkalan data
    const summaryText = String((appr as any).summary ?? '');
    const mediaUrls = summaryText.match(/https:\/\/[^\s]+\.(?:mp4|png|jpg|jpeg|webp)/gi) ?? [];
    if (mediaUrls.length) {
      await removeStorageUrls(mediaUrls);
    }
    if (appr.kind === 'video') {
      // Lindungi video yang sudah diluluskan: hanya padam draf yang belum diluluskan
      await db.from('content_assets').delete().eq('approval_id', id).neq('status', 'approved');
    }
    if (appr.kind === 'storyboard' && appr.project_id) {
      const { data: prof } = await db
        .from('project_profiles')
        .select('verified_facts')
        .eq('project_id', appr.project_id)
        .maybeSingle();
      if (prof?.verified_facts && (prof.verified_facts as any).storyboard) {
        const nextFacts = { ...(prof.verified_facts as any) };
        nextFacts.storyboard = { ...nextFacts.storyboard, scenes: [] };
        await db
          .from('project_profiles')
          .update({ verified_facts: nextFacts, updated_at: now })
          .eq('project_id', appr.project_id);
      }
    }
  }

  await audit('owner', `approval_${decision}`, appr.project_id, {
    approval_id: id,
    kind: appr.kind,
    rejection_reason: rejectionReason,
  });
  revalidatePath('/');
}

export async function retryTask(formData: FormData) {
  const taskId = String(formData.get('task_id') || '').trim();
  if (!taskId) return;

  const now = new Date().toISOString();
  const { data } = await db
    .from('tasks')
    .update({
      status: 'queued',
      attempts: 0,
      error: null,
      locked_at: null,
      worker_id: null,
      run_after: now,
      updated_at: now,
    })
    .eq('id', taskId)
    .eq('status', 'failed')
    .select('project_id, kind')
    .maybeSingle();

  if (data) {
    await audit('owner', 'task_manual_retry', data.project_id, { task_id: taskId, kind: data.kind });
  }
  revalidatePath('/');
}

export async function deleteTask(formData: FormData) {
  const taskId = String(formData.get('task_id') || '').trim();
  if (!taskId) return;

  // Benarkan padam mana-mana rekod tugas yang tidak sedang berjalan
  const { data } = await db
    .from('tasks')
    .delete()
    .eq('id', taskId)
    .in('status', ['done', 'cancelled', 'failed', 'awaiting_approval'])
    .select('project_id, kind, status')
    .maybeSingle();

  if (data) {
    await audit('owner', 'task_deleted', data.project_id, {
      task_id: taskId,
      kind: data.kind,
      status: data.status,
    });
  }
  revalidatePath('/');
}

export async function clearProjectTasks(formData: FormData) {
  const projectId = String(formData.get('project_id') || '').trim();
  if (!projectId) return;

  await db
    .from('tasks')
    .delete()
    .eq('project_id', projectId)
    .in('status', ['done', 'cancelled', 'failed']);

  await audit('owner', 'tasks_cleared', projectId, {});
  revalidatePath('/');
}

export async function toggleVideoPosted(formData: FormData) {
  const assetId = String(formData.get('asset_id') || '').trim();
  const currentStatus = String(formData.get('status') || '').trim();
  if (!assetId) return;

  const nextStatus = currentStatus === 'published' ? 'approved' : 'published';
  await db
    .from('content_assets')
    .update({ status: nextStatus, updated_at: new Date().toISOString() })
    .eq('id', assetId)
    .in('status', ['approved', 'published']);

  revalidatePath('/');
}

export async function toggleProjectAutoDaily(formData: FormData) {
  const projectId = String(formData.get('project_id') || '').trim();
  const nextVal = String(formData.get('auto_daily') || '') === 'true';
  if (!projectId) return;

  const now = new Date().toISOString();
  const { data: existing } = await db
    .from('project_profiles')
    .select('verified_facts')
    .eq('project_id', projectId)
    .maybeSingle();

  const prevFacts = (existing?.verified_facts as any) ?? {};
  const nextFacts = { ...prevFacts, auto_daily: nextVal };

  if (existing) {
    await db
      .from('project_profiles')
      .update({ verified_facts: nextFacts, updated_at: now })
      .eq('project_id', projectId);
  } else {
    await db.from('project_profiles').insert({
      project_id: projectId,
      raw_profile: '',
      verified_facts: nextFacts,
      updated_at: now,
    });
  }

  // Bila suis ditutup (OFF): hentikan projek & batalkan SERTA-MERTA semua tugas queued/running supaya gambar/video berhenti terus!
  if (!nextVal) {
    await db
      .from('projects')
      .update({ status: 'paused', updated_at: now })
      .eq('id', projectId);
    await db
      .from('tasks')
      .update({
        status: 'cancelled',
        error: 'Dihentikan oleh suis OFF pemilik',
        finished_at: now,
      })
      .eq('project_id', projectId)
      .in('status', ['queued', 'running']);
  } else {
    await db
      .from('projects')
      .update({ status: 'active', updated_at: now })
      .eq('id', projectId);
  }

  await audit('owner', nextVal ? 'project_auto_daily_on' : 'project_auto_daily_off', projectId, {});
  revalidatePath('/');
}

export async function toggleProjectPause(formData: FormData) {
  const projectId = String(formData.get('project_id') || '').trim();
  const currentStatus = String(formData.get('status') || '').trim();
  if (!projectId || (currentStatus !== 'active' && currentStatus !== 'paused')) return;

  const nextStatus = currentStatus === 'active' ? 'paused' : 'active';
  await db
    .from('projects')
    .update({ status: nextStatus, updated_at: new Date().toISOString() })
    .eq('id', projectId);
  await audit('owner', nextStatus === 'paused' ? 'project_paused' : 'project_resumed', projectId, {});
  revalidatePath('/');
}

export async function updateProject(formData: FormData) {
  const projectId = String(formData.get('project_id') || '').trim();
  if (!projectId) throw new Error('ID projek tidak sah');

  const name = String(formData.get('name') || '').trim();
  if (!name) throw new Error('Nama aplikasi wajib diisi');

  const url = validatePublicHttpsUrl(String(formData.get('url') || ''));
  const budget = Number(formData.get('budget') || 0);
  if (!Number.isFinite(budget) || budget < 0) {
    throw new Error('Had bajet harian mesti nombor 0 atau lebih');
  }
  const hasCategoryField = formData.has('category');
  const category = String(formData.get('category') || '').trim() || null;

  const { error } = await db
    .from('projects')
    .update({
      name,
      url,
      ...(hasCategoryField ? { toyyibpay_category_code: category } : {}),
      daily_budget_myr: budget,
      updated_at: new Date().toISOString(),
    })
    .eq('id', projectId);
  if (error) throw new Error(error.message);

  const tiers: PricingTier[] = [];
  for (let i = 0; i < 4; i++) {
    const tName = String(formData.get(`tier_name_${i}`) || '').trim();
    const tPrice = Number(formData.get(`tier_price_${i}`) || 0);
    const tCycleRaw = String(formData.get(`tier_cycle_${i}`) || 'monthly').trim();
    const tCycle: PricingTier['cycle'] =
      tCycleRaw === 'once' || tCycleRaw === 'yearly' ? tCycleRaw : 'monthly';
    if (tName) {
      tiers.push({ name: tName, price_myr: Number.isFinite(tPrice) && tPrice >= 0 ? tPrice : 0, cycle: tCycle });
    }
  }

  const priceMyr = Number(formData.get('price_myr') || 0);
  const priceCycle = String(formData.get('price_cycle') || 'once').trim();
  await upsertProjectPricing(projectId, priceMyr, priceCycle, tiers);

  await audit('owner', 'project_updated', projectId, { name, url, daily_budget_myr: budget, tiers_count: tiers.length });
  revalidatePath('/');
}

export async function deleteProject(formData: FormData) {
  const projectId = String(formData.get('project_id') || '').trim();
  if (!projectId) return;

  const { data: existing } = await db
    .from('projects')
    .select('slug, name')
    .eq('id', projectId)
    .maybeSingle();

  const { error } = await db.from('projects').delete().eq('id', projectId);
  if (error) throw new Error(error.message);

  await audit('owner', 'project_deleted', null, {
    deleted_project_id: projectId,
    slug: existing?.slug ?? null,
    name: existing?.name ?? null,
  });
  revalidatePath('/');
}

export async function triggerProjectTask(formData: FormData) {
  const projectId = String(formData.get('project_id') || '').trim();
  const kind = String(formData.get('kind') || '').trim();
  const allowed: Record<string, { agent: string; priority: number }> = {
    onboard: { agent: 'orchestrator', priority: 10 },
    site_sync: { agent: 'penyelidik', priority: 25 },
    research: { agent: 'penyelidik', priority: 45 },
    content: { agent: 'penulis-kandungan', priority: 35 },
    analyze: { agent: 'analisis', priority: 55 },
  };
  const cfg = allowed[kind];
  if (!projectId || !cfg) return;

  await db.from('tasks').insert({
    project_id: projectId,
    agent: cfg.agent,
    kind,
    worker_role: 'cloud',
    priority: cfg.priority,
    payload: { manual_trigger: true },
  });
  await audit('owner', `manual_trigger_${kind}`, projectId, { kind });
  revalidatePath('/');
}

export async function triggerCaptureApp(formData: FormData) {
  const projectId = String(formData.get('project_id') || '').trim();
  const characterStyle = String(formData.get('character_style') || 'human') === 'cat' ? 'cat' : 'human';
  if (!projectId) return;

  // Elak klik berganda bertindih jika projek ini sudah ada capture_app yang sedang berjalan / menunggu
  const { count } = await db
    .from('tasks')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .eq('kind', 'capture_app')
    .in('status', ['queued', 'running']);
  if ((count ?? 0) > 0) {
    revalidatePath('/');
    return;
  }

  await db.from('tasks').insert({
    project_id: projectId,
    agent: 'studio-video',
    kind: 'capture_app',
    worker_role: 'pc-video',
    priority: 15,
    payload: { manual_trigger: true, character_style: characterStyle },
  });
  await audit('owner', 'manual_trigger_capture_app', projectId, {});
  revalidatePath('/');
}

export async function renderStoryboardVideo(formData: FormData) {
  const projectId = String(formData.get('project_id') || '').trim();
  const scenesRaw = String(formData.get('scenes_json') || '[]');
  if (!projectId) return;

  let scenes: Array<{ id?: string; title?: string; image_url?: string; narration_ms: string; visual_prompt?: string }> = [];
  try {
    const parsed = JSON.parse(scenesRaw);
    if (Array.isArray(parsed)) scenes = parsed.slice(0, 8);
  } catch {
    throw new Error('Format susunan papan cerita tidak sah');
  }
  if (!scenes.length) throw new Error('Sekurang-kurangnya 1 babak diperlukan');

  // Simpan susunan & suntingan terkini ke project_profiles.verified_facts.storyboard
  const { data: existing } = await db
    .from('project_profiles')
    .select('verified_facts, raw_profile')
    .eq('project_id', projectId)
    .maybeSingle();

  const prevBoard = (existing?.verified_facts as any)?.storyboard ?? {};
  await db.from('project_profiles').upsert({
    project_id: projectId,
    raw_profile: existing?.raw_profile ?? '',
    verified_facts: {
      ...(existing?.verified_facts ?? {}),
      storyboard: { ...prevBoard, scenes },
    },
    updated_at: new Date().toISOString(),
  });

  const combinedScript = scenes.map((s) => s.narration_ms).join(' ');
  const { data: asset } = await db
    .from('content_assets')
    .insert({
      project_id: projectId,
      platform: 'tiktok',
      caption: `${scenes[0]?.narration_ms ?? ''} Klik pautan di bio!`,
      script: combinedScript,
      status: 'video_queued',
    })
    .select('id')
    .single();

  await db.from('tasks').insert({
    project_id: projectId,
    agent: 'studio-video',
    kind: 'video_gen',
    worker_role: 'pc-video',
    priority: 20,
    payload: {
      asset_id: asset?.id ?? null,
      script: combinedScript,
      caption: `${scenes[0]?.narration_ms ?? ''} Klik pautan di bio!`,
      custom_scenes: scenes,
    },
  });

  await audit('owner', 'storyboard_render_queued', projectId, { scenes_count: scenes.length });
  revalidatePath('/');
}

export async function deleteVideoAsset(formData: FormData) {
  const assetId = String(formData.get('asset_id') || '').trim();
  if (!assetId) return;

  const { data: asset } = await db
    .from('content_assets')
    .select('id, project_id, video_url, approval_id')
    .eq('id', assetId)
    .maybeSingle();

  if (!asset) return;
  if (asset.video_url) {
    await removeStorageUrls([asset.video_url]);
  }
  if (asset.approval_id) {
    await db
      .from('approvals')
      .update({ decision: 'rejected', rejection_reason: 'Dipadam oleh pemilik', decided_at: new Date().toISOString() })
      .eq('id', asset.approval_id)
      .eq('decision', 'pending');
  }
  await db.from('content_assets').delete().eq('id', assetId);
  await audit('owner', 'video_deleted', asset.project_id, { asset_id: assetId });
  revalidatePath('/');
}

export async function deleteStoryboardImage(formData: FormData) {
  const projectId = String(formData.get('project_id') || '').trim();
  const imageUrl = String(formData.get('image_url') || '').trim();
  if (!projectId || !imageUrl) return;

  await removeStorageUrls([imageUrl]);

  const { data: prof } = await db
    .from('project_profiles')
    .select('verified_facts')
    .eq('project_id', projectId)
    .maybeSingle();

  const facts = (prof?.verified_facts as any) ?? {};
  const scenes: any[] = Array.isArray(facts?.storyboard?.scenes) ? facts.storyboard.scenes : [];
  const remaining = scenes.filter((s: any) => s.image_url !== imageUrl);

  await db
    .from('project_profiles')
    .update({
      verified_facts: {
        ...facts,
        storyboard: { ...(facts.storyboard ?? {}), scenes: remaining },
      },
      updated_at: new Date().toISOString(),
    })
    .eq('project_id', projectId);

  await audit('owner', 'storyboard_image_deleted', projectId, { image_url: imageUrl });
  revalidatePath('/');
}

export async function toggleKillSwitch() {
  const { data } = await db.from('settings').select('value').eq('key', 'global_paused').maybeSingle();
  const next = data?.value !== true;
  await db.from('settings').upsert({ key: 'global_paused', value: next });
  await audit('owner', next ? 'kill_switch_on' : 'kill_switch_off', null, {});
  revalidatePath('/');
}
