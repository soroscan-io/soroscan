package lake

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stellar/go-stellar-sdk/xdr"
)

func archiveMeta(t *testing.T, sequence uint32) xdr.LedgerCloseMeta {
	t.Helper()
	server := httptest.NewServer(http.FileServer(http.Dir("testdata")))
	defer server.Close()
	meta, err := NewClient(server.URL, server.Client()).FetchLedger(context.Background(), sequence)
	if err != nil {
		t.Fatal(err)
	}
	return *meta
}

func fetchFromRPC(t *testing.T, sequence uint32, status int, body string) error {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Method string
			Params struct{ StartLedger uint32 }
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Method != "getLedgers" || req.Params.StartLedger != sequence {
			t.Errorf("request = %+v, %v", req, err)
		}
		w.WriteHeader(status)
		fmt.Fprint(w, body)
	}))
	defer server.Close()
	_, err := NewRPCClient(server.URL, server.Client()).FetchLedger(context.Background(), sequence)
	return err
}

func ledgerBody(t *testing.T, meta xdr.LedgerCloseMeta) string {
	t.Helper()
	raw, err := meta.MarshalBinary()
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf(`{"result":{"ledgers":[{"metadataXdr":%q}]}}`, base64.StdEncoding.EncodeToString(raw))
}

func TestRPCFetchLedger(t *testing.T) {
	const sequence = uint32(65633433)
	meta := archiveMeta(t, sequence)
	if err := fetchFromRPC(t, sequence, http.StatusOK, ledgerBody(t, meta)); err != nil {
		t.Errorf("real ledger rejected: %v", err)
	}
	if err := fetchFromRPC(t, sequence+1, http.StatusOK, ledgerBody(t, meta)); err == nil {
		t.Error("another ledger was accepted")
	}

	badHeader := archiveMeta(t, sequence)
	badHeader.V2.LedgerHeader.Header.TotalCoins++
	if err := fetchFromRPC(t, sequence, http.StatusOK, ledgerBody(t, badHeader)); err == nil {
		t.Error("a changed header was accepted")
	}
	badResult := archiveMeta(t, sequence)
	badResult.V2.TxProcessing[0].Result.Result.FeeCharged++
	if err := fetchFromRPC(t, sequence, http.StatusOK, ledgerBody(t, badResult)); err == nil {
		t.Error("a changed result was accepted")
	}
}

func TestRPCFetchLedgerTellsWaitingFromFailure(t *testing.T) {
	const outOfRange = `{"error":{"code":-32600,"message":"start ledger (9) must be between the oldest ledger: 1 and the latest ledger: 8 for this rpc instance"}}`
	tests := []struct {
		name    string
		status  int
		body    string
		waiting bool
	}{
		{"beyond the tip", http.StatusOK, outOfRange, true},
		{"no ledgers", http.StatusOK, `{"result":{"ledgers":[]}}`, true},
		{"other error", http.StatusOK, `{"error":{"code":-32600,"message":"bad request"}}`, false},
		{"rate limited", http.StatusTooManyRequests, ``, false},
		{"not json", http.StatusOK, `<html>`, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := fetchFromRPC(t, 9, tt.status, tt.body)
			if err == nil || errors.Is(err, ErrNotYetPublished) != tt.waiting {
				t.Errorf("error = %v, want waiting = %v", err, tt.waiting)
			}
		})
	}
}
