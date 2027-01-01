import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import { useNetworkName } from '@/hooks/useNetworkName';
import { explorerTxUrl } from '@/lib/soroswap';
import records from './records.json';
import './verify.css';

/** "3.0000000 XLM" as "3 XLM", kept on one line. A wallet setting, which the records give as "None, …", moves no money. */
const amountText = (amount: string) =>
  amount.startsWith('None')
    ? 'No money moved'
    : amount.replace(/(\d+)\.(\d*?)0+(?!\d)/g, (_, whole: string, rest: string) => (rest ? `${whole}.${rest}` : whole)).replace(/ (XLM|USDC)/g, '\u00a0$1');

const sentence = (words: string) => `${words[0].toUpperCase()}${words.slice(1)}.`;
const timeText = (time: string) => `${time.slice(0, 10)}, ${time.slice(11, 19)} UTC`;

function ExplorerLink({ hash, children }: { hash: string; children: string }) {
  return (
    <a href={explorerTxUrl(hash)} target="_blank" rel="noopener noreferrer">
      {children} <ArrowUpRight size={14} aria-hidden="true" />
    </a>
  );
}

/**
 * Records of our own runs on Stellar Testnet: a fixed list (records.json), which its test compares with docs/evidence.
 * Nothing here comes from the reader's wallet or server, except the name of the network that the server runs on.
 */
export default function Verify() {
  const network = useNetworkName();
  return (
    <div className="tr-page">
      <Link className="tr-back" to="/welcome">
        <ArrowLeft size={16} aria-hidden="true" /> Welcome
      </Link>
      <header>
        <p className="tr-label">Public records · Stellar Testnet</p>
        <h1>
          Testnet <em>records</em>
        </h1>
        <p>These are records of our own earlier runs of NovaGift on Stellar Testnet, Stellar’s public test network. Test money has no real value.</p>
        {/* Until the server has answered, the network's name is a guess. */}
        {network.known && (
          <p className="tr-here" data-testid="records-here">
            {network.kind === 'simulated'
              ? 'The copy of NovaGift you are using is a simulation. It makes no records on the public test network, and nothing you do in it appears here.'
              : 'They are not your own activity. Nothing you do in this copy of NovaGift appears here.'}
          </p>
        )}
        <p>
          Each link opens Stellar Expert, a public website. Stellar Testnet is reset from time to time. After a reset these links stop working, and the dated copies in{' '}
          <code>docs/evidence/archive</code> remain for the older runs.
        </p>
      </header>

      <section aria-labelledby="tr-newest">
        <h2 id="tr-newest">The newest runs</h2>
        <p>
          Every transaction below was on the public test network when this page was written ({records.written}). Choose one to see its full transaction hash.
        </p>
        {records.full.map((run) => (
          <article key={run.id} aria-labelledby={`tr-${run.id}`}>
            <p className="tr-label">{run.date}</p>
            <h3 id={`tr-${run.id}`}>{run.title}</h3>
            <p>{run.text}</p>
            <p className="tr-facts">
              Version: {run.version}. {run.played} {run.transactions.length} transactions, listed in <code>{run.document}</code>.
            </p>
            {run.transactions.map((one) => (
              <details key={one.hash}>
                <summary>
                  <span>{one.what}</span> <b>{amountText(one.amount)}</b>
                </summary>
                <p>
                  <code>{one.hash}</code>
                </p>
                <p className="tr-facts">
                  Ledger {one.ledger} · {timeText(one.time)} · <ExplorerLink hash={one.hash}>View on Stellar Expert</ExplorerLink>
                </p>
              </details>
            ))}
          </article>
        ))}
      </section>

      <section aria-labelledby="tr-earlier">
        <h2 id="tr-earlier">Earlier runs</h2>
        <p>Dates are Toronto dates. Each link opens the last transaction of its entry.</p>
        <ul>
          {records.earlier.map((run) => (
            <li key={run.id}>
              <p>
                <b>{run.title ? `${run.title}, ${run.date}.` : `${run.date}.`}</b> {run.text}
              </p>
              <p className="tr-facts">
                {run.version && sentence(run.version)} {run.played} {run.count} transactions, with an archived copy in the repository: <code>{run.archive}</code>.{' '}
                <ExplorerLink hash={run.lastHash}>View on Stellar Expert</ExplorerLink>
              </p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
