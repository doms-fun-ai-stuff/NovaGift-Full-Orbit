import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ChevronRight } from 'lucide-react';

interface BreadcrumbItem {
  label: string;
  href?: string;
}

interface PageHeaderProps {
  title: string;
  description?: string;
  /** The project's status, for the colour of the mark before the description. */
  status?: string;
  /** A word beside the status that the page adds itself. */
  badge?: React.ReactNode;
  /** What keeps the page fresh: beside the way back, above the banner. */
  tools?: React.ReactNode;
  /** What one can do with the project: in the banner. */
  children?: React.ReactNode;
  /** Where the back button leads; without it, one step back in the browser's history. */
  backTo?: string;
  backLabel?: string;
  breadcrumbs?: BreadcrumbItem[];
  showBackButton?: boolean;
}

export function PageHeader({ 
  title, 
  description, 
  status,
  badge,
  tools,
  children, 
  backTo,
  backLabel = "Back",
  breadcrumbs = [],
  showBackButton = false 
}: PageHeaderProps) {
  const navigate = useNavigate();

  const handleBack = () => {
    if (backTo) {
      navigate(backTo);
    } else {
      navigate(-1);
    }
  };

  return (
    <>
      <div className="st-between st-detail-top">
        <nav className="st-row st-crumbs" aria-label="Breadcrumb">
          {showBackButton && (
            <button type="button" onClick={handleBack} className="st-btn">
              <ArrowLeft size={15} aria-hidden="true" />
              {backLabel}
            </button>
          )}
          {breadcrumbs.map((item, index) => (
            <React.Fragment key={index}>
              {item.href ? (
                <button type="button" onClick={() => navigate(item.href!)}>
                  {item.label}
                </button>
              ) : (
                <span>{item.label}</span>
              )}
              {index < breadcrumbs.length - 1 && <ChevronRight size={14} aria-hidden="true" />}
            </React.Fragment>
          ))}
        </nav>
        {tools && <div className="st-row st-refresh">{tools}</div>}
      </div>
      <header className="st-banner">
        <div className="nv-banner-art" aria-hidden="true">
          <img alt="" src="/gifts/studio-banner.webp" fetchPriority="high" />
        </div>
        <div className="st-banner-body">
          <h1>{title}</h1>
          {description && (
            <p className="st-state" data-status={status?.toLowerCase()}>
              {description}
            </p>
          )}
          {badge}
          {children && <div className="st-row st-banner-actions">{children}</div>}
        </div>
      </header>
    </>
  );
}
