import { Link } from 'react-router-dom';

/** compact: the mark of the header, drawn for small sizes, with its slogan. to: Home inside the application, the start of it on
 * a guest's page; its name says which. */
export function Brand({ compact = false, to = '/' }: { compact?: boolean; to?: string }) {
  return (
    <Link to={to} className="nova-brand" aria-label={to === '/home' ? 'NovaGift home' : 'NovaGift start page'}>
      <img
        src={compact ? '/novagift-compact.svg' : '/nova-gift-logo.png'}
        alt="NovaGift"
        width={compact ? 960 : 2000}
        height={compact ? 528 : 1191}
      />
    </Link>
  );
}
