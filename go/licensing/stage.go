package licensing

import "time"

// The stage rules, as in src/server/license/stage.ts (research R5).
const (
	DefaultGraceDays    = 14
	DefaultReadOnlyDays = 30
	WarningDays         = 30
	MaxStageDays        = 365
)

const day = 24 * time.Hour

// Terms are a source's dates. A zero EndsAt never ends.
type Terms struct {
	EndsAt       time.Time
	GraceDays    int
	ReadOnlyDays int
}

// ReadOnlyAt is EndsAt plus the grace days.
func (t Terms) ReadOnlyAt() time.Time { return t.EndsAt.Add(time.Duration(t.GraceDays) * day) }

// LockedAt is ReadOnlyAt plus the read-only days.
func (t Terms) LockedAt() time.Time { return t.ReadOnlyAt().Add(time.Duration(t.ReadOnlyDays) * day) }

// Stage returns the stage at now, and when the next one starts (zero when none follows).
func Stage(t Terms, now time.Time) (string, time.Time) {
	if t.EndsAt.IsZero() {
		return "active", time.Time{}
	}
	expiringAt := t.EndsAt.Add(-WarningDays * day)
	switch {
	case now.Before(expiringAt):
		return "active", expiringAt
	case now.Before(t.EndsAt):
		return "expiring", t.EndsAt
	case now.Before(t.ReadOnlyAt()):
		return "grace", t.ReadOnlyAt()
	case now.Before(t.LockedAt()):
		return "read-only", t.LockedAt()
	default:
		return "locked", time.Time{}
	}
}
