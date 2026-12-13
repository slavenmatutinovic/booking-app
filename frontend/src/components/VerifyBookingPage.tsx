import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import apiFetch from '../api';
import { formatDisplayDate, parseYMDString } from '../../../shared/dates';

interface PreviewData {
  apartmentName: string;
  startDate: string;
  endDate: string;
  guest: string;
}

type PageStatus = 'loading' | 'ready' | 'confirming' | 'confirmed' | 'error';

export function VerifyBookingPage(): React.JSX.Element {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token')?.trim() ?? '';

  const [status, setStatus] = useState<PageStatus>(() => (token ? 'loading' : 'error'));
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [message, setMessage] = useState<string>(() =>
    token ? '' : 'Verifikacioni token nedostaje u linku.',
  );

  // 1. Read-only učitavanje detalja zahteva (bez sporednih efekata na serveru)
  useEffect(() => {
    if (!token) return;

    let cancelled = false;

    async function fetchPreview() {
      try {
        const res = await apiFetch(`bookings/verify?token=${encodeURIComponent(token)}`);
        const data = (await res.json()) as PreviewData & { error?: string };

        if (cancelled) return;

        if (!res.ok) {
          setStatus('error');
          setMessage(data.error || 'Link za verifikaciju nije validan ili je istekao.');
          return;
        }

        setPreview(data);
        setStatus('ready');
      } catch {
        if (!cancelled) {
          setStatus('error');
          setMessage('Greška pri povezivanju sa serverom. Pokušajte ponovo.');
        }
      }
    }

    void fetchPreview();
    return () => {
      cancelled = true;
    };
  }, [token]);

  // 2. Eksplicitna potvrda gosta klikom na dugme (atomski POST na backend)
  const handleConfirm = async () => {
    if (!token || status !== 'ready') return;

    setStatus('confirming');
    try {
      const res = await apiFetch('bookings/verify', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      const data = (await res.json()) as { message?: string; error?: string };

      if (!res.ok) {
        setStatus('error');
        setMessage(data.error || 'Potvrda zahteva nije uspela.');
        return;
      }

      setStatus('confirmed');
      setMessage(
        data.message ||
          'Vaša email adresa je uspešno potvrđena i zahtev je prosleđen administratoru.',
      );
    } catch {
      setStatus('error');
      setMessage('Došlo je do mrežne greške prilikom potvrde zahteva.');
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#f3f4f6',
        padding: '20px',
        fontFamily: 'sans-serif',
      }}
    >
      <div
        style={{
          maxWidth: '480px',
          width: '100%',
          background: '#ffffff',
          borderRadius: '12px',
          padding: '32px',
          boxShadow: '0 4px 12px rgba(0, 0, 0, 0.08)',
          border: '1px solid #e5e7eb',
          textAlign: 'center',
        }}
      >
        {status === 'loading' && (
          <p style={{ color: '#4b5563', fontSize: '15px' }}>Provera verifikacionog linka...</p>
        )}

        {(status === 'ready' || status === 'confirming') && preview && (
          <>
            <h1 style={{ fontSize: '22px', color: '#111827', marginBottom: '12px' }}>
              ✉️ Potvrdite vaš zahtev za rezervaciju
            </h1>
            <p
              style={{ color: '#4b5563', fontSize: '14px', marginBottom: '20px', lineHeight: 1.5 }}
            >
              Poštovani/a <strong>{preview.guest}</strong>, kliknite na dugme ispod kako biste
              potvrdili email adresu i prosledili zahtev na odobrenje.
            </p>

            <div
              style={{
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '8px',
                padding: '16px',
                marginBottom: '24px',
                textAlign: 'left',
                fontSize: '14px',
                color: '#1e293b',
              }}
            >
              <div style={{ marginBottom: '8px' }}>
                🏠 <strong>Apartman:</strong> {preview.apartmentName}
              </div>
              <div style={{ marginBottom: '8px' }}>
                📅 <strong>Prijava:</strong> {formatDisplayDate(parseYMDString(preview.startDate))}
              </div>
              <div>
                📅 <strong>Odjava:</strong> {formatDisplayDate(parseYMDString(preview.endDate))}
              </div>
            </div>

            <button
              type="button"
              onClick={handleConfirm}
              disabled={status === 'confirming'}
              style={{
                width: '100%',
                padding: '12px 20px',
                backgroundColor: status === 'confirming' ? '#93c5fd' : '#2563eb',
                color: '#ffffff',
                border: 'none',
                borderRadius: '8px',
                fontSize: '15px',
                fontWeight: 600,
                cursor: status === 'confirming' ? 'not-allowed' : 'pointer',
              }}
            >
              {status === 'confirming' ? 'Potvrđivanje...' : '✅ Potvrdi zahtev za rezervaciju'}
            </button>
          </>
        )}

        {status === 'confirmed' && (
          <>
            <h1 style={{ fontSize: '22px', color: '#10b981', marginBottom: '12px' }}>
              🎉 Email uspešno verifikovan!
            </h1>
            <p
              style={{ color: '#374151', fontSize: '15px', lineHeight: 1.6, marginBottom: '24px' }}
            >
              {message}
            </p>
            <Link
              to="/calendar"
              style={{
                display: 'inline-block',
                backgroundColor: '#2563eb',
                color: '#ffffff',
                textDecoration: 'none',
                padding: '10px 20px',
                borderRadius: '6px',
                fontWeight: 600,
                fontSize: '14px',
              }}
            >
              Nazad na kalendar
            </Link>
          </>
        )}

        {status === 'error' && (
          <>
            <h1 style={{ fontSize: '22px', color: '#ef4444', marginBottom: '12px' }}>
              ⚠️ Verifikacija neuspešna
            </h1>
            <p
              style={{ color: '#4b5563', fontSize: '15px', lineHeight: 1.6, marginBottom: '24px' }}
            >
              {message}
            </p>
            <Link
              to="/calendar"
              style={{
                display: 'inline-block',
                backgroundColor: '#2563eb',
                color: '#ffffff',
                textDecoration: 'none',
                padding: '10px 20px',
                borderRadius: '6px',
                fontWeight: 600,
                fontSize: '14px',
              }}
            >
              Nazad na kalendar
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
