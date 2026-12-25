package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"reflect"
	"time"

	"github.com/stellar/go-stellar-sdk/xdr"

	"github.com/soroscan-io/soroscan/indexer/internal/extract"
	"github.com/soroscan-io/soroscan/indexer/internal/lake"
)

// the archive normally trails the network by seconds, so two minutes without
// a new ledger means it has stopped publishing
const archivePatience = 2 * time.Minute

// a hanging archive uses up the whole client timeout, and a ledger closes
// about every 5s, so asking it for each one would never catch up
const archiveRetryPeriod = 5 * time.Minute

// servers run by different operators, so that one faulty operator cannot
// decide what is stored
var fallbackURLs = []string{
	"https://rpc.lightsail.network",
	"https://mainnet.sorobanrpc.com",
}

type fetcher interface {
	FetchLedger(ctx context.Context, sequence uint32) (*xdr.LedgerCloseMeta, error)
}

// source reads from the archive, and from RPC servers while the archive has
// stopped. A ledger from the servers counts only when all of them agree.
type source struct {
	archive        fetcher
	fallbacks      []fetcher
	now            func() time.Time
	archiveSeenAt  time.Time
	archiveRetryAt time.Time
	onFallback     bool
}

func newSource(archive fetcher, fallbacks []fetcher) *source {
	return &source{archive: archive, fallbacks: fallbacks, now: time.Now, archiveSeenAt: time.Now()}
}

func rpcFallbacks() []fetcher {
	client := &http.Client{Timeout: 30 * time.Second}
	fallbacks := make([]fetcher, len(fallbackURLs))
	for i, url := range fallbackURLs {
		fallbacks[i] = lake.NewRPCClient(url, client)
	}
	return fallbacks
}

func (s *source) read(ctx context.Context, seq uint32) (extract.LedgerResult, error) {
	if s.now().Before(s.archiveRetryAt) {
		return s.readFallbacks(ctx, seq)
	}
	meta, archiveErr := s.archive.FetchLedger(ctx, seq)
	if archiveErr == nil {
		s.archiveSeenAt = s.now()
		s.setFallback(false, seq)
		return extractLedger(meta, seq)
	}
	if s.now().Sub(s.archiveSeenAt) < archivePatience {
		return extract.LedgerResult{}, archiveErr
	}
	result, err := s.readFallbacks(ctx, seq)
	if err != nil {
		return extract.LedgerResult{}, fmt.Errorf("fallback: %w (archive: %v)", err, archiveErr)
	}
	s.setFallback(true, seq)
	if !errors.Is(archiveErr, lake.ErrNotYetPublished) {
		s.archiveRetryAt = s.now().Add(archiveRetryPeriod)
	}
	return result, nil
}

func (s *source) readFallbacks(ctx context.Context, seq uint32) (extract.LedgerResult, error) {
	var agreed extract.LedgerResult
	for i, fallback := range s.fallbacks {
		meta, err := fallback.FetchLedger(ctx, seq)
		if err != nil {
			return extract.LedgerResult{}, err
		}
		omits, err := extract.OmitsDiagnostics(meta)
		if err != nil {
			return extract.LedgerResult{}, err
		}
		if omits {
			return extract.LedgerResult{}, fmt.Errorf("ledger %d: server %d leaves out contract calls", seq, i+1)
		}
		result, err := extractLedger(meta, seq)
		if err != nil {
			return extract.LedgerResult{}, err
		}
		// servers have a ledger seconds before the archive does, so taking it
		// at once would never let a recovered archive answer first
		if s.now().Sub(result.ClosedAt) < archivePatience {
			return extract.LedgerResult{}, fmt.Errorf("ledger %d closed too recently: %w", seq, lake.ErrNotYetPublished)
		}
		if i > 0 && !reflect.DeepEqual(result, agreed) {
			return extract.LedgerResult{}, fmt.Errorf("ledger %d: servers disagree", seq)
		}
		agreed = result
	}
	return agreed, nil
}

func (s *source) setFallback(active bool, seq uint32) {
	if s.onFallback == active {
		return
	}
	s.onFallback = active
	if active {
		log.Printf("follow: archive stopped, reading from rpc servers since ledger %d", seq)
		return
	}
	log.Printf("follow: archive is back at ledger %d", seq)
}

func extractLedger(meta *xdr.LedgerCloseMeta, seq uint32) (extract.LedgerResult, error) {
	result, err := extract.Extract(meta)
	if err != nil {
		return extract.LedgerResult{}, fmt.Errorf("extract %d: %w", seq, err)
	}
	return result, nil
}
