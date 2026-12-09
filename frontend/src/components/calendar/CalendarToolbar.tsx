// =============================================================================
// 🎛️  frontend/src/components/calendar/CalendarToolbar.tsx
// =============================================================================
//
// Toolbar sa navigacijom po datumima, statistikama i role badge/login dugmetom.
//
// Izdvojen iz BookingCalendar.tsx radi:
//   - Jasne odgovornosti (SRP)
//   - Lakšeg testiranja navigacione logike
//   - Mogućnosti da se toolbar zameni (npr. mobilna verzija)
// =============================================================================

import { useNavigate } from 'react-router-dom';
import type { AuthUser } from '../../../../shared/index';
import type { Stats } from '../../types/ui';

import {
  addDaysYMD,
  formatDisplayDate,
  parseYMDString,
  todayYMD,
  YMDString,
} from '../../../../shared/dates';

function addMonthsYMD(ymd: YMDString, deltaMonths: number): YMDString {
  const [yStr, mStr, dStr] = ymd.split('-');
  const year = Number(yStr);
  const monthIndex = Number(mStr) - 1 + deltaMonths;
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  const maxDayInTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(Number(dStr), maxDayInTargetMonth);
  return parseYMDString(
    `${String(targetYear).padStart(4, '0')}-${String(targetMonth + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`,
  );
}

// =============================================================================
// 📊 StatPill — mala statistička "pilula"
// =============================================================================

function StatPill({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="stat-pill">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}

// =============================================================================
// 🎛️  PROPS
// =============================================================================

interface CalendarToolbarProps {
  startDate: YMDString;
  setStartDate: React.Dispatch<React.SetStateAction<YMDString>>;
  stats: Stats;
  currentUser: AuthUser | null;
  isAdmin: boolean;
  isViewer: boolean;
  canEdit: boolean;
  onLogout: () => void;
}

// =============================================================================
// 🎛️  KOMPONENTA
// =============================================================================

export function CalendarToolbar({
  startDate,
  setStartDate,
  stats,
  currentUser,
  isAdmin,
  isViewer,
  canEdit,
  onLogout,
}: CalendarToolbarProps) {
  const navigate = useNavigate();

  const hintText = canEdit
    ? 'Prevuci za pomeranje · Desni klik za brisanje'
    : isViewer
      ? 'Klikni slobodne datume za zahtev rezervacije'
      : 'Klikni za zahtev · Prijavite se za više opcija';

  return (
    <div className="toolbar">
      {/* ── Navigacija ─────────────────────────────────────────────────── */}
      <button
        className="btn"
        onClick={() => setStartDate((d) => addMonthsYMD(d, -1))}
        title="Prethodni mesec"
      >
        ← Mesec
      </button>
      <button
        className="btn"
        onClick={() => setStartDate((d) => addDaysYMD(d, -7))}
        title="Prethodna nedelja"
      >
        ← Nedelja
      </button>

      <span className="month-label">
        {' '}
        {formatDisplayDate(startDate, { month: 'long', year: 'numeric' })}
      </span>

      <button
        className="btn"
        onClick={() => setStartDate((d) => addDaysYMD(d, 7))}
        title="Sledeća nedelja"
      >
        Nedelja →
      </button>
      <button
        className="btn"
        onClick={() => setStartDate((d) => addMonthsYMD(d, 1))}
        title="Sledeći mesec"
      >
        Mesec →
      </button>
      <button className="btn" onClick={() => setStartDate(todayYMD())}>
        Danas
      </button>

      {/* ── Desna strana ─────────────────────────────────────────────── */}
      <div className="toolbar-right">
        <StatPill label="Rezervacije" value={stats.count ?? 0} />
        <StatPill label="Popunjenost" value={`${stats.occupancy ?? 0}%`} />

        <span className="toolbar-hint">{hintText}</span>

        {/* Role badge */}
        {currentUser && (
          <span className="role-badge" data-role={currentUser.role}>
            {isAdmin ? '🔑 Admin' : '👁️ Viewer'}
          </span>
        )}

        {/* ✅ Visoko-kontrastno dugme za otvaranje menadžera cena na novom URL-u */}
        {isAdmin && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              navigate('/admin/rates');
            }}
            className="btn"
            style={{
              marginRight: 4,
              background: '#10b981',
              color: '#fff',
              border: 'none',
              fontWeight: 600,
            }}
          >
            💰 Cenovnik i sezone
          </button>
        )}

        {isAdmin && (
          <button
            onClick={() => navigate('/admin/requests')}
            className="btn btn-primary"
            style={{ marginRight: 8, background: '#3b82f6', color: '#fff' }}
          >
            Zahtevi na čekanju 📬
          </button>
        )}

        {/* Login / Logout */}
        {currentUser ? (
          <button onClick={onLogout} className="btn btn-danger">
            Odjavi se 🚪
          </button>
        ) : (
          <button onClick={() => navigate('/login')} className="btn btn-primary">
            Prijava 🔐
          </button>
        )}
      </div>
    </div>
  );
}
