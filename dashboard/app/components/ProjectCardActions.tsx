'use client';

import { useState, useTransition } from 'react';
import { deleteProject, toggleProjectPause, triggerProjectTask, updateProject } from '../actions';

export function ProjectCardActions({
  project,
}: {
  project: {
    id: string;
    name: string;
    slug: string;
    url: string;
    status: string;
    toyyibpay_category_code: string | null;
    daily_budget_myr: number;
  };
}) {
  const [editing, setEditing] = useState(false);
  const [pending, startTransition] = useTransition();

  function handleDelete() {
    if (
      !window.confirm(
        `Anda pasti mahu memadam projek "${project.name}" (${project.slug})? Semua tugas dan sejarah kelulusannya akan dipadam.`
      )
    ) {
      return;
    }
    const fd = new FormData();
    fd.set('project_id', project.id);
    startTransition(() => {
      void deleteProject(fd);
    });
  }

  return (
    <div style={{ width: editing ? '100%' : 'auto' }}>
      <div className="actions-row">
        {project.status === 'onboarding' && (
          <form action={triggerProjectTask}>
            <input type="hidden" name="project_id" value={project.id} />
            <input type="hidden" name="kind" value="onboard" />
            <button type="submit" className="btn btn-primary">
              Ulang Pendaftaran Awal
            </button>
          </form>
        )}
        {project.status === 'active' && (
          <>
            <form action={triggerProjectTask}>
              <input type="hidden" name="project_id" value={project.id} />
              <input type="hidden" name="kind" value="content" />
              <button type="submit" className="btn btn-primary">
                Jana Skrip Sekarang
              </button>
            </form>
            <form action={triggerProjectTask}>
              <input type="hidden" name="project_id" value={project.id} />
              <input type="hidden" name="kind" value="site_sync" />
              <button type="submit" className="btn" title="Imbas semula laman web aplikasi untuk kesan ciri baharu atau pelan pembayaran">
                Semak Web Sekarang
              </button>
            </form>
          </>
        )}
        {(project.status === 'active' || project.status === 'paused') && (
          <form action={toggleProjectPause}>
            <input type="hidden" name="project_id" value={project.id} />
            <input type="hidden" name="status" value={project.status} />
            <button type="submit" className="btn">
              {project.status === 'active' ? 'Jeda' : 'Aktifkan'}
            </button>
          </form>
        )}
        <button type="button" className="btn" onClick={() => setEditing((v) => !v)}>
          {editing ? 'Tutup Sunting' : 'Sunting'}
        </button>
        <button
          type="button"
          className="btn btn-danger-outline"
          disabled={pending}
          onClick={handleDelete}
        >
          {pending ? 'Memadam...' : 'Padam'}
        </button>
      </div>

      {editing && (
        <form
          action={async (fd) => {
            await updateProject(fd);
            setEditing(false);
          }}
          className="form-grid"
          style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid #e2e8f0' }}
        >
          <input type="hidden" name="project_id" value={project.id} />
          <div className="field">
            <label htmlFor={`edit-name-${project.id}`}>Nama Aplikasi</label>
            <input id={`edit-name-${project.id}`} name="name" defaultValue={project.name} required />
          </div>
          <div className="field">
            <label htmlFor={`edit-budget-${project.id}`}>Had Bajet Harian (RM)</label>
            <input
              id={`edit-budget-${project.id}`}
              name="budget"
              type="number"
              step="0.50"
              min="0"
              defaultValue={project.daily_budget_myr}
            />
          </div>
          <div className="field form-full">
            <label htmlFor={`edit-url-${project.id}`}>Pautan Aplikasi (HTTPS)</label>
            <input id={`edit-url-${project.id}`} name="url" type="url" defaultValue={project.url} required />
          </div>
          <div className="field form-full">
            <label htmlFor={`edit-cat-${project.id}`}>Kod Kategori ToyyibPay (Pilihan)</label>
            <input
              id={`edit-cat-${project.id}`}
              name="category"
              defaultValue={project.toyyibpay_category_code ?? ''}
              placeholder="Kosongkan jika tidak mahu pantau pembayaran"
            />
          </div>
          <div className="form-full">
            <button type="submit" className="btn btn-primary">
              Simpan Perubahan
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
