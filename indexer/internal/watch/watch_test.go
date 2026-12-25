package watch

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/soroscan-io/soroscan/indexer/internal/store"
)

type fakeIndex struct {
	fresh store.Freshness
	err   error
}

func (f *fakeIndex) Freshness(context.Context) (store.Freshness, error) { return f.fresh, f.err }

type recorder struct {
	messages []string
	err      error
}

func (r *recorder) Notify(_ context.Context, message string) error {
	if r.err != nil {
		return r.err
	}
	r.messages = append(r.messages, message)
	return nil
}

type fixture struct {
	index   *fakeIndex
	sent    *recorder
	clock   time.Time
	watcher *Watcher
}

func newFixture() *fixture {
	f := &fixture{index: &fakeIndex{}, sent: &recorder{}, clock: time.Date(2026, 12, 18, 15, 0, 0, 0, time.UTC)}
	f.index.fresh = store.Freshness{LastLedger: 100, ClosedAt: f.clock}
	f.watcher = New(f.index, f.sent, func() time.Time { return f.clock })
	return f
}

// one check a minute, as the service does
func (f *fixture) pass(d time.Duration) {
	for end := f.clock.Add(d); f.clock.Before(end); {
		f.clock = f.clock.Add(time.Minute)
		f.watcher.Check(context.Background())
	}
}

func (f *fixture) expect(t *testing.T, parts ...string) {
	t.Helper()
	if len(f.sent.messages) != len(parts) {
		t.Fatalf("messages = %q, want %d", f.sent.messages, len(parts))
	}
	for i, part := range parts {
		if !strings.Contains(f.sent.messages[i], part) {
			t.Errorf("message %d = %q, want it to contain %q", i, f.sent.messages[i], part)
		}
	}
}

func TestAlarmFiresOnceThenReportsRecovery(t *testing.T) {
	f := newFixture()
	f.pass(9 * time.Minute)
	f.expect(t)
	f.pass(3 * time.Hour)
	f.expect(t, "10m0s behind. Last ledger: 100")
	f.index.fresh.ClosedAt = f.clock
	f.pass(5 * time.Minute)
	f.expect(t, "behind", "up to date again")
}

func TestAlarmRepeatsWhileTheIndexStaysBehind(t *testing.T) {
	f := newFixture()
	f.pass(41 * time.Hour)
	f.expect(t, "10m0s", "6h10m0s", "12h10m0s", "18h10m0s", "24h10m0s", "30h10m0s", "36h10m0s")
}

func TestUnreadableDatabaseIsAnAlarm(t *testing.T) {
	f := newFixture()
	f.index.err = errors.New("connection refused")
	f.pass(9 * time.Minute)
	f.expect(t)
	f.pass(2 * time.Minute)
	f.expect(t, "connection refused")
}

func TestUndeliveredAlarmIsSentAgain(t *testing.T) {
	f := newFixture()
	f.sent.err = errors.New("offline")
	f.pass(20 * time.Minute)
	f.sent.err = nil
	f.pass(time.Minute)
	f.expect(t, "21m0s behind")
}

func TestWebhook(t *testing.T) {
	status, body := http.StatusOK, ""
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body = string(raw)
		w.WriteHeader(status)
	}))
	defer server.Close()
	webhook := NewWebhook(server.URL, server.Client())
	if err := webhook.Notify(context.Background(), "behind"); err != nil || body != "behind" {
		t.Errorf("Notify = %v, body %q", err, body)
	}
	status = http.StatusForbidden
	if err := webhook.Notify(context.Background(), "behind"); err == nil {
		t.Error("a refused message must be an error")
	}
}
