import { useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, BookOpen, CircleHelp, Globe2, Lightbulb, Plus, QrCode, Repeat2, Search, ShieldCheck, Undo2, UsersRound, WalletMinimal, X, type LucideIcon } from 'lucide-react';
import { edition } from '@/components/gift/editions';
import { StaticGift } from '@/components/gift/StaticGift';
import { useMotionPreference } from '@/components/gift/useMotionPreference';
import clover from '@/components/ui/header/aura-clover.png';
import { Toggle } from '@/components/untitled-ui/StudioControls';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useNetworkName } from '@/hooks/useNetworkName';
import { guideTopics, searchGuide, type GuideTopic } from './guide/topics';
import './guide/guide.css';

const Tile = ({ icon: Icon }: { icon: LucideIcon }) => (
  <span className="guide-tile">
    <Icon />
  </span>
);

function Illustration({ id }: { id: GuideTopic['id'] }) {
  switch (id) {
    case 'start':
      return <Tile icon={Globe2} />;
    case 'send':
      return <StaticGift {...edition('present', 'starlight')} />;
    case 'wallet':
      return <Tile icon={WalletMinimal} />;
    case 'open':
      return <StaticGift {...edition('wax')} />;
    case 'thanks':
      return <StaticGift {...edition('card', 'emerald')} />;
    case 'refund':
      return <Tile icon={Undo2} />;
    case 'projects':
      return (
        <span className="guide-folder">
          <StaticGift {...edition('wax', 'holoBlue')} />
          <StaticGift {...edition('wax')} />
        </span>
      );
    case 'events':
      return <Tile icon={QrCode} />;
    case 'again':
      return <Tile icon={Repeat2} />;
    case 'contacts':
      return <Tile icon={UsersRound} />;
    case 'studio':
      return <StaticGift {...edition('heirloom')} />;
    case 'aura':
      return <img src={clover} alt="" />;
  }
}

function Walkthrough({ topic }: { topic: GuideTopic }) {
  return (
    <div className="guide-columns">
      <section className="guide-panel guide-steps" aria-labelledby="guide-title">
        <h2 id="guide-title">
          <BookOpen aria-hidden />
          {topic.title}
        </h2>
        <ol>
          {topic.steps.map(([step, detail], index) => (
            <li key={step}>
              <span aria-hidden>{index + 1}</span>
              <div>
                <h3>{step}</h3>
                <p>{detail}</p>
              </div>
            </li>
          ))}
        </ol>
        <Link className="st-btn st-primary" to={topic.destination}>
          {topic.action} <ArrowRight size={16} aria-hidden />
        </Link>
      </section>
      <section className="guide-panel guide-questions" aria-labelledby="guide-questions">
        <h2 id="guide-questions">
          <CircleHelp aria-hidden />
          Common questions
        </h2>
        {topic.questions.map(([question, answer]) => (
          <details key={question} name="guide-faq">
            <summary>
              {question}
              <span aria-hidden>
                <Plus size={16} />
              </span>
            </summary>
            <p>{answer}</p>
          </details>
        ))}
      </section>
    </div>
  );
}

function Results({ topics, query, select, clear }: { topics: GuideTopic[]; query: string; select: (topic: GuideTopic) => void; clear: () => void }) {
  const results = searchGuide(topics, query);
  return (
    <section className="guide-panel guide-results">
      <div>
        <h2 aria-live="polite">{results.length === 0 ? 'No matches' : results.length === 1 ? '1 result' : results.length + ' results'}</h2>
        <button type="button" onClick={clear}>
          Clear search
        </button>
      </div>
      {!results.length && <p>Try one word, such as “expire”, “wallet” or “points”.</p>}
      {results.map(({ topic, title, body }) => (
        <article key={topic.id + title}>
          <h3>{title}</h3>
          <p>{body}</p>
          <button type="button" onClick={() => select(topic)}>
            {topic.label} guide <ArrowRight size={14} aria-hidden />
          </button>
        </article>
      ))}
    </section>
  );
}

/**
 * The Guide: a topic for each thing a person can do here, with a search over all of them. What it says follows the
 * server's public settings, so a feature that is switched off is not described, and amounts and points are the
 * server's own. Tips can be switched off; nothing hides the Guide itself.
 */
export default function Guide() {
  const [params, setParams] = useSearchParams();
  const { boundGifts, verifiedNames, studioUsdcFunding, minGiftAtomic, newWalletMinAtomic, pointsPerGift, network: served } = useAppSettings();
  const { kind, label } = useNetworkName();
  const topics = useMemo(
    () => guideTopics({ boundGifts, verifiedNames, studioUsdcFunding, minGiftAtomic, newWalletMinAtomic, pointsPerGift, network: served ? { kind, label } : null }),
    [boundGifts, verifiedNames, studioUsdcFunding, minGiftAtomic, newWalletMinAtomic, pointsPerGift, served, kind, label]
  );
  const topic = topics.find(({ id }) => id === params.get('topic')) ?? topics[0];
  const { enabled } = useMotionPreference('recipient');
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [tips, setTips] = useState(true);

  function choose(next: GuideTopic) {
    if (query) {
      setQuery('');
      heading.current?.focus();
    }
    const updated = new URLSearchParams(params);
    updated.set('topic', next.id);
    setParams(updated, { replace: true });
  }
  function clear() {
    setQuery('');
    input.current?.focus();
  }

  return (
    <div className="guide" data-motion={enabled}>
      <header className="guide-cover">
        <h1 ref={heading} tabIndex={-1}>
          NovaGift Guide
        </h1>
        <div className="guide-search" role="search">
          <Search size={18} aria-hidden />
          <input
            ref={input}
            type="search"
            aria-label="Search the guide"
            placeholder="Search topics and questions"
            autoComplete="off"
            spellCheck={false}
            maxLength={120}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) clear();
            }}
          />
          {query && (
            <button type="button" aria-label="Clear search field" onClick={clear}>
              <X size={17} aria-hidden />
            </button>
          )}
        </div>
      </header>
      {query.trim() ? (
        <Results topics={topics} query={query} select={choose} clear={clear} />
      ) : (
        <>
          <div className="guide-topics" role="group" aria-label="Guide topics">
            {topics.map((item) => (
              <button type="button" key={item.id} aria-pressed={item === topic} onClick={() => choose(item)}>
                <span aria-hidden className="guide-art" data-art={item.id}>
                  <Illustration id={item.id} />
                </span>
                {item.label}
              </button>
            ))}
          </div>
          <Walkthrough key={topic.id} topic={topic} />
          <footer className="guide-footer">
            <span id="guide-tip">
              <Lightbulb size={17} aria-hidden />
              {tips ? topic.tip : 'Tips are off until you leave this page.'}
            </span>
            <Toggle label="Show tips" isSelected={tips} describedBy="guide-tip" onChange={setTips} />
            <Link to="/settings">
              <ShieldCheck size={16} aria-hidden />
              Settings for this browser
            </Link>
          </footer>
        </>
      )}
    </div>
  );
}
