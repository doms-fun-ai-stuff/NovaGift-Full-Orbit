import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Link2, Mail, MailOpen, MessageCircle, QrCode } from 'lucide-react';
import { openTarget } from '@/lib/openTarget';
import '@/components/untitled-ui/fields.css';
import './open.css';

const PROBLEMS = {
  old_envelope:
    'That is a link to an old gift envelope, which no longer works. Gift links now look like /claim-pass/… : open the newest email from the sender, or ask them to send the gift again.',
  unknown:
    'Paste the link from your gift email (it contains /claim-pass/), the gift link its sender shared with you, or the one from a ticket QR code.',
};

export function Open() {
  const navigate = useNavigate();
  // A ticket code that was not found comes back here with what was typed (QrClaimPage).
  const again = useLocation().state?.typed;
  const [value, setValue] = useState<string>(typeof again === 'string' ? again : '');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (typeof again === 'string') field.current?.focus();
  }, [again]);
  const [problem, setProblem] = useState<keyof typeof PROBLEMS | null>(null);

  function visit() {
    const target = openTarget(value, window.location.origin);
    if ('to' in target) navigate(target.to, target.to.startsWith('/qr-claim') ? { state: { typed: value } } : undefined);
    else setProblem(target.problem);
  }

  return (
    <div className="nv-open-page">
      <header className="nv-open-banner">
        <div className="nv-banner-art" aria-hidden="true">
          <img src="/gifts/open-banner.webp" alt="" fetchPriority="high" />
        </div>
        <h1>Open a gift</h1>
        <p>Paste the link from your gift email or ticket</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            visit();
          }}
        >
          <label htmlFor="gift-link">
            <span className="sr-only">Gift link, ticket link or code</span>
            <Link2 size={19} aria-hidden="true" />
            <input
              ref={field}
              id="gift-link"
              data-testid="open-gift-link"
              placeholder="Paste a link or code"
              value={value}
              onChange={(e) => {
                setProblem(null);
                setValue(e.target.value);
              }}
              required
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'open-error' : undefined}
            />
          </label>
          <button type="submit" disabled={!value.trim()} className="st-btn st-primary">
            <MailOpen size={18} aria-hidden="true" />
            Open Now
          </button>
          {problem && (
            <p role="alert" id="open-error">
              {PROBLEMS[problem]}
            </p>
          )}
        </form>
      </header>
      <aside className="nv-open-help" aria-labelledby="open-help-title">
        <div>
          <h2 id="open-help-title">Where to find your link</h2>
          <ul>
            <li>
              <Mail aria-hidden="true" />
              <div>
                <h3>Check your invitation</h3>
                <p>A gift arrives by email, or as a link its sender shares with you.</p>
              </div>
            </li>
            <li>
              <QrCode aria-hidden="true" />
              <div>
                <h3>Have a QR code?</h3>
                <p>At an event, scan the ticket QR code, or type the code printed under it.</p>
              </div>
            </li>
            <li>
              <MessageCircle aria-hidden="true" />
              <div>
                <h3>Missing the link?</h3>
                <p>Contact the sender if you cannot find it.</p>
              </div>
            </li>
          </ul>
        </div>
        <img
          src="/nova-gift-clawmachine.png"
          alt="Nova Gift claw machine"
          width="1024"
          height="1536"
          className="nv-open-machine"
        />
      </aside>
    </div>
  );
}
