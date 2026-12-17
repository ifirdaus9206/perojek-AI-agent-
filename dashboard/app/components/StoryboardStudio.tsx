'use client';

import { useState, useTransition } from 'react';
import { renderStoryboardVideo, triggerCaptureApp } from '../actions';

export type StoryboardScene = {
  id: string;
  title: string;
  image_url: string;
  narration_ms: string;
  visual_prompt: string;
  source?: string;
};

export type StoryboardData = {
  deep_summary?: string;
  creative_idea?: string;
  play_store_url?: string | null;
  scenes?: StoryboardScene[];
  captured_at?: string;
} | null;

export function StoryboardStudio({
  projectId,
  projectName,
  initialData,
}: {
  projectId: string;
  projectName: string;
  initialData: StoryboardData;
}) {
  const [open, setOpen] = useState(Boolean(initialData?.scenes?.length));
  const [scenes, setScenes] = useState<StoryboardScene[]>(initialData?.scenes ?? []);
  const [characterStyle, setCharacterStyle] = useState<'human' | 'cat'>('cat');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function move(idx: number, dir: -1 | 1) {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= scenes.length) return;
    const copy = [...scenes];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    setScenes(copy);
  }

  function removeScene(idx: number) {
    setScenes((prev) => prev.filter((_, i) => i !== idx));
  }

  function updateField(idx: number, key: 'narration_ms' | 'visual_prompt', value: string) {
    setScenes((prev) => prev.map((s, i) => (i === idx ? { ...s, [key]: value } : s)));
  }

  function handleCapture() {
    const label = characterStyle === 'cat' ? '🐱 Kucing Lucu' : '👤 Orang';
    setStatusMsg(`Menghantar arahan (${label}) ke Studio Video PC untuk jana imej & cerita...`);
    const fd = new FormData();
    fd.set('project_id', projectId);
    fd.set('character_style', characterStyle);
    startTransition(async () => {
      await triggerCaptureApp(fd);
      setStatusMsg(
        `Tugas "Jana Cerita ${label}" sedang berjalan di PC anda (~20 saat). Skrin akan segar automatik apabila gambar siap!`
      );
    });
  }

  function handleRender() {
    if (!scenes.length) return;
    setStatusMsg('Menyimpan susunan gambar & menghantar ke Studio Video PC untuk render MP4...');
    const fd = new FormData();
    fd.set('project_id', projectId);
    fd.set('scenes_json', JSON.stringify(scenes));
    startTransition(async () => {
      await renderStoryboardVideo(fd);
      setStatusMsg(
        'Susunan video berjaya dihantar ke Studio Video PC! Tonton pratonton di "Kelulusan Menunggu" dalam ~30–45 saat.'
      );
    });
  }

  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid #e2e8f0' }}>
      <div className="actions-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <button type="button" className="btn" onClick={() => setOpen((v) => !v)}>
          {open
            ? 'Tutup Studio Gambar & Papan Cerita'
            : `Studio Gambar & Susun Video (${scenes.length} gambar)`}
        </button>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', background: '#e2e8f0', borderRadius: 999, padding: 2, gap: 2 }}>
            <button
              type="button"
              onClick={() => setCharacterStyle('human')}
              style={{
                border: 'none',
                borderRadius: 999,
                padding: '4px 10px',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                background: characterStyle === 'human' ? '#0f172a' : 'transparent',
                color: characterStyle === 'human' ? '#fff' : '#334155',
              }}
            >
              👤 Orang
            </button>
            <button
              type="button"
              onClick={() => setCharacterStyle('cat')}
              style={{
                border: 'none',
                borderRadius: 999,
                padding: '4px 10px',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                background: characterStyle === 'cat' ? '#f59e0b' : 'transparent',
                color: characterStyle === 'cat' ? '#0f172a' : '#334155',
              }}
            >
              🐱 Kucing Lucu
            </button>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={pending}
            onClick={handleCapture}
          >
            {pending ? 'Memproses...' : characterStyle === 'cat' ? 'Jana Cerita Kucing (PC)' : 'Jana Cerita Orang (PC)'}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          style={{
            marginTop: 8,
            padding: 8,
            borderRadius: 6,
            background: '#f0f9ff',
            border: '1px solid #bae6fd',
            color: '#0369a1',
            fontSize: 13,
          }}
        >
          {statusMsg}
        </div>
      )}

      {open && (
        <div style={{ marginTop: 12 }}>
          {initialData?.creative_idea && (
            <div
              style={{
                padding: 10,
                borderRadius: 8,
                background: '#f0fdf4',
                border: '1px solid #86efac',
                marginBottom: 10,
                fontSize: 13,
                lineHeight: 1.5,
              }}
            >
              <b>Idea Cerita AI ({projectName}):</b>
              <div style={{ marginTop: 4 }}>{initialData.creative_idea}</div>
            </div>
          )}

          {initialData?.deep_summary && (
            <div
              style={{
                padding: 10,
                borderRadius: 8,
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                marginBottom: 12,
                fontSize: 13,
                lineHeight: 1.5,
              }}
            >
              <b>Analisis Mendalam ({projectName}):</b>
              <div style={{ marginTop: 4 }}>{initialData.deep_summary}</div>
            </div>
          )}

          {scenes.length > 0 ? (
            <div style={{ display: 'grid', gap: 12 }}>
              {scenes.map((scene, idx) => (
                <div
                  key={scene.id || idx}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '110px minmax(0, 1fr)',
                    gap: 12,
                    padding: 10,
                    borderRadius: 8,
                    border: '1px solid #cbd5e1',
                    background: '#ffffff',
                    alignItems: 'start',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                      Babak {idx + 1}
                    </div>
                    <img
                      src={scene.image_url}
                      alt={scene.title}
                      style={{
                        width: '100%',
                        aspectRatio: '9 / 16',
                        objectFit: 'cover',
                        borderRadius: 6,
                        border: '1px solid #e2e8f0',
                        display: 'block',
                      }}
                    />
                    <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '4px 6px', fontSize: 12, flex: 1 }}
                        disabled={idx === 0}
                        onClick={() => move(idx, -1)}
                        title="Naikkan babak ini"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '4px 6px', fontSize: 12, flex: 1 }}
                        disabled={idx === scenes.length - 1}
                        onClick={() => move(idx, 1)}
                        title="Turunkan babak ini"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-outline"
                        style={{ padding: '4px 6px', fontSize: 12 }}
                        onClick={() => removeScene(idx)}
                        title="Buang babak ini"
                      >
                        ✕
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gap: 8, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{scene.title}</div>
                    <div className="field">
                      <label>Skrip Suara Bahasa Malaysia (Babak {idx + 1})</label>
                      <textarea
                        rows={2}
                        value={scene.narration_ms}
                        onChange={(e) => updateField(idx, 'narration_ms', e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>Arahan / Prompt Cerita</label>
                      <input
                        value={scene.visual_prompt}
                        onChange={(e) => updateField(idx, 'visual_prompt', e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              ))}

              <button
                type="button"
                className="btn btn-success"
                style={{ width: '100%' }}
                disabled={pending || !scenes.length}
                onClick={handleRender}
              >
                {pending
                  ? 'Menghantar ke Studio Video PC...'
                  : `Susun & Render ${scenes.length} Babak Jadi Video TikTok (PC)`}
              </button>
            </div>
          ) : (
            <div className="help">
              Belum ada gambar ditangkap. Klik <b>&quot;Ambil Gambar &amp; Analisis App (PC)&quot;</b> di atas untuk tangkap gambar terus dari dalam aplikasi anda dan bina papan cerita automatik.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
