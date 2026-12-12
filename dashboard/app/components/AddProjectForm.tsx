'use client';

import { useActionState, useState } from 'react';
import { addProject, type AddProjectState } from '../actions';

export function AddProjectForm() {
  const [open, setOpen] = useState(false);
  const [state, formAction, isPending] = useActionState<AddProjectState, FormData>(addProject, null);
  const [slug, setSlug] = useState('');
  const [url, setUrl] = useState('');
  const [budget, setBudget] = useState('10');

  const cleanSlug = slug.trim().toLowerCase().replace(/\s+/g, '-');
  const slugValid = cleanSlug === '' || /^[a-z0-9-]+$/.test(cleanSlug);
  const budgetValid = budget === '' || (Number.isFinite(Number(budget)) && Number(budget) >= 0);
  const envKeyPreview = cleanSlug
    ? `TOYYIBPAY_SECRET_KEY_${cleanSlug.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
    : '';

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={open ? 'btn' : 'btn btn-primary'}
        style={{ marginBottom: 12 }}
      >
        {open ? 'Tutup Borang Tambah Aplikasi' : '+ Tambah Aplikasi Baharu'}
      </button>

      {state?.ok && !open && (
        <div className="card" style={{ background: '#dcfce7', borderColor: '#86efac', color: '#166534', fontSize: 13 }}>
          <b>Berjaya!</b> {state.ok}
        </div>
      )}

      {open && (
        <form action={formAction} className="card form-grid">
          {state?.error && (
            <div className="form-full" style={{ padding: 10, borderRadius: 6, background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b', fontSize: 13 }}>
              <b>Ralat:</b> {state.error}
            </div>
          )}
          {state?.ok && (
            <div className="form-full" style={{ padding: 10, borderRadius: 6, background: '#dcfce7', border: '1px solid #86efac', color: '#166534', fontSize: 13 }}>
              <b>Berjaya!</b> {state.ok}
            </div>
          )}

          <div className="field">
            <label htmlFor="slug">Slug Projek *</label>
            <input
              id="slug"
              name="slug"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/\s+/g, '-'))}
              placeholder="cth: snap-stok-ai"
              autoCapitalize="none"
              autoCorrect="off"
              required
            />
            <span className="help">
              Huruf kecil, nombor dan sengkang (-) sahaja.
              {!slugValid && <b style={{ color: '#dc2626' }}> Format slug tidak sah.</b>}
            </span>
            {cleanSlug && slugValid && (
              <span className="help">
                Pratonton: <code>hab-agent/{cleanSlug}</code> · ENV: <code>{envKeyPreview}</code>
              </span>
            )}
          </div>

          <div className="field">
            <label htmlFor="name">Nama Aplikasi</label>
            <input id="name" name="name" placeholder="cth: Snap Stok AI" />
            <span className="help">Nama paparan mesra pengguna di papan pemuka.</span>
          </div>

          <div className="field form-full">
            <label htmlFor="url">Pautan Aplikasi (HTTPS) *</label>
            <input
              id="url"
              name="url"
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://aplikasi-anda.vercel.app"
              required
            />
            <span className="help">
              Mesti bermula dengan <code>https://</code> (pautan ini juga akan dipaparkan dalam video &amp; kapsyen TikTok).
            </span>
          </div>

          <div className="field form-full" style={{ background: '#f8fafc', padding: 10, borderRadius: 8, border: '1px solid #e2e8f0' }}>
            <label style={{ fontWeight: 700, marginBottom: 6, display: 'block' }}>
              Senarai Harga Jualan di fzhab.online (Percuma · Biasa · Pro · Agensi)
            </label>
            <div style={{ display: 'grid', gap: 8 }}>
              {[
                { name: 'Percuma', price: 0, cycle: 'once' },
                { name: 'Biasa', price: 29, cycle: 'monthly' },
                { name: 'Pro', price: 59, cycle: 'monthly' },
                { name: 'Agensi', price: 149, cycle: 'monthly' },
              ].map((slot, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1.2fr 0.8fr 1fr',
                    gap: 6,
                    alignItems: 'center',
                  }}
                >
                  <input
                    name={`tier_name_${idx}`}
                    defaultValue={slot.name}
                    placeholder={`Pakej ${idx + 1}`}
                    style={{ fontSize: 13 }}
                  />
                  <input
                    name={`tier_price_${idx}`}
                    type="number"
                    step="1"
                    min="0"
                    defaultValue={slot.price}
                    placeholder="RM"
                    style={{ fontSize: 13 }}
                  />
                  <select name={`tier_cycle_${idx}`} defaultValue={slot.cycle} style={{ fontSize: 13 }}>
                    <option value="once">Seumur Hidup</option>
                    <option value="monthly">/ bulan</option>
                    <option value="yearly">/ tahun</option>
                  </select>
                </div>
              ))}
            </div>
            <span className="help" style={{ marginTop: 6, display: 'block' }}>
              Semua bayaran FPX diuruskan secara automatik di satu pusat ToyyibPay <code>fzhab.online</code>. Kosongkan nama pakej jika tidak mahu papar.
            </span>
          </div>

          <div className="field form-full">
            <label htmlFor="budget">Had Bajet Harian AI (RM)</label>
            <input
              id="budget"
              name="budget"
              type="number"
              step="0.50"
              min="0"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="10.00"
            />
            <span className="help">
              Ejen akan dijeda automatik di pelayan jika kos harian mencapai had ini (0 = tiada had per-projek).
              {!budgetValid && <b style={{ color: '#dc2626' }}> Mesti nombor 0 atau lebih.</b>}
            </span>
          </div>

          <div className="form-full">
            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: '100%' }}
              disabled={isPending || !slugValid || !budgetValid}
            >
              {isPending ? 'Mendaftar Aplikasi...' : 'Daftar Aplikasi & Mula Pendaftaran Awal'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
