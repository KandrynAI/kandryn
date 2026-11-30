import Link from 'next/link';
import { SITE, FOOTER_COLS } from '@/lib/site';
import { Logo } from '@/components/Logo';

export default function SiteFooter() {
  return (
    <footer
      style={{
        background: 'var(--color-text)',
        color: 'var(--color-neutral-400)',
        paddingTop: 'var(--space-7)',
        paddingBottom: 'var(--space-6)',
        paddingLeft: 'var(--gutter)',
        paddingRight: 'var(--gutter)',
      }}
    >
      {/* Five link columns now, so the brand column stops taking 1.4 of the
          width and the whole thing wraps to two rows below 1100px. */}
      <div
        className="footer-cols"
        style={{
          display: 'grid',
          gap: 'var(--space-6) var(--space-7)',
          paddingBottom: 32,
          borderBottom: '1px solid var(--color-neutral-800)',
        }}
      >
        {/* Brand column */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Logo context="footer-dark" height={24} />
          </div>
          <p style={{ fontSize: 13, lineHeight: 1.6, marginTop: 14, maxWidth: 320, color: 'var(--color-neutral-400)' }}>
            {SITE.tagline}
          </p>
        </div>

        {/* Link columns */}
        {FOOTER_COLS.map((col) => (
          <div key={col.title}>
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', color: 'var(--color-neutral-500)' }}>
              {col.title}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 16 }}>
              {col.links.map((l, i) => (
                <Link
                  key={`${l.label}-${i}`}
                  href={l.href}
                  className="footer-link"
                  style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-neutral-300)' }}
                >
                  {l.label}
                </Link>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div
        style={{
          borderTop: '1px solid var(--color-neutral-800)',
          paddingTop: 20,
          marginTop: 0,
          display: 'flex',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
          fontSize: 12,
          color: 'var(--color-neutral-500)',
        }}
      >
        <span>{SITE.domain}</span>
        {/* Privacy and Terms only. Trust and Contact moved into the Company
            column, and a destination that appears in both places is the
            duplication the brief asks to remove. */}
        <nav aria-label="Legal links" style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
          <a href="/privacy/" className="legal-footer-link">Privacy</a>
          <span style={{ opacity: 0.5 }}> · </span>
          <a href="/terms/" className="legal-footer-link">Terms</a>
        </nav>
      </div>
    </footer>
  );
}
