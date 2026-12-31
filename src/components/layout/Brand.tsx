import { Link } from 'react-router-dom';

export function Brand({ decorative = false }: { decorative?: boolean }) {
  return (
    <Link to="/" className="nova-brand" aria-label="NovaGift home">
      <img
        src="/nova-gift-logo.png"
        alt={decorative ? '' : 'NovaGift'}
        width="2000"
        height="1191"
      />
    </Link>
  );
}
