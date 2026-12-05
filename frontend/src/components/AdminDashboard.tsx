import { useCallback, useEffect, useRef, useState } from 'react';
import { getPendingRequests, approveBookingRequest, rejectBookingRequest } from '../api/bookings';
import { formatDisplayDate } from '../utils/dates';
import { ReservationRequest } from '../../../shared/index';
import { Link } from 'react-router-dom';

// 🟢 Helper: Computes localized human-readable hours remaining until expiration
/*
1. useEffect se izvršava synchronously
2. Promise.resolve() kreira resolved promise
3. .then() callback se zakazuje za sledeći microtask
4. useEffect završava (BEZ setState)
5. React završava render
6. Microtask se izvršava (nakon render-a)
7. loadData() se poziva
8. fetchData() se izvršava
9. setData() se poziva (VAN useEffect-a)
10. React triggeruje novi render (normalno)
*/
function getRemainingTimeLabel(expiresAtStr: string | Date): {
  text: string;
  isUrgent: boolean;
} {
  const expiryDate = new Date(expiresAtStr);
  const now = new Date();
  const diffMs = expiryDate.getTime() - now.getTime();

  if (diffMs <= 0) {
    return { text: 'Ističe svakog trenutka ⏳', isUrgent: true };
  }

  const totalMinutes = Math.floor(diffMs / (1000 * 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const isUrgent = hours < 2;

  if (hours === 0) {
    return { text: `Još ${minutes} min`, isUrgent };
  }

  return { text: `Još ${hours}h ${minutes}m`, isUrgent };
}

export function AdminDashboard() {
  const [requests, setRequests] = useState<ReservationRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date());

  const REFRESH_INTERVAL_MS = 30_000; // Osvežava svakih 30 sekundi

  // mountedRef govori da li je komponenta trenutno živa.
  const mountedRef = useRef(false);
  //processingRef je trenutni lock za mutacije.
  const processingRef = useRef(false);
  //ataVersionRef sprečava da stari fetch pregazi novije stanje.
  const dataVersionRef = useRef(0);

  /**
   * Centralizovano učitavanje pending zahteva.
   *
   * Koristi se i za inicijalno učitavanje i za interval refresh.
   */
  const loadRequests = useCallback(async (): Promise<void> => {
    const versionAtStart = dataVersionRef.current;

    try {
      const data = await getPendingRequests();

      /**
       * Ignorišemo rezultat ako:
       * - je komponenta unmountovana
       * - se u međuvremenu desila mutacija ili noviji fetch
       */
      if (!mountedRef.current) return;
      if (versionAtStart !== dataVersionRef.current) return;

      setRequests(data);
      setLastRefresh(new Date());
      setError(null);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      if (versionAtStart !== dataVersionRef.current) return;

      const msg = err instanceof Error ? err.message : 'Greška pri učitavanju zahteva.';
      setError(msg);
    } finally {
      // ═════════════════════════════════════════════════════════════════
      // ✅ KLJUČNI FIX: setLoading se poziva samo ako je komponenta mountovana
      // i ako verzija nije promenjena (sprečava stale updates)
      // ═════════════════════════════════════════════════════════════════
      if (mountedRef.current && versionAtStart === dataVersionRef.current) {
        setLoading(false);
      }
    }
  }, []);

  /**
   * Mount / remount safe effect.
   *
   * Ovde je ključno:
   * - mountedRef.current = true na početku setup-a
   * - mountedRef.current = false u cleanup-u
   *
   * To rešava React Strict Mode problem:
   * setup → cleanup → setup
   */
  useEffect(() => {
    // ✅ Postavljamo mountedRef na true PRI SVAKOM setup-u (Strict Mode safe)
    mountedRef.current = true;

    // ✅ Asinhrono pokretanje loadRequests (React 19 compatible)
    Promise.resolve().then(() => {
      if (!mountedRef.current) return;
      void loadRequests();
    });

    // ✅ Interval refresh svakih 30 sekundi
    const intervalId = window.setInterval(() => {
      void loadRequests();
    }, REFRESH_INTERVAL_MS);

    // ✅ Cleanup: Postavljamo mountedRef na false i čistimo interval
    return () => {
      mountedRef.current = false;
      window.clearInterval(intervalId);
    };
  }, [loadRequests]);

  /**
   * Admin odobrava zahtev.
   *
   * Flow:
   * 1. Zaključamo UI preko processingRef + processingId.
   * 2. Invalidiramo stare fetch rezultate preko dataVersionRef.
   * 3. Pozovemo API.
   * 4. Ako je komponenta još mountovana, izbacimo zahtev iz liste.
   * 5. U finally uvek otključamo processingRef.
   */
  const handleApprove = async (id: string): Promise<void> => {
    if (processingRef.current) return;

    processingRef.current = true;
    setProcessingId(id);

    /**
     * Invalidiramo sve fetch rezultate koji su krenuli pre ove mutacije.
     * Time sprečavamo da stari interval response vrati odobreni zahtev nazad.
     */
    dataVersionRef.current += 1;

    try {
      await approveBookingRequest(id);

      /**
       * Mutacija je uspela. Još jednom povećavamo verziju da invalidiramo
       * fetch koji je eventualno krenuo tokom trajanja approve poziva.
       */
      dataVersionRef.current += 1;

      if (!mountedRef.current) return;

      alert('✅ Zahtev je uspešno odobren i ubačen u kalendar!');
      setRequests((prev) => prev.filter((req) => req.id !== id));
      setLastRefresh(new Date());
    } catch (err: unknown) {
      if (!mountedRef.current) return;

      const msg = err instanceof Error ? err.message : 'Neuspešno odobravanje zahteva.';
      alert(`⚠️ Greška: ${msg}`);
    } finally {
      processingRef.current = false;

      if (mountedRef.current) {
        setProcessingId(null);
      }
    }
  };

  // ═════════════════════════════════════════════════════════════════════════
  // ✅ handleReject: Admin odbija zahtev
  // ═════════════════════════════════════════════════════════════════════════
  const handleReject = async (id: string): Promise<void> => {
    if (processingRef.current) return;

    const confirmed = window.confirm(
      'Da li ste sigurni da želite da odbijete ovaj zahtev? Gost će biti obavešten emailom.',
    );

    if (!confirmed) return;

    processingRef.current = true;
    setProcessingId(`reject-${id}`);

    dataVersionRef.current += 1;

    try {
      await rejectBookingRequest(id);

      dataVersionRef.current += 1;

      if (!mountedRef.current) return;

      setRequests((prev) => prev.filter((req) => req.id !== id));
      setLastRefresh(new Date());
    } catch (err: unknown) {
      if (!mountedRef.current) return;

      const msg = err instanceof Error ? err.message : 'Neuspešno odbijanje zahteva.';
      alert(`⚠️ Greška: ${msg}`);
    } finally {
      processingRef.current = false;

      if (mountedRef.current) {
        setProcessingId(null);
      }
    }
  };

  if (loading) {
    return <div className="p-4 text-center">Učitavanje zahteva na čekanju...</div>;
  }

  if (error) {
    return <div className="p-4 text-red-500">Greška: {error}</div>;
  }
  return (
    <div className="admin-dashboard-container" style={{ padding: 24, fontFamily: 'sans-serif' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          background: '#fff',
          padding: '16px 24px',
          borderRadius: 8,
          marginBottom: 24,
          boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
          border: '1px solid #e5e7eb',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <h2 style={{ marginBottom: 20, color: '#111827' }}>
            📬 Zahtevi za rezervaciju na čekanju
          </h2>
          {/* Dynamic Badge Notification Counter */}
          <span
            style={{
              background: '#fef2f2',
              color: '#ef4444',
              fontSize: 12,
              fontWeight: 600,
              padding: '4px 10px',
              borderRadius: 9999,
              border: '1px solid #fee2e2',
            }}
          >
            {requests.length} ukupno
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <span style={{ fontSize: 13, color: '#9ca3af', fontStyle: 'italic' }}>
            Poslednje osvežavanje: {lastRefresh.toLocaleTimeString()}
          </span>
          {/* High-Contrast Navigation Link Anchor Button */}
          <Link
            to="/"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              backgroundColor: '#3b82f6',
              color: '#ffffff',
              textDecoration: 'none',
              fontWeight: 600,
              fontSize: 13,
              padding: '8px 16px',
              borderRadius: 6,
              boxShadow: '0 1px 2px rgba(0, 0, 0, 0.05)',
              transition: 'background 0.15s ease',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#2563eb')}
            onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = '#3b82f6')}
          >
            📅 Nazad na Kalendar
          </Link>
        </div>
      </div>
      {requests.length === 0 ? (
        <div style={{ color: '#6b7280', fontStyle: 'italic' }}>
          Trenutno nema novih zahteva na čekanju.
        </div>
      ) : (
        <table
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            background: '#fff',
            borderRadius: 8,
            overflow: 'hidden',
            boxShadow: '0 1px 3px rgba(0,0,0,0.1)',
          }}
        >
          <thead>
            <tr
              style={{
                background: '#f3f4f6',
                textAlign: 'left',
                fontSize: 13,
                color: '#374151',
                textTransform: 'uppercase',
              }}
            >
              <th style={{ padding: 12 }}>Apartman</th>
              <th style={{ padding: 12 }}>Gost</th>
              <th style={{ padding: 12 }}>Kontakti</th>
              <th style={{ padding: 12 }}>Period</th>
              <th style={{ padding: 12 }}>Preostalo vreme</th>
              <th style={{ padding: 12, textAlign: 'center' }}>Akcija</th>
            </tr>
          </thead>
          <tbody>
            {requests.map((req) => {
              const countdown = getRemainingTimeLabel(req.expiresAt);
              const startLabel = formatDisplayDate(String(req.startDate).slice(0, 10), {
                day: 'numeric',
                month: 'short',
              });
              const endLabel = formatDisplayDate(String(req.endDate).slice(0, 10), {
                day: 'numeric',
                month: 'short',
              });
              return (
                <tr
                  key={req.id}
                  style={{ borderBottom: '1px solid #e5e7eb', fontSize: 14, color: '#4b5563' }}
                >
                  <td style={{ padding: 12, fontWeight: 600, color: '#111827' }}>
                    {req.apartment?.name}
                  </td>
                  <td style={{ padding: 12 }}>{req.guest}</td>
                  <td style={{ padding: 12 }}>
                    <div>{req.email}</div>
                    <div style={{ fontSize: 12, color: '#9ca3af' }}>
                      {req.phone || 'Nema telefona'}
                    </div>
                  </td>
                  <td style={{ padding: 12, fontWeight: 500 }}>
                    {startLabel} {' → '} {endLabel}
                  </td>
                  <td
                    style={{
                      padding: 12,
                      fontWeight: countdown.isUrgent ? 700 : 500,
                      color: countdown.isUrgent ? '#dc2626' : '#059669',
                      backgroundColor: countdown.isUrgent ? '#fef2f2' : 'transparent',
                      transition: 'all 0.3s',
                    }}
                  >
                    {countdown.text}
                  </td>
                  <td style={{ padding: 12, textAlign: 'center' }}>
                    <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                      {/* Odobri dugme */}

                      <button
                        onClick={() => handleApprove(req.id)}
                        disabled={processingId === req.id}
                        style={{
                          background: '#10b981',
                          color: '#fff',
                          border: 'none',
                          padding: '6px 14px',
                          borderRadius: 6,
                          cursor: processingId === req.id ? 'not-allowed' : 'pointer',
                          fontWeight: 500,
                          transition: 'background 0.2s',
                        }}
                      >
                        {processingId === req.id ? 'Odobravanje...' : 'Odobri ✓'}
                      </button>
                      {/* [BUG-03 POPRAVKA] Odbij dugme — novo! */}
                      <button
                        onClick={() => handleReject(req.id)}
                        disabled={!!processingId}
                        title="Odbij zahtev i obavesti gosta emailom"
                        style={{
                          background: processingId === `reject-${req.id}` ? '#fef2f2' : '#fff',
                          color: processingId === `reject-${req.id}` ? '#991b1b' : '#dc2626',
                          border: '1.5px solid #fca5a5',
                          padding: '6px 14px',
                          borderRadius: 6,
                          cursor: processingId ? 'not-allowed' : 'pointer',
                          fontWeight: 500,
                          fontSize: 13,
                          transition: 'all 0.2s',
                          opacity: !!processingId && processingId !== `reject-${req.id}` ? 0.6 : 1,
                        }}
                      >
                        {processingId === `reject-${req.id}` ? 'Odbijam...' : '✕ Odbij'}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
