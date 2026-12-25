package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stellar/go-stellar-sdk/xdr"

	"github.com/soroscan-io/soroscan/indexer/internal/lake"
)

const testLedger = uint32(65633433)

type fakeFetcher struct {
	meta *xdr.LedgerCloseMeta
	err  error
}

func (f *fakeFetcher) FetchLedger(context.Context, uint32) (*xdr.LedgerCloseMeta, error) {
	return f.meta, f.err
}

func realLedger(t *testing.T) *xdr.LedgerCloseMeta {
	t.Helper()
	server := httptest.NewServer(http.FileServer(http.Dir("../../internal/lake/testdata")))
	defer server.Close()
	meta, err := lake.NewClient(server.URL, server.Client()).FetchLedger(context.Background(), testLedger)
	if err != nil {
		t.Fatal(err)
	}
	return meta
}

func stoppedArchive(silentFor time.Duration, fallbacks ...fetcher) *source {
	src := newSource(&fakeFetcher{err: lake.ErrNotYetPublished}, fallbacks)
	src.archiveSeenAt = time.Now().Add(-silentFor)
	return src
}

func TestSourceWaitsBeforeUsingFallbacks(t *testing.T) {
	good := &fakeFetcher{meta: realLedger(t)}
	if _, err := stoppedArchive(time.Minute, good, good).read(context.Background(), testLedger); !errors.Is(err, lake.ErrNotYetPublished) {
		t.Errorf("error = %v, want ErrNotYetPublished", err)
	}
}

func TestSourceReadsAgreeingFallbacksThenReturnsToTheArchive(t *testing.T) {
	good := &fakeFetcher{meta: realLedger(t)}
	src := stoppedArchive(time.Hour, good, good)
	result, err := src.read(context.Background(), testLedger)
	if err != nil {
		t.Fatal(err)
	}
	if result.Sequence != testLedger || len(result.Invocations) == 0 || !src.onFallback {
		t.Errorf("sequence %d, %d invocations, fallback %v", result.Sequence, len(result.Invocations), src.onFallback)
	}
	src.archive = good
	if _, err := src.read(context.Background(), testLedger); err != nil || src.onFallback {
		t.Errorf("archive read: %v, fallback %v", err, src.onFallback)
	}
}

type countingFetcher struct {
	fakeFetcher
	calls int
}

func (c *countingFetcher) FetchLedger(ctx context.Context, seq uint32) (*xdr.LedgerCloseMeta, error) {
	c.calls++
	return c.fakeFetcher.FetchLedger(ctx, seq)
}

func TestSourceDoesNotWaitForABrokenArchiveOnEveryLedger(t *testing.T) {
	good := &fakeFetcher{meta: realLedger(t)}
	src := stoppedArchive(time.Hour, good, good)
	broken := &countingFetcher{fakeFetcher: fakeFetcher{err: context.DeadlineExceeded}}
	src.archive = broken
	clock := time.Now()
	src.now = func() time.Time { return clock }
	read := func() {
		t.Helper()
		if _, err := src.read(context.Background(), testLedger); err != nil {
			t.Fatal(err)
		}
	}

	read()
	read()
	if broken.calls != 1 {
		t.Errorf("archive tried %d times for two ledgers, want 1", broken.calls)
	}
	broken.fakeFetcher = *good
	clock = clock.Add(time.Hour)
	read()
	if src.onFallback {
		t.Error("the archive is back but was not used again")
	}
}

func TestSourceLeavesFreshLedgersToTheArchive(t *testing.T) {
	good := &fakeFetcher{meta: realLedger(t)}
	src := stoppedArchive(time.Hour, good, good)
	src.archiveSeenAt = time.Time{}
	closedAt := time.Unix(int64(good.meta.LedgerHeaderHistoryEntry().Header.ScpValue.CloseTime), 0)

	src.now = func() time.Time { return closedAt.Add(10 * time.Second) }
	if _, err := src.read(context.Background(), testLedger); !errors.Is(err, lake.ErrNotYetPublished) {
		t.Errorf("ledger closed 10s ago: error = %v, want ErrNotYetPublished", err)
	}
	src.now = func() time.Time { return closedAt.Add(archivePatience) }
	if _, err := src.read(context.Background(), testLedger); err != nil {
		t.Errorf("ledger the archive should have by now: %v", err)
	}
}

func TestSourceRefusesDoubtfulFallbacks(t *testing.T) {
	good := &fakeFetcher{meta: realLedger(t)}
	changed := realLedger(t)
	changed.V2.TxProcessing = changed.V2.TxProcessing[:len(changed.V2.TxProcessing)-1]
	silent := realLedger(t)
	for i := range silent.V2.TxProcessing {
		if v4 := silent.V2.TxProcessing[i].TxApplyProcessing.V4; v4 != nil {
			v4.DiagnosticEvents = nil
		}
	}
	tests := []struct {
		name   string
		second fetcher
	}{
		{"servers disagree", &fakeFetcher{meta: changed}},
		{"events left out", &fakeFetcher{meta: silent}},
		{"one server fails", &fakeFetcher{err: errors.New("status 429")}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := stoppedArchive(time.Hour, good, tt.second).read(context.Background(), testLedger)
			if err == nil || errors.Is(err, lake.ErrNotYetPublished) {
				t.Errorf("error = %v, want one that is logged", err)
			}
		})
	}
}
