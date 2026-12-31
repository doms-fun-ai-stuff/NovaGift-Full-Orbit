import { useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import '@/components/untitled-ui/fields.css';

export function ProjectDetail() {
  const { id } = useParams();
  const navigate = useNavigate();

  // Auto-redirect after 3 seconds
  useEffect(() => {
    if (id) {
      const timer = setTimeout(() => {
        navigate(`/studio/projects/${id}`);
      }, 3000);
      return () => clearTimeout(timer);
    }
  }, [id, navigate]);

  return (
    <div className="mx-auto max-w-2xl space-y-6 p-[clamp(16px,4vw,32px)] text-center font-inter text-[var(--nv-text)]">
      <div className="space-y-2">
        <h1 className="font-inter text-[clamp(26px,4vw,34px)] font-bold leading-tight tracking-[-0.045em]">
          Project details have moved!
        </h1>
        <p className="text-lg text-[var(--nv-muted)]">
          Projects are now part of the Studio module
        </p>
      </div>

      <div className="rounded-[23px] border border-[var(--nv-line)] bg-[var(--nv-panel)] p-[clamp(20px,4vw,32px)] shadow-[0_1px_3px_#10182808]">
        <p className="mb-5 [overflow-wrap:anywhere]">
          You will be automatically redirected to <strong>Studio → Projects → {id}</strong> in a few
          seconds...
        </p>
        <Link
          to={`/studio/projects/${id}`}
          className="st-btn st-primary"
        >
          Go to Studio Project
          <ArrowRight className="w-4 h-4" />
        </Link>
      </div>

      <p className="text-sm text-[var(--nv-muted)] [overflow-wrap:anywhere]">
        Please update your bookmarks to use the new location: <code>/studio/projects/{id}</code>
      </p>
    </div>
  );
}
