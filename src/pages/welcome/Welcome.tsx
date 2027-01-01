import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Pause, Play, ShieldCheck } from 'lucide-react';
import { useMotionPreference } from '@/components/gift/useMotionPreference';
import { useNetworkName } from '@/hooks/useNetworkName';
import { usePageTitle } from '@/hooks/usePageTitle';
import skyline from './skyline.webp';
import './welcome.css';

const arcs = ['M104 163 Q267 9 471 86', 'M471 86 Q589 24 708 93', 'M708 93 Q882 -30 1065 123'];
const stars = [
  [107, 163],
  [336, 120],
  [471, 86],
  [708, 93],
  [913, 195],
  [1065, 123],
];

/** The welcome page: it only links into the application, and reads nothing but the name of the network it runs on. */
export default function Welcome() {
  usePageTitle('/welcome');
  const network = useNetworkName();
  const allowed = useMotionPreference('recipient').enabled;
  // The button is for this visit; the saved choice stays the one in Settings.
  const [chosen, setChosen] = useState<boolean>();
  const moving = chosen ?? allowed;
  return (
    <div className="welcome-city" data-moving={moving}>
      <main>
        <header>
          <Link className="signature" to="/home">
            <img src="/NovaGift-Signature.svg" alt="NovaGift home" width="114" height="64" />
          </Link>
          <Link className="open" to="/open">
            Open a gift <ArrowRight size={18} aria-hidden="true" />
          </Link>
        </header>
        <section aria-labelledby="welcome-title">
          <h1 id="welcome-title">
            Open a little <em>joy.</em>
          </h1>
          <p>
            Send a personal gift, thank a whole team
            <br className="phone" /> or save a ticket to a night out.
          </p>
          <div className="actions">
            <Link className="primary" to="/home">
              Explore NovaGift <ArrowRight size={18} aria-hidden="true" />
            </Link>
            <Link className="explore" to="/create">
              Create a gift <ArrowRight size={18} aria-hidden="true" />
            </Link>
          </div>
          <Link className="records" to="/verify">
            <ShieldCheck size={17} aria-hidden="true" /> View Testnet records
          </Link>
        </section>
        <div className="panorama">
          <img
            src={skyline}
            width="2172"
            height="724"
            alt="San Francisco, London, New York, Toronto, Sydney and Rio de Janeiro on one waterfront."
          />
          <svg aria-hidden="true" viewBox="0 0 1200 400">
            {arcs.map((d, i) => (
              <g key={d}>
                <path d={d} stroke="#d9eaff" strokeWidth="1.2" strokeDasharray="1.3 4" opacity=".56" fill="none" />
                <path d={d} className="traveller" pathLength="100" style={{ animationDelay: `-${i * 2.1}s` }} />
              </g>
            ))}
            {stars.map(([x, y], i) => (
              <g key={x} transform={`translate(${x},${y})`}>
                <path
                  d="M0 -11Q1 -1 10 0Q1 1 0 11Q-1 1 -10 0Q-1 -1 0 -11"
                  fill="white"
                  className="flare"
                  style={{ animationDelay: `-${i * 1.37}s` }}
                />
              </g>
            ))}
          </svg>
        </div>
        <footer>
          {/* No name before the server has said which network it is, as in the application's header. */}
          <span>{network.known ? network.label : '\u00a0'}</span>
          {network.known && network.kind !== 'mainnet' && <span>Demo funds have no real value.</span>}
          <button type="button" className="motion" onClick={() => setChosen(!moving)}>
            {moving ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
            {moving ? 'Pause motion' : 'Play motion'}
          </button>
        </footer>
      </main>
    </div>
  );
}
