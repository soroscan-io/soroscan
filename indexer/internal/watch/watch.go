// Package watch raises an alarm when the index stops following the network.
package watch

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/soroscan-io/soroscan/indexer/internal/store"
)

const (
	// normal lag is seconds; ten minutes leaves room for a restart
	behindLimit    = 10 * time.Minute
	reminderPeriod = 6 * time.Hour
)

type freshnessReader interface {
	Freshness(ctx context.Context) (store.Freshness, error)
}

// Notifier delivers one alarm or recovery message.
type Notifier interface {
	Notify(ctx context.Context, message string) error
}

// Watcher compares the newest indexed ledger with the clock. It runs outside
// the indexer, so that it still speaks when the indexer has died.
type Watcher struct {
	index     freshnessReader
	notifier  Notifier
	now       func() time.Time
	healthyAt time.Time
	alertedAt time.Time
}

// New returns a watcher. An index that is already behind raises the alarm on
// the first check; an unreadable database gets the usual limit first.
func New(index freshnessReader, notifier Notifier, now func() time.Time) *Watcher {
	return &Watcher{index: index, notifier: notifier, now: now, healthyAt: now()}
}

// Check runs once and notifies when the state changed or a reminder is due.
// A message that could not be delivered is tried again on the next check.
func (w *Watcher) Check(ctx context.Context) error {
	problem := w.problem(ctx)
	alerting := !w.alertedAt.IsZero()
	switch {
	case problem == "" && alerting:
		if err := w.notifier.Notify(ctx, "Soroscan index is up to date again."); err != nil {
			return fmt.Errorf("send recovery: %w", err)
		}
		w.alertedAt = time.Time{}
	case problem != "" && (!alerting || w.now().Sub(w.alertedAt) >= reminderPeriod):
		if err := w.notifier.Notify(ctx, problem); err != nil {
			return fmt.Errorf("send alarm: %w", err)
		}
		w.alertedAt = w.now()
	}
	return nil
}

func (w *Watcher) problem(ctx context.Context) string {
	fresh, err := w.index.Freshness(ctx)
	if err != nil {
		if w.now().Sub(w.healthyAt) < behindLimit {
			return ""
		}
		return fmt.Sprintf("Soroscan database cannot be read: %v", err)
	}
	behind := w.now().Sub(fresh.ClosedAt)
	if behind < behindLimit {
		w.healthyAt = w.now()
		return ""
	}
	return fmt.Sprintf("Soroscan index is %s behind. Last ledger: %d, closed %s.",
		behind.Round(time.Minute), fresh.LastLedger, fresh.ClosedAt.UTC().Format(time.RFC3339))
}

// Webhook posts each message as plain text.
type Webhook struct {
	url        string
	httpClient *http.Client
}

// NewWebhook returns a Webhook for url.
func NewWebhook(url string, httpClient *http.Client) *Webhook {
	return &Webhook{url: url, httpClient: httpClient}
}

func (h *Webhook) Notify(ctx context.Context, message string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.url, strings.NewReader(message))
	if err != nil {
		return fmt.Errorf("build webhook request: %w", err)
	}
	req.Header.Set("Content-Type", "text/plain")
	resp, err := h.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("post webhook: %w", err)
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16)) // lets the connection be reused
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("post webhook: unexpected status %s", resp.Status)
	}
	return nil
}
