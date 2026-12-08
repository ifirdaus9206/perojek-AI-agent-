'use client';

import { useState } from 'react';
import { addProject } from '../actions';

export function AddProjectForm() {
  const [slug, setSlug] = useState('');
  const [url, setUrl] = useState('');
  const [budget, setBudget] = useState('10');

  const cleanSlug = slug.trim().toLowerCase();
  const slugValid = cleanSlug === '' || /^[a-z0-9-]+$/.test(cleanSlug);
  const urlValid = url.trim() === '' || url.trim().startsWith('https://');
  const budgetValid = budget === '' || (Number.isFinite(Number(budget)) && Number(budget) >= 0);
  const envKeyPreview = cleanSlug
    ? `TOYYIBPAY_SECRET_KEY_${cleanSlug.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
    : '';

  return (
    <form action={addProject} className="card form-grid">
      <div className="field">
        <label htmlFor="slug">Slug Projek *</label>
        <input
          id="slug"
          name="slug"
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          placeholder="cth: snap-stok-ai"
          required
          pattern="[a-z0-9-]+"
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
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://aplikasi-anda.vercel.app"
          required
        />
        <span className="help">
          Mesti bermula dengan <code>https://</code> dan boleh dicapai secara awam.
          {!urlValid && <b style={{ color: '#dc2626' }}> Mesti bermula dengan https://</b>}
        </span>
      </div>

      <div className="field">
        <label htmlFor="category">Kod Kategori ToyyibPay (Pilihan)</label>
        <input id="category" name="category" placeholder="cth: ab12cd34 (kosongkan jika tiada)" />
        <span className="help">
          Isi hanya jika mahu ejen memantau jualan ToyyibPay aplikasi ini (baca sahaja).
        </span>
      </div>

      <div className="field">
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
          disabled={!slugValid || !urlValid || !budgetValid}
        >
          Daftar Aplikasi &amp; Mula Pendaftaran Awal
        </button>
      </div>
    </form>
  );
}
